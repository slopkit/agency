import { mkdtemp, mkdir } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import {
  commitAndPush,
  ensureMemoryRepo,
  stubFilesForRole,
  withAskpass,
  type MemoryRepo,
  type RunGit,
} from "./repo.ts";
import type { MemoryGitlabConfig } from "./gitlab-api.ts";

const cfg: MemoryGitlabConfig = {
  apiUrl: "https://gitlab.example/api/v4",
  token: "tok",
  groupPath: "dev-agency",
  projectPath: "kit-memory",
};

// The pipeline runs with the deployment's memory variables (the `slopkit`
// group sets KIT_MEMORY_LAYER_GROUPS), which would put these builtin-backend
// tests on the layer. Each test starts without them and sets what it needs.
const DEPLOYMENT_MEMORY_ENV = [
  "KIT_MEMORY_BACKEND",
  "KIT_MEMORY_LAYER_GROUPS",
  "KIT_MEMORY_SYSTEM",
  "KIT_MEMORY_TIERED_PROJECTS",
] as const;
const savedMemoryEnv = new Map<string, string | undefined>();
beforeEach(() => {
  for (const name of DEPLOYMENT_MEMORY_ENV) {
    savedMemoryEnv.set(name, process.env[name]);
    delete process.env[name];
  }
});
afterEach(() => {
  for (const [name, value] of savedMemoryEnv) {
    if (value === undefined) delete process.env[name];
    else process.env[name] = value;
  }
  savedMemoryEnv.clear();
});

describe("stubFilesForRole", () => {
  it("seeds shared index and role index/timeline", () => {
    const stubs = stubFilesForRole("developer");
    expect(stubs.map((s) => s.path)).toEqual([
      "shared/index.md",
      "roles/developer/index.md",
      "roles/developer/timeline.md",
    ]);
  });
});

