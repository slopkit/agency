import { access, mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { Forge } from "../../forge/types.ts";
import type { VerifyRunner } from "../../indexer/verify.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";
import { indexerWriteTool, type IndexerWriteData } from "./indexer-write.ts";
import { runProcess } from "../../util/process.ts";
import { setMemoryTurn } from "../../memory/layer.ts";

const step: StepRunner = { do: async (_name, fn) => await fn() };

function context(overrides: Partial<ToolContext> = {}): ToolContext {
  const forge = {
    latestDefaultBranchPipeline: vi.fn(async () => ({
      id: 7,
      status: "success",
    })),
  } as unknown as Forge;
  return {
    role: "indexer",
    projectId: "102",
    projectPath: "slopkit/agency",
    mrIid: 0,
    forge,
    getCurrentLabels: async () => [],
    getLabelEvents: async () => [],
    applyStatusChange: async () => {},
    ...overrides,
  };
}

const forwardOk = vi.fn(
  async (data: IndexerWriteData): Promise<{
    path: string;
    committed: boolean;
    sha: string;
    attempts: number;
    error: string;
  }> => ({
    path: data.scope === "shared" ? `shared/${data.path}`.replace(/^shared\/shared\//, "shared/") : data.path,
    committed: true,
    sha: "mem-sha",
    attempts: 1,
    error: "",
  }),
);

function rgRunner(dir: string): VerifyRunner {
  return async (command, args) => {
    if (command !== "rg") {
      throw new Error(`unexpected command ${command}`);
    }
    const glob = args[args.indexOf("--glob") + 1] ?? "";
    if (args.includes("--files")) {
      const exists = await access(join(dir, glob)).then(() => true, () => false);
      return exists
        ? { code: 0, stdout: `${glob}\0`, stderr: "" }
        : { code: 1, stdout: "", stderr: "" };
    }
    throw new Error(`unexpected rg args ${args.join(" ")}`);
  };
}

let dirs: string[] = [];

async function checkout(files: Record<string, string> = {}): Promise<string> {
  const dir = await mkdtemp(join(tmpdir(), "indexer-write-"));
  dirs.push(dir);
  for (const [path, content] of Object.entries(files)) {
    const full = join(dir, path);
    await mkdir(join(full, ".."), { recursive: true });
    await writeFile(full, content);
  }
  return dir;
}

afterEach(async () => {
  forwardOk.mockClear();
  for (const dir of dirs) await rm(dir, { recursive: true, force: true });
  dirs = [];
});

const page = (lines: string): IndexerWriteData => ({
  scope: "shared",
  path: "projects/slopkit--agency/index.md",
  content: `# Agency\n\n${lines}\n`,
});

const baseDeps = (dir: string) => ({
  dir,
  projectPath: "slopkit/agency",
  env: {} as NodeJS.ProcessEnv,
  forward: forwardOk,
  checkoutSha: async () => "abc1234",
  run: rgRunner(dir),
});

describe("indexerWriteTool: checked project pages", () => {
  it("writes a passing page and reports its check outcomes and count", async () => {
    const dir = await checkout({ "present.txt": "ok\n" });
    const data = page("verify: path-exists present.txt");
    const result = await indexerWriteTool(context(), data, step, {
      ...baseDeps(dir),
      enforced: true,
    });
    expect(forwardOk).toHaveBeenCalledWith(data);
    expect(result).toMatchObject({
      committed: true,
      decision: "written",
      state: "enforced",
      checkout: "abc1234",
      checks: { ran: 1, passed: 1, failed: 0, unavailable: 0, timedOut: 0 },
    });
    expect(result.report).toContain("path-exists present.txt -> ok: present.txt");
    expect(result.report).toContain("checks ran: 1 (passed 1, failed 0, unavailable 0, timed-out 0)");
    expect(result.report).toContain("the page was written");
  });

  it("refuses a failing check on an enforced project before the mem call", async () => {
    const dir = await checkout();
    const data = page("verify: path-exists missing.txt");
    const result = await indexerWriteTool(context(), data, step, {
      ...baseDeps(dir),
      enforced: true,
    });
    expect(forwardOk).not.toHaveBeenCalled();
    expect(result).toMatchObject({
      committed: false,
      decision: "refused",
      state: "enforced",
      checkout: "abc1234",
    });
    expect(result.report).toContain("path-exists missing.txt -> failed: no file matches missing.txt");
    expect(result.report).toContain("page was not written");
    expect(result.report).toContain("checkout abc1234");
    expect(result.checks).toMatchObject({ ran: 1, passed: 0, failed: 1 });
  });

  it("reports a failing check and still writes on a project in dry run", async () => {
    const dir = await checkout();
    const data = page("verify: path-exists missing.txt");
    // Absent state in the session env is dry run.
    const result = await indexerWriteTool(context(), data, step, baseDeps(dir));
    expect(forwardOk).toHaveBeenCalledWith(data);
    expect(result).toMatchObject({
      committed: true,
      decision: "would-refuse",
      state: "dry-run",
    });
    expect(result.report).toContain("would refuse");
    expect(result.report).toContain("path-exists missing.txt -> failed: no file matches missing.txt");
    expect(result.report).toContain("page was written in dry run");
  });

  it("reads the enforced state from the session create env", async () => {
    const dir = await checkout();
    const result = await indexerWriteTool(
      context(),
      page("verify: path-exists missing.txt"),
      step,
      {
        ...baseDeps(dir),
        env: { KIT_INDEXER_ENFORCED: "1" } as NodeJS.ProcessEnv,
      },
    );
    expect(forwardOk).not.toHaveBeenCalled();
    expect(result.decision).toBe("refused");
  });

  it("writes a page with no verify line and reports zero checks ran", async () => {
    const dir = await checkout();
    const data = page("No check on this page.");
    const result = await indexerWriteTool(context(), data, step, {
      ...baseDeps(dir),
      enforced: true,
    });
    expect(forwardOk).toHaveBeenCalledWith(data);
    expect(result.checks).toMatchObject({ ran: 0, passed: 0, failed: 0 });
    expect(result.report).toContain("checks ran: 0");
    expect(result.decision).toBe("written");
  });

  it("checks a bulleted verify line in the skill's known-issues layout", async () => {
    const dir = await checkout({
      "package.json": JSON.stringify({ scripts: { "test:int": "vitest" } }),
    });
    const content = [
      "# Known issues",
      "",
      "## KI-7 `bun test` hangs when the database tunnel is stale",
      "- type: environment",
      "- opened: 2026-08-02 · last verified: 2026-11-20",
      "- symptom: the integration suite hangs at 0% for more than ten minutes",
      "- cause: the tunnel dies silently and the DSN still resolves",
      "- fix: restart the tunnel, then `bun run test:int`",
      "- verify: script test:int",
      "- source: <pipeline URL>, <MR permalink>",
    ].join("\n");
    const data: IndexerWriteData = {
      scope: "shared",
      path: "projects/slopkit--agency/known-issues.md",
      content,
    };
    const run: VerifyRunner = async (command, args) => {
      if (command === "npm") return { code: 0, stdout: "", stderr: "" };
      return await rgRunner(dir)(command, args);
    };
    const result = await indexerWriteTool(context(), data, step, {
      ...baseDeps(dir),
      run,
      enforced: true,
    });
    expect(forwardOk).toHaveBeenCalledWith(data);
    expect(result.decision).toBe("written");
    expect(result.checks).toMatchObject({ ran: 1, passed: 1, failed: 0 });
    expect(result.report).toContain(
      "script test:int -> ok: npm run test:int exited 0",
    );
  });

  it("reads * and + list markers and refuses an unparseable bulleted check", async () => {
    const dir = await checkout({ "present.txt": "ok\n" });
    const result = await indexerWriteTool(
      context(),
      page("* verify: path-exists present.txt\n+ verify: path-exists missing.txt"),
      step,
      { ...baseDeps(dir), enforced: true },
    );
    expect(forwardOk).not.toHaveBeenCalled();
    expect(result.decision).toBe("refused");
    expect(result.checks).toMatchObject({ ran: 2, passed: 1, failed: 1 });
    expect(result.report).toContain(
      "path-exists missing.txt -> failed: no file matches missing.txt",
    );
    const bad = await indexerWriteTool(
      context(),
      page("- verify: rm -rf /"),
      step,
      baseDeps(dir),
    );
    expect(forwardOk).not.toHaveBeenCalled();
    expect(bad.decision).toBe("refused");
    expect(bad.report).toContain('unknown check "rm"');
  });

  it("refuses an unparseable line in both dry run and enforced state", async () => {
    const dir = await checkout();
    for (const enforced of [false, true]) {
      forwardOk.mockClear();
      const result = await indexerWriteTool(
        context(),
        page("verify: rm -rf /"),
        step,
        { ...baseDeps(dir), enforced },
      );
      expect(forwardOk).not.toHaveBeenCalled();
      expect(result.decision).toBe("refused");
      expect(result.report).toContain('unknown check "rm"');
      expect(result.report).toContain("page was not written");
    }
    const escaping = await indexerWriteTool(
      context(),
      page("verify: path-exists ../outside"),
      step,
      { ...baseDeps(dir), enforced: false },
    );
    expect(forwardOk).not.toHaveBeenCalled();
    expect(escaping.report).toContain("may not leave the repository");
  });

  it("counts an unavailable check apart from passes and still writes on an enforced project", async () => {
    const dir = await checkout({
      "package.json": JSON.stringify({ scripts: { test: "vitest" } }),
    });
    const data = page("verify: script nope");
    const result = await indexerWriteTool(context(), data, step, {
      ...baseDeps(dir),
      enforced: true,
    });
    expect(forwardOk).toHaveBeenCalledWith(data);
    expect(result.decision).toBe("written");
    expect(result.checks).toMatchObject({
      ran: 1,
      passed: 0,
      failed: 0,
      unavailable: 1,
    });
    expect(result.report).toContain(
      'script nope -> unavailable: no "nope" script in the package manifest',
    );
  });

  it("fails pipeline-green on a red default-branch pipeline and refuses enforced", async () => {
    const dir = await checkout();
    const result = await indexerWriteTool(
      context(),
      page("verify: pipeline-green"),
      step,
      {
        ...baseDeps(dir),
        enforced: true,
        pipelineGreen: async () => ({
          ok: false,
          detail: "pipeline 9 failed",
        }),
      },
    );
    expect(forwardOk).not.toHaveBeenCalled();
    expect(result.decision).toBe("refused");
    expect(result.report).toContain("pipeline-green -> failed: pipeline 9 failed");
  });

  it("treats a forge request that did not answer as unavailable, never a refusal", async () => {
    const dir = await checkout();
    const data = page("verify: pipeline-green");
    const result = await indexerWriteTool(context(), data, step, {
      ...baseDeps(dir),
      enforced: true,
      pipelineGreen: async () => ({
        ok: false,
        unavailable: true,
        detail: "pipeline request failed: 403",
      }),
    });
    expect(forwardOk).toHaveBeenCalledWith(data);
    expect(result.decision).toBe("written");
    expect(result.report).toContain(
      "pipeline-green -> unavailable: pipeline request failed: 403",
    );
  });

  it("uses the session context project, not process.env, for the slug and pipeline", async () => {
    const dir = await checkout();
    const forge = {
      latestDefaultBranchPipeline: vi.fn(async () => ({
        id: 11,
        status: "success",
      })),
    } as unknown as Forge;
    const data = page("verify: pipeline-green");
    const result = await indexerWriteTool(
      context({ projectPath: "slopkit/agency", forge }),
      data,
      step,
      {
        ...baseDeps(dir),
        env: { CI_PROJECT_PATH: "elsewhere/project" } as NodeJS.ProcessEnv,
        enforced: true,
      },
    );
    expect(forge.latestDefaultBranchPipeline).toHaveBeenCalled();
    expect(result.decision).toBe("written");
    expect(result.report).toContain(
      "pipeline-green -> ok: pipeline 11 success",
    );
  });

  it("cuts off a slow script at the timeout, reports it on that line, and decides for the others", async () => {
    const dir = await checkout({
      "present.txt": "ok\n",
      "package.json": JSON.stringify({
        scripts: { slow: 'node -e "setTimeout(() => {}, 500)"' },
      }),
    });
    const run: VerifyRunner = async (command, args, opts) => {
      if (command === "npm") {
        return await runProcess(command, args, dir, {
          timeoutMs: opts?.timeoutMs,
        });
      }
      return await rgRunner(dir)(command, args, opts);
    };
    const result = await indexerWriteTool(
      context(),
      page("verify: path-exists present.txt\nverify: script slow"),
      step,
      {
        ...baseDeps(dir),
        run,
        timeoutMs: 100,
        enforced: false,
      },
    );
    expect(forwardOk).toHaveBeenCalled();
    expect(result.checks).toMatchObject({
      ran: 2,
      passed: 1,
      failed: 0,
      unavailable: 0,
      timedOut: 1,
    });
    expect(result.report).toContain("path-exists present.txt -> ok");
    expect(result.report).toContain("script slow -> timed-out");
    expect(result.decision).toBe("would-refuse");
  });

  it("returns promptly when a script check times out with a grandchild running", async () => {
    const dir = await checkout({
      "package.json": JSON.stringify({ scripts: { slow: "sleep 5; echo done" } }),
    });
    const started = Date.now();
    const result = await indexerWriteTool(
      context(),
      page("verify: script slow"),
      step,
      {
        ...baseDeps(dir),
        run: (command, args, opts) =>
          runProcess(command, args, dir, { timeoutMs: opts?.timeoutMs }),
        timeoutMs: 200,
        enforced: false,
      },
    );
    expect(Date.now() - started).toBeLessThan(2000);
    expect(result.checks).toMatchObject({ ran: 1, timedOut: 1, failed: 0 });
    expect(result.report).toContain("script slow -> timed-out");
  });

  it("forwards to the mem service with the session caller headers", async () => {
    const dir = await checkout({ "present.txt": "ok\n" });
    const seen: Array<{ url: string; headers: Headers; body: Record<string, unknown> }> = [];
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({
        url: String(input),
        headers: new Headers(init?.headers),
        body: JSON.parse(String(init?.body)),
      });
      return new Response(
        JSON.stringify({
          jsonrpc: "2.0",
          id: 1,
          result: {
            content: [{ type: "text", text: "wrote shared/projects/slopkit--agency/index.md" }],
            isError: false,
          },
        }),
        { status: 200 },
      );
    }) as typeof fetch;
    setMemoryTurn(3);
    try {
      const data = page("verify: path-exists present.txt");
      const result = await indexerWriteTool(context(), data, step, {
        ...baseDeps(dir),
        forward: undefined,
        fetchImpl,
        env: {
          KIT_MEMORY_BACKEND: "layer",
          MEM_MCP_URL: "http://127.0.0.1:41000/mcp",
          RIG_SESSION_ID: "sess-1",
        } as NodeJS.ProcessEnv,
      });
      expect(seen).toHaveLength(1);
      expect(seen[0]?.url).toBe("http://127.0.0.1:41000/mcp");
      expect(seen[0]?.headers.get("x-mem-session")).toBe("sess-1");
      expect(seen[0]?.headers.get("x-mem-role")).toBe("indexer");
      expect(seen[0]?.headers.get("x-mem-turn")).toBe("3");
      expect(seen[0]?.body).toMatchObject({
        method: "tools/call",
        params: { name: "write", arguments: data },
      });
      expect(result).toMatchObject({
        decision: "written",
        committed: true,
        memory: "wrote shared/projects/slopkit--agency/index.md",
      });
      expect(result.report).toContain("path-exists present.txt -> ok");
    } finally {
      setMemoryTurn(0);
    }
  });

  it("reports a failed mem call as not written, never as a written page", async () => {
    const dir = await checkout({ "present.txt": "ok\n" });
    const fetchImpl = (async () =>
      new Response("down", { status: 503 })) as typeof fetch;
    const result = await indexerWriteTool(
      context(),
      page("verify: path-exists present.txt"),
      step,
      {
        ...baseDeps(dir),
        forward: undefined,
        fetchImpl,
        env: {
          KIT_MEMORY_BACKEND: "layer",
          MEM_MCP_URL: "http://127.0.0.1:41000/mcp",
        } as NodeJS.ProcessEnv,
      },
    );
    expect(result.decision).toBe("failed");
    expect(result.committed).toBe(false);
    expect(result.error).toContain("HTTP 503");
    expect(result.report).toContain("the page was not written");
    expect(result.report).not.toContain("the page was written.");
  });

  it("reads the checkout commit with git when no commit resolver is injected", async () => {
    const dir = await checkout({
      "index.md": "# x\n",
    });
    const git = (...args: string[]) => runProcess("git", args, dir);
    await git("init");
    await git("config", "user.email", "t@example.com");
    await git("config", "user.name", "Test");
    await git("add", "index.md");
    await git("commit", "-m", "fixture");
    const head = (await git("rev-parse", "HEAD")).stdout.trim();
    const result = await indexerWriteTool(
      context(),
      page("no checks"),
      step,
      {
        ...baseDeps(dir),
        checkoutSha: undefined,
      },
    );
    expect(result.checkout).toBe(head);
    expect(result.report).toContain(`checkout ${head}`);
  });
});