describe("ensureMemoryRepo", () => {
  it("never creates the wiki project on the layer backend", async () => {
    const saved = process.env.KIT_MEMORY_BACKEND;
    process.env.KIT_MEMORY_BACKEND = "layer";
    try {
      const methods: string[] = [];
      const fetchFn = vi.fn(async (_url: string, init?: RequestInit) => {
        methods.push(init?.method ?? "GET");
        return new Response("{}", { status: 404 });
      });
      await expect(
        ensureMemoryRepo({
          cfg: { ...cfg, projectPath: "kit-memory-flat-wiki" },
          role: "developer",
          projectRoot: await mkdtemp(join(tmpdir(), "kit-mem-repo-")),
          fetchFn: fetchFn as typeof fetch,
          runGit: async () => ({ code: 0, stdout: "", stderr: "" }),
        }),
      ).rejects.toThrow(
        "kit-memory-flat-wiki missing: run slopkit/mem scripts/migrate-kit-memory.sh",
      );
      expect(methods).not.toContain("POST");
    } finally {
      if (saved === undefined) delete process.env.KIT_MEMORY_BACKEND;
      else process.env.KIT_MEMORY_BACKEND = saved;
    }
  });

  it("clones when checkout is missing", async () => {
    const calls: string[][] = [];
    const runGit: RunGit = async (args) => {
      calls.push(args);
      return { code: 0, stdout: "", stderr: "" };
    };
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/projects/") && (!init || !init.method || init.method === "GET")) {
        return new Response("{}", { status: 404 });
      }
      if (u.includes("/namespaces")) {
        return new Response(
          JSON.stringify([
            { id: 3, path: "dev-agency", full_path: "dev-agency" },
          ]),
          { status: 200 },
        );
      }
      if (u.endsWith("/projects") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: 11,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo:
              "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 201 },
        );
      }
      return new Response("bad", { status: 500 });
    });

    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "kit-mem-repo-"));

    const repo = await ensureMemoryRepo({
      cfg,
      role: "developer",
      projectRoot: root,
      fetchFn: fetchFn as typeof fetch,
      runGit,
    });

    expect(repo.project.id).toBe(11);
    expect(calls.some((a) => verb(a) === "clone")).toBe(true);
  });

  it("clones when .kit-memory exists but is not a git checkout", async () => {
    const { mkdtemp, mkdir, readdir, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "kit-mem-stale-"));
    const dest = join(root, ".kit-memory");
    await mkdir(dest);
    await writeFile(join(dest, "stale.txt"), "leftover\n");

    const calls: string[][] = [];
    const runGit: RunGit = async (args, cwd) => {
      calls.push(args);
      if (verb(args) === "clone") {
        const name = args[args.length - 1];
        const cloneDest = join(cwd, name);
        try {
          const files = await readdir(cloneDest);
          if (files.length > 0) {
            return {
              code: 1,
              stdout: "",
              stderr:
                `fatal: destination path '${name}' already exists and is not an empty directory.\n`,
            };
          }
        } catch {
          // dest missing — clone would create it
        }
        await mkdir(join(cloneDest, ".git"), { recursive: true });
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/projects/") && (!init || !init.method || init.method === "GET")) {
        return new Response("{}", { status: 404 });
      }
      if (u.includes("/namespaces")) {
        return new Response(
          JSON.stringify([
            { id: 3, path: "dev-agency", full_path: "dev-agency" },
          ]),
          { status: 200 },
        );
      }
      if (u.endsWith("/projects") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: 11,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo:
              "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 201 },
        );
      }
      return new Response("bad", { status: 500 });
    });

    const repo = await ensureMemoryRepo({
      cfg,
      role: "developer",
      projectRoot: root,
      fetchFn: fetchFn as typeof fetch,
      runGit,
    });

    expect(repo.project.id).toBe(11);
    expect(calls.some((a) => verb(a) === "clone")).toBe(true);
  });

  it("does not rmdir .git when two ensures race a leftover checkout", async () => {
    const { mkdtemp, mkdir, writeFile, access } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "kit-mem-race-"));
    const dest = join(root, ".kit-memory");
    await mkdir(dest);
    await writeFile(join(dest, "stale.txt"), "leftover\n");

    let clones = 0;
    let enteredClone = false;
    let releaseWrite: () => void = () => {};
    const writeGate = new Promise<void>((resolve) => {
      releaseWrite = resolve;
    });

    const runGit: RunGit = async (args, cwd) => {
      if (verb(args) === "clone") {
        clones += 1;
        const name = args[args.length - 1] ?? ".kit-memory";
        const cloneDest = join(cwd, name);
        enteredClone = true;
        await writeGate;
        await mkdir(join(cloneDest, ".git", "objects"), { recursive: true });
        await writeFile(join(cloneDest, ".git", "HEAD"), "ref: refs/heads/main\n");
        for (let i = 0; i < 40; i++) {
          await writeFile(join(cloneDest, ".git", "objects", `blob-${i}`), "x\n");
        }
        return { code: 0, stdout: "", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/projects/") && (!init || !init.method || init.method === "GET")) {
        return new Response("{}", { status: 404 });
      }
      if (u.includes("/namespaces")) {
        return new Response(
          JSON.stringify([
            { id: 3, path: "dev-agency", full_path: "dev-agency" },
          ]),
          { status: 200 },
        );
      }
      if (u.endsWith("/projects") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: 11,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo:
              "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 201 },
        );
      }
      return new Response("bad", { status: 500 });
    });

    const opts = {
      cfg,
      role: "planner" as const,
      projectRoot: root,
      fetchFn: fetchFn as typeof fetch,
      runGit,
    };
    const first = ensureMemoryRepo(opts);
    while (!enteredClone) {
      await new Promise((resolve) => setTimeout(resolve, 5));
    }
    const second = ensureMemoryRepo(opts);
    await new Promise((resolve) => setTimeout(resolve, 20));
    releaseWrite();

    await expect(Promise.all([first, second])).resolves.toBeDefined();
    await access(join(dest, ".git", "HEAD"));
    expect(clones).toBe(1);
  });
});