describe("indexerWriteTool: unchecked writes pass through as before", () => {
  it("refuses a path the memory resolver rejects instead of forwarding it unchecked", async () => {
    const dir = await checkout();
    for (const path of [
      "../projects/slopkit--agency/index.md",
      "/shared/projects/slopkit--agency/index.md",
      "roles/developer/index.md",
    ]) {
      forwardOk.mockClear();
      const result = await indexerWriteTool(
        context(),
        { scope: "shared", path, content: "verify: path-exists missing.txt" },
        step,
        { ...baseDeps(dir), enforced: true },
      );
      expect(forwardOk, path).not.toHaveBeenCalled();
      expect(result.decision, path).toBe("refused");
      expect(result.committed, path).toBe(false);
      expect(result.report, path).toContain("the page was not written");
    }
  });

  it("does not check the registry, meta, code map, role pages, or another project's page", async () => {
    const dir = await checkout();
    const failing = "verify: path-exists missing.txt";
    const cases: IndexerWriteData[] = [
      { scope: "shared", path: "projects/index.md", content: failing },
      { scope: "shared", path: "projects/slopkit--agency/meta.md", content: failing },
      { scope: "shared", path: "projects/slopkit--agency/code-map/index.md", content: failing },
      { scope: "role", path: "index.md", content: failing },
      { scope: "shared", path: "projects/other--project/index.md", content: failing },
    ];
    for (const data of cases) {
      forwardOk.mockClear();
      const result = await indexerWriteTool(context(), data, step, {
        ...baseDeps(dir),
        enforced: true,
      });
      expect(forwardOk, data.path).toHaveBeenCalledWith(data);
      expect(result.report, data.path).toBeUndefined();
      expect(result.decision, data.path).toBeUndefined();
    }
  });
});