// commitAndPush writes its askpass helper under `<dir>/.git`, so the fixture
// dir has to be real. Created once for the describe block below.
let FAKE_DIR = "";
beforeAll(async () => {
  FAKE_DIR = await mkdtemp(join(tmpdir(), "kit-mem-unit-"));
  await mkdir(join(FAKE_DIR, ".git"), { recursive: true });
});

/** Read `dir` at call time: `beforeAll` has not run when this module loads. */
const repo = {
  get dir(): string {
    return FAKE_DIR;
  },
  project: {
    id: 1,
    pathWithNamespace: "g/m",
    httpUrlToRepo: "https://example/g/m.git",
    defaultBranch: "main",
  },
  branch: "main",
  token: "tok",
} as MemoryRepo;

const noWait = async () => {};

/** The command git actually runs, after the credential prefix. */
function verb(args: string[]): string {
  const i = args.indexOf("-c");
  // Network calls are `-c credential.helper= -c core.askPass=… fetch|pull|push`.
  return i >= 0 ? args[i + 4] ?? "" : args[0];
}

function fakeRunGit(opts: {
  dirty?: boolean;
  push?: (attempt: number) => { code: number; stdout: string; stderr: string };
  calls?: string[][];
  rebase?: { code: number; stdout: string; stderr: string };
}): RunGit {
  let pushes = 0;
  return async (args) => {
    opts.calls?.push(args);
    switch (verb(args)) {
      case "status":
        return {
          code: 0,
          stdout: opts.dirty === false ? "" : "M shared/index.md\n",
          stderr: "",
        };
      case "push":
        pushes += 1;
        return (opts.push ?? (() => ({ code: 0, stdout: "", stderr: "" })))(
          pushes,
        );
      case "pull":
        return opts.rebase ?? { code: 0, stdout: "", stderr: "" };
      case "rev-parse":
        return { code: 0, stdout: "abc1234\n", stderr: "" };
      case "commit":
        // Commits are `-c user.email=… -c user.name=… commit -m …`.
        return { code: 0, stdout: "", stderr: "" };
      default:
        return { code: 0, stdout: "", stderr: "" };
    }
  };
}

/**
 * A `RunGit` that refuses every network command which is not properly
 * credentialed — the thing the real git does on a private project. A call with
 * the bare env var and no askpass prefix fails here exactly as it fails there.
 */
function credentialEnforcingRunGit(opts: {
  token: string;
  calls?: Array<{ verb: string; args: string[]; env?: NodeJS.ProcessEnv }>;
}): RunGit {
  return async (args, _cwd, env) => {
    opts.calls?.push({ verb: verb(args), args, ...(env ? { env } : {}) });
    const isNetwork = ["fetch", "pull", "push"].includes(verb(args));
    if (isNetwork) {
      const prefixed =
        args.includes("credential.helper=") &&
        args.some((a) => a.startsWith("core.askPass="));
      if (!prefixed || env?.KIT_MEMORY_PAT !== opts.token) {
        return {
          code: 128,
          stdout: "",
          stderr:
            "fatal: could not read Username for 'https://gitlab.example': terminal prompts disabled",
        };
      }
    }
    if (verb(args) === "status") {
      return { code: 0, stdout: "A shared/index.md\n", stderr: "" };
    }
    if (verb(args) === "rev-parse") {
      return { code: 0, stdout: "abc1234\n", stderr: "" };
    }
    return { code: 0, stdout: "", stderr: "" };
  };
}

describe("commitAndPush", () => {
  it("retries push once after rebase", async () => {
    const calls: string[][] = [];
    const runGit = fakeRunGit({
      calls,
      push: (n) =>
        n === 1
          ? { code: 1, stdout: "", stderr: "rejected" }
          : { code: 0, stdout: "", stderr: "" },
    });

    const result = await commitAndPush({
      repo,
      message: "memory: update",
      runGit,
      sleep: noWait,
    });
    expect(result).toEqual({ committed: true, sha: "abc1234", attempts: 2 });
    expect(calls.filter((a) => verb(a) === "push")).toHaveLength(2);
    expect(calls.some((a) => verb(a) === "pull")).toBe(true);
  });

  it("rebases with the credential, so a rejected push is not reported as a conflict", async () => {
    const netCalls: Array<{ verb: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    // This fake fails the rebase pull unless it is credentialed — the real
    // failure mode on a private project. A bare-env pull would throw here.
    const enforcing = credentialEnforcingRunGit({ token: repo.token ?? "", calls: netCalls });
    const pushOnce = fakeRunGit({
      push: (n) =>
        n === 1
          ? { code: 1, stdout: "", stderr: "! [rejected] main -> main (fetch first)" }
          : { code: 0, stdout: "", stderr: "" },
    });
    const runGit: RunGit = async (args, cwd, env) => {
      if (["pull", "push"].includes(verb(args))) {
        // Credential check only; the rejection verdict comes from pushOnce.
        const refused = await enforcing(args, cwd, env);
        if (refused.code !== 0) return refused;
        return pushOnce(args, cwd, env);
      }
      return pushOnce(args, cwd, env);
    };

    const result = await commitAndPush({
      repo,
      message: "m",
      runGit,
      sleep: noWait,
    });
    expect(result).toEqual({ committed: true, sha: "abc1234", attempts: 2 });
    const rebase = netCalls.find((c) => c.verb === "pull");
    expect(rebase?.args).toContain("credential.helper=");
    expect(rebase?.args.some((a) => a.startsWith("core.askPass="))).toBe(true);
    expect(rebase?.env?.KIT_MEMORY_PAT).toBe(repo.token);
  });

  it("rebases on a rejected push but not on a 503", async () => {
    const rebaseCalls: string[][] = [];
    const rejected = fakeRunGit({
      calls: rebaseCalls,
      push: (n) =>
        n === 1
          ? { code: 1, stdout: "", stderr: " ! [rejected] main -> main (fetch first)" }
          : { code: 0, stdout: "", stderr: "" },
    });
    await commitAndPush({
      repo,
      message: "m",
      runGit: rejected,
      sleep: noWait,
    });
    expect(rebaseCalls.some((a) => verb(a) === "pull")).toBe(true);

    const transient: string[][] = [];
    const flaky = fakeRunGit({
      calls: transient,
      push: (n) =>
        n === 1
          ? { code: 1, stdout: "", stderr: "HTTP 503" }
          : { code: 0, stdout: "", stderr: "" },
    });
    await commitAndPush({
      repo,
      message: "m",
      runGit: flaky,
      sleep: noWait,
    });
    expect(transient.some((a) => verb(a) === "pull")).toBe(false);
  });

  it("returns committed=false with no attempt for a clean tree", async () => {
    const calls: string[][] = [];
    const runGit = fakeRunGit({ dirty: false, calls });
    const result = await commitAndPush({
      repo,
      message: "m",
      runGit,
      sleep: noWait,
    });
    expect(result).toEqual({ committed: false, attempts: 0 });
    expect(result.sha).toBeUndefined();
    expect(calls.some((a) => verb(a) === "push")).toBe(false);
  });

  it("returns the short SHA and one attempt on a clean push", async () => {
    const result = await commitAndPush({
      repo,
      message: "m",
      runGit: fakeRunGit({}),
      sleep: noWait,
    });
    expect(result).toEqual({ committed: true, sha: "abc1234", attempts: 1 });
  });

  it("retries a transient failure and reports three attempts", async () => {
    const result = await commitAndPush({
      repo,
      message: "m",
      runGit: fakeRunGit({
        push: (n) =>
          n < 3
            ? { code: 1, stdout: "", stderr: "HTTP 503" }
            : { code: 0, stdout: "", stderr: "" },
      }),
      sleep: noWait,
    });
    expect(result.attempts).toBe(3);
    expect(result.committed).toBe(true);
  });

  it("throws naming the attempt count after three failures", async () => {
    const runGit = fakeRunGit({
      push: () => ({ code: 1, stdout: "", stderr: "HTTP 403 forbidden" }),
    });
    await expect(
      commitAndPush({ repo, message: "m", runGit, sleep: noWait }),
    ).rejects.toThrow(/3 attempts/);
  });

  it("throws immediately when the rebase itself conflicts", async () => {
    const runGit = fakeRunGit({
      push: () => ({ code: 1, stdout: "", stderr: "rejected" }),
      rebase: { code: 1, stdout: "", stderr: "CONFLICT" },
    });
    await expect(
      commitAndPush({ repo, message: "m", runGit, sleep: noWait }),
    ).rejects.toThrow(/rebase failed/);
  });

  it("commits as the asking role, or as kit-memory when none is given", async () => {
    const roleCalls: string[][] = [];
    await commitAndPush({
      repo,
      message: "m",
      role: "steward",
      runGit: fakeRunGit({ calls: roleCalls }),
      sleep: noWait,
    });
    const roleArgs = roleCalls.find((a) => verb(a) === "commit") ?? [];
    expect(roleArgs).toContain("user.name=bot-steward");
    expect(roleArgs).toContain("user.email=bot-steward@slopkit.dev");

    const sharedCalls: string[][] = [];
    await commitAndPush({
      repo,
      message: "m",
      runGit: fakeRunGit({ calls: sharedCalls }),
      sleep: noWait,
    });
    const sharedArgs = sharedCalls.find((a) => verb(a) === "commit") ?? [];
    expect(sharedArgs).toContain("user.name=kit-memory");
    expect(sharedArgs).toContain("user.email=kit@slopkit.dev");
  });

  it("authenticates through a per-call askpass helper that does not survive", async () => {
    const { mkdtemp, mkdir } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const dir = await mkdtemp(join(tmpdir(), "kit-mem-push-"));
    await mkdir(join(dir, ".git"), { recursive: true });

    const seen: Array<{ args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const helpers: string[] = [];
    const base: RunGit = async (args, _cwd, env) => {
      seen.push({ args, ...(env ? { env } : {}) });
      if (args[0] === "status") {
        return { code: 0, stdout: "M x\n", stderr: "" };
      }
      if (args[0] === "rev-parse") {
        return { code: 0, stdout: "abc1234\n", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    // Wrap the askpass helper's own mode/lifetime: record it while pushing.
    const runGit: RunGit = async (args, cwd, env) => {
      if (args[0] === "-c" && args.includes("HEAD:main")) {
        const askPass = args.find((a) => a.startsWith("core.askPass=")) ?? "";
        const helper = askPass.slice("core.askPass=".length);
        helpers.push(helper);
        const { stat } = await import("node:fs/promises");
        const st = await stat(helper);
        expect(st.mode & 0o777).toBe(0o700);
        const { readFile } = await import("node:fs/promises");
        expect(await readFile(helper, "utf8")).toContain("$KIT_MEMORY_PAT");
        // Stripped down to what the real helper would need from env.
        expect(env?.KIT_MEMORY_PAT).toBe("tok");
        expect(env?.GIT_TERMINAL_PROMPT).toBe("0");
        expect(args).toContain("credential.helper=");
        // The token never appears in argv.
        expect(args.join(" ")).not.toContain("tok");
      }
      return base(args, cwd, env);
    };

    const out = await commitAndPush({
      repo: { ...repo, dir },
      message: "m",
      runGit,
      sleep: noWait,
    });
    expect(out.attempts).toBe(1);
    expect(helpers).toHaveLength(1);
    const { access } = await import("node:fs/promises");
    await expect(access(helpers[0])).rejects.toThrow();
  });
});

function defaultRunGitSpy(calls: string[][]): RunGit {
  return async (args) => {
    calls.push(args);
    return { code: 0, stdout: "", stderr: "" };
  };
}

const memoryFetch = (httpUrl: string) =>
  vi.fn(async (url: string, init?: RequestInit) => {
    const u = String(url);
    if (u.includes("/projects/") && (!init || !init.method || init.method === "GET")) {
      return new Response("{}", { status: 404 });
    }
    if (u.includes("/namespaces")) {
      return new Response(
        JSON.stringify([{ id: 3, path: "dev-agency", full_path: "dev-agency" }]),
        { status: 200 },
      );
    }
    if (u.endsWith("/projects") && init?.method === "POST") {
      return new Response(
        JSON.stringify({
          id: 11,
          path_with_namespace: "dev-agency/kit-memory",
          http_url_to_repo: httpUrl,
          default_branch: "main",
        }),
        { status: 201 },
      );
    }
    return new Response("bad", { status: 500 });
  });

describe("ensureMemoryRepo remote hygiene", () => {
  it("rewrites origin to the plain URL after a fresh clone", async () => {
    const { mkdtemp } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "kit-mem-plain-"));
    const calls: string[][] = [];
    const netCalls: Array<{ verb: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const enforcing = credentialEnforcingRunGit({ token: cfg.token, calls: netCalls });
    const runGit: RunGit = async (args, cwd, env) => {
      calls.push(args);
      if (verb(args) === "clone") {
        // Refuse an uncredentialed clone, as the real server would.
        const refused = await enforcing(args, cwd, env);
        if (refused.code !== 0) return refused;
        const cloneDest = join(cwd, args[args.length - 1]);
        await (await import("node:fs/promises")).mkdir(join(cloneDest, ".git"), {
          recursive: true,
        });
        return refused;
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    await ensureMemoryRepo({
      cfg,
      role: "developer",
      projectRoot: root,
      fetchFn: memoryFetch("https://gitlab.example/dev-agency/kit-memory.git") as typeof fetch,
      runGit,
    });
    const setUrl = calls.find((a) => verb(a) === "remote" && a[1] === "set-url");
    expect(setUrl).toEqual([
      "remote",
      "set-url",
      "origin",
      "https://gitlab.example/dev-agency/kit-memory.git",
    ]);
    expect(calls.some((a) => a.some((arg) => arg.includes("oauth2:")) && a[0] !== "clone"))
      .toBe(false);
  });

  it("rewrites a pre-existing oauth2 origin on the existing-checkout path", async () => {
    const { mkdtemp, mkdir, access, readdir } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "kit-mem-existing-"));
    const dest = join(root, ".kit-memory");
    await mkdir(join(dest, ".git"), { recursive: true });
    const calls: string[][] = [];
    const netCalls: Array<{ verb: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    const spy = defaultRunGitSpy(calls);
    // Fails any network command that is not credentialed, so a missing askpass
    // shows up as a failed refresh instead of an invisible success.
    const enforcing = credentialEnforcingRunGit({ token: cfg.token, calls: netCalls });
    const runGit: RunGit = async (args, cwd, env) => {
      if (["fetch", "pull", "push"].includes(verb(args))) {
        calls.push(args);
        return enforcing(args, cwd, env);
      }
      return spy(args, cwd);
    };
    await ensureMemoryRepo({
      cfg,
      role: "developer",
      projectRoot: root,
      fetchFn: memoryFetch("https://gitlab.example/dev-agency/kit-memory.git") as typeof fetch,
      runGit,
    });
    const setUrl = calls.find((a) => verb(a) === "remote" && a[1] === "set-url");
    expect(setUrl).toEqual([
      "remote",
      "set-url",
      "origin",
      "https://gitlab.example/dev-agency/kit-memory.git",
    ]);
    // The rewrite precedes the fetch that would otherwise use the token.
    const idxSetUrl = calls.findIndex((a) => verb(a) === "remote");
    const idxFetch = calls.findIndex((a) => verb(a) === "fetch");
    expect(idxSetUrl).toBeGreaterThanOrEqual(0);
    expect(idxSetUrl).toBeLessThan(idxFetch);
    // Both network commands on this path answer the credential prompt: the
    // askpass prefix is present AND the token is in the child env.
    for (const name of ["fetch", "pull"]) {
      const hit = netCalls.find((e) => e.verb === name);
      expect(hit).toBeDefined();
      expect(hit?.args).toContain("credential.helper=");
      expect(hit?.args.some((a) => a.startsWith("core.askPass="))).toBe(true);
      expect(hit?.env?.KIT_MEMORY_PAT).toBe(cfg.token);
      expect(hit?.env?.GIT_TERMINAL_PROMPT).toBe("0");
    }
    // No askpass helper survives either path. The fake runGit writes nothing,
    // so an empty helper directory is cleaned up too — either way the file is
    // gone, which is the property that matters.
    await expect(access(join(dest, ".git", "kit-askpass.sh"))).rejects.toThrow();
    const gitEntries = await readdir(join(dest, ".git")).catch(() => [] as string[]);
    expect(gitEntries).not.toContain("kit-askpass.sh");
  });
});

describe("ensureMemoryRepo seeding", () => {
  it("writes no stubs and pushes nothing when seed is false", async () => {
    const { mkdtemp, mkdir, access } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "kit-mem-no-seed-"));
    const dir = join(root, ".kit-memory");
    await mkdir(join(dir, ".git"), { recursive: true });
    const verbs: string[] = [];
    const runGit: RunGit = async (args) => {
      const name = verb(args);
      verbs.push(name);
      if (name === "status") {
        return { code: 0, stdout: "A shared/index.md\n", stderr: "" };
      }
      if (name === "rev-parse") {
        return { code: 0, stdout: "abc1234\n", stderr: "" };
      }
      return { code: 0, stdout: "", stderr: "" };
    };

    await ensureMemoryRepo({
      cfg,
      role: "indexer",
      projectRoot: root,
      fetchFn: memoryFetch("https://gitlab.example/dev-agency/kit-memory.git") as typeof fetch,
      runGit,
      seed: false,
    });

    expect(verbs).not.toContain("commit");
    expect(verbs).not.toContain("push");
    await expect(access(join(dir, "roles"))).rejects.toThrow();
  });

  it("pushes the seeded stubs with the configured token, not anonymously", async () => {
    const { mkdtemp, mkdir } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const root = await mkdtemp(join(tmpdir(), "kit-mem-seed-"));
    await mkdir(join(root, ".kit-memory", ".git"), { recursive: true });

    const netCalls: Array<{ verb: string; args: string[]; env?: NodeJS.ProcessEnv }> = [];
    // Refuses an uncredentialed push, so "the push carried the PAT" is a
    // property of the fake, not something the assertion alone can fake.
    const enforcing = credentialEnforcingRunGit({ token: cfg.token, calls: netCalls });
    const runGit: RunGit = async (args, _cwd, env) => {
      if (verb(args) === "status") {
        return { code: 0, stdout: "A shared/index.md\n", stderr: "" };
      }
      if (verb(args) === "rev-parse") {
        return { code: 0, stdout: "deadbee\n", stderr: "" };
      }
      if (["fetch", "pull", "push"].includes(verb(args))) {
        return enforcing(args, _cwd, env);
      }
      return { code: 0, stdout: "", stderr: "" };
    };
    await ensureMemoryRepo({
      cfg,
      role: "developer",
      projectRoot: root,
      fetchFn: memoryFetch("https://gitlab.example/dev-agency/kit-memory.git") as typeof fetch,
      runGit,
    });
    // The seed commit reached the network, credentialed, and the refresh
    // before it did too.
    const pushes = netCalls.filter((c) => c.verb === "push");
    expect(pushes).toHaveLength(1);
    expect(pushes[0]?.env?.KIT_MEMORY_PAT).toBe(cfg.token);
    for (const name of ["fetch", "pull"]) {
      const hit = netCalls.find((c) => c.verb === name);
      expect(hit?.args.some((a) => a.startsWith("core.askPass="))).toBe(true);
    }
  });
});

describe("askpass helper body", () => {
  it("gives oauth2 for the username prompt and the PAT for the password", async () => {
    const { mkdtemp, mkdir, readFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { spawnSync } = await import("node:child_process");
    const dir = await mkdtemp(join(tmpdir(), "kit-askpass-"));
    await mkdir(join(dir, ".git"), { recursive: true });

    let helperPath = "";
    let written = "";
    const runGit: RunGit = async (args, _cwd, env) => {
      const askPass = args.find((a) => a.startsWith("core.askPass=")) ?? "";
      helperPath = askPass.slice("core.askPass=".length);
      written = await readFile(helperPath, "utf8");
      // git passes the full prompt text as the argument.
      const ask = (prompt: string) => {
        const out = spawnSync("sh", [helperPath, prompt], {
          encoding: "utf8",
          env: { ...env, KIT_MEMORY_PAT: "s3cret" },
        });
        return out.stdout.trim();
      };
      expect(ask("Username for 'https://gitlab.example': ")).toBe("oauth2");
      expect(ask("Password for 'https://oauth2@gitlab.example': ")).toBe(
        "s3cret",
      );
      return { code: 0, stdout: "", stderr: "" };
    };
    await withAskpass(dir, "s3cret", runGit, ["push", "origin", "HEAD:main"]);

    // The PAT must not be offered for the username slot.
    expect(written).toContain("oauth2");
    expect(written).not.toMatch(/^printf '%s\\n' "\$KIT_MEMORY_PAT"$/m);
  });

  it("gives x-access-token for the username prompt when asked to (GitHub)", async () => {
    const { mkdtemp, mkdir } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const { spawnSync } = await import("node:child_process");
    const dir = await mkdtemp(join(tmpdir(), "kit-askpass-"));
    await mkdir(join(dir, ".git"), { recursive: true });
    let user = "";
    const runGit: RunGit = (args, _cwd, env) => {
      const helper = (args.find((a) => a.startsWith("core.askPass=")) ?? "").slice("core.askPass=".length);
      user = spawnSync("sh", [helper, "Username for 'https://github.com': "], {
        encoding: "utf8",
        env: { ...process.env, ...env },
      }).stdout.trim();
      return Promise.resolve({ code: 0, stdout: "", stderr: "" });
    };
    await withAskpass(dir, "ghs_x", runGit, ["fetch", "origin"], "x-access-token");
    expect(user).toBe("x-access-token");
  });

  it("leaves the person's own ~/.git-credentials alone", async () => {
    const { mkdtemp, readFile, writeFile } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const home = await mkdtemp(join(tmpdir(), "kit-askpass-home-"));
    const credentials = join(home, ".git-credentials");
    await writeFile(credentials, "https://me:mine@example.invalid\n");
    vi.stubEnv("HOME", home);
    try {
      const runGit: RunGit = async () => ({ code: 0, stdout: "", stderr: "" });
      await withAskpass(home, "s3cret", runGit, ["fetch", "origin"]);
    } finally {
      vi.unstubAllEnvs();
    }
    expect(await readFile(credentials, "utf8")).toBe("https://me:mine@example.invalid\n");
  });

  it("does not leave an empty .git behind when it had to create one", async () => {
    const { mkdtemp, access } = await import("node:fs/promises");
    const { tmpdir } = await import("node:os");
    const { join } = await import("node:path");
    const parent = await mkdtemp(join(tmpdir(), "kit-askpass-parent-"));
    const runGit: RunGit = async () => ({
      code: 0,
      stdout: "",
      stderr: "",
    });
    await withAskpass(parent, "s3cret", runGit, ["clone", "u", "dest"]);
    await expect(access(join(parent, ".git"))).rejects.toThrow();
  });
});
