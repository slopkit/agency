import { access, mkdtemp, mkdir, readFile, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { rmSync } from "node:fs";
import type { Job } from "../queue/jobs.ts";
import { runFlue } from "./flue.ts";
import {
  COLD_START_MESSAGE_PREFIX,
  createWarmEnv,
  runClaimedJob,
  sandboxWarmKey,
  sleepIdleSandboxes,
  sleepSandbox,
  wakeSandbox,
  type RunClaimedJobDeps,
} from "./runner.ts";

function sampleJob(overrides: Partial<Job> = {}): Job {
  return {
    id: "job-1",
    projectId: "42",
    mrIid: 7,
    mrId: 1001,
    role: "developer",
    mode: "agent",
    message: "please implement",
    reason: "human_note",
    coldStartHint: false,
    status: "running",
    workerId: "w1",
    error: null,
    createdAt: new Date(),
    startedAt: new Date(),
    finishedAt: null,
    ...overrides,
  };
}

function mockWarm(now?: () => number) {
  const spawned: string[] = [];
  const killed: number[] = [];
  const warm = createWarmEnv({
    spawnKeepAlive: (dir) => {
      spawned.push(dir);
      return { pid: 9000 + spawned.length };
    },
    killKeepAlive: (h) => {
      killed.push(h.pid);
    },
    now,
  });
  return { warm, spawned, killed };
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe("runFlue", () => {
  it("invokes agency flue bin when devenv is off", async () => {
    const spawnFn = vi.fn(async () => 0);
    const code = await runFlue(
      {
        agentFile: "/opt/agency/src/agents/developer.ts",
        conversationId: "kit-mr-1001-developer",
        message: "go",
        data: '{"role":"developer"}',
        cwd: "/sandbox",
        env: { KIT_USE_DEVENV: "0", KIT_AGENCY_ROOT: "/opt/agency" },
      },
      spawnFn,
      async () => true,
    );
    expect(code).toBe(0);
    expect(spawnFn).toHaveBeenCalledWith(
      "/opt/agency/node_modules/.bin/flue",
      [
        "run",
        "/opt/agency/src/agents/developer.ts",
        "--id",
        "kit-mr-1001-developer",
        "--message",
        "go",
        "--data",
        '{"role":"developer"}',
      ],
      expect.objectContaining({ cwd: "/sandbox" }),
    );
  });

  it("wraps with devenv shell when KIT_USE_DEVENV and devenv.yaml exist", async () => {
    const spawnFn = vi.fn(async () => 0);
    await runFlue(
      {
        agentFile: "/opt/agency/src/agents/developer.ts",
        conversationId: "kit-mr-1-developer",
        message: "go",
        cwd: "/sandbox",
        env: { KIT_USE_DEVENV: "1", KIT_AGENCY_ROOT: "/opt/agency" },
      },
      spawnFn,
      async (p) => p.endsWith("devenv.yaml"),
    );
    expect(spawnFn).toHaveBeenCalledWith(
      "devenv",
      [
        "shell",
        "--",
        "/opt/agency/node_modules/.bin/flue",
        "run",
        "/opt/agency/src/agents/developer.ts",
        "--id",
        "kit-mr-1-developer",
        "--message",
        "go",
      ],
      expect.objectContaining({ cwd: "/sandbox" }),
    );
  });

  it("falls back to flue bin when devenv.yaml is missing", async () => {
    const spawnFn = vi.fn(async () => 0);
    await runFlue(
      {
        agentFile: "/a.ts",
        conversationId: "id",
        message: "m",
        cwd: "/sandbox",
        env: { KIT_AGENCY_ROOT: "/opt/agency" },
      },
      spawnFn,
      async () => false,
    );
    expect(spawnFn).toHaveBeenCalledWith(
      "/opt/agency/node_modules/.bin/flue",
      expect.arrayContaining(["run"]),
      expect.any(Object),
    );
  });
});

describe("warm env", () => {
  it("wake spawns keep-alive; second wake is no-op; sleep kills", () => {
    const { warm, spawned, killed } = mockWarm();
    const key = sandboxWarmKey("42", 7, "developer");
    expect(warm.isUp(key)).toBe(false);
    expect(wakeSandbox(warm, key, "/sbx/dev")).toBe("woke");
    expect(spawned).toEqual(["/sbx/dev"]);
    expect(warm.isUp(key)).toBe(true);
    expect(wakeSandbox(warm, key, "/sbx/dev")).toBe("already-up");
    expect(spawned).toHaveLength(1);
    sleepSandbox(warm, key);
    expect(killed).toEqual([9001]);
    expect(warm.isUp(key)).toBe(false);
  });

  it("clearMr kills keep-alives under the MR", () => {
    const { warm, killed } = mockWarm();
    warm.markUp(sandboxWarmKey("42", 7, "developer"), "/a");
    warm.markUp(sandboxWarmKey("42", 7, "reviewer"), "/b");
    warm.markUp(sandboxWarmKey("42", 8, "developer"), "/c");
    warm.clearMr("42", 7);
    expect(warm.isUp(sandboxWarmKey("42", 7, "developer"))).toBe(false);
    expect(warm.isUp(sandboxWarmKey("42", 7, "reviewer"))).toBe(false);
    expect(warm.isUp(sandboxWarmKey("42", 8, "developer"))).toBe(true);
    expect(killed).toHaveLength(2);
  });

  it("idleKeys + sleepIdleSandboxes sleep only stale entries", () => {
    let t = 1_000_000;
    const { warm, killed } = mockWarm(() => t);
    warm.markUp("a/1/developer", "/a");
    t += 1000;
    warm.markUp("a/1/reviewer", "/b");
    t += 1000;
    warm.touch("a/1/reviewer");
    // developer lastUsed=1000000, reviewer=1002000; now=1002000
    // idleMs=1500 → developer idle
    const slept = sleepIdleSandboxes(warm, 1500);
    expect(slept).toEqual(["a/1/developer"]);
    expect(warm.isUp("a/1/developer")).toBe(false);
    expect(warm.isUp("a/1/reviewer")).toBe(true);
    expect(killed).toEqual([9001]);
  });
});

describe("runClaimedJob", () => {
  let root: string;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  function baseDeps(overrides: Partial<RunClaimedJobDeps> = {}): RunClaimedJobDeps {
    const { warm } = mockWarm();
    return {
      agencyRoot: "/opt/agency",
      sandboxBase: root,
      warm,
      completeJob: vi.fn(async () => {}),
      failJob: vi.fn(async () => {}),
      skipWikiRefresh: true,
      materializeSandboxDevenv: async (opts) => {
        await mkdir(join(opts.sandboxDir, "agent-devenv", "roles", opts.role), {
          recursive: true,
        });
        await writeFile(
          join(opts.sandboxDir, "secretspec.toml"),
          '[project]\nname = "t"\nrevision = "1.0"\n',
        );
        await writeFile(
          join(opts.sandboxDir, "devenv.nix"),
          "{ ... }: { }\n",
        );
        await writeFile(
          join(opts.sandboxDir, "devenv.yaml"),
          `imports:\n  - ./agent-devenv/common\n  - ./agent-devenv/roles/${opts.role}\n`,
        );
      },
      preflight: async () => ({
        skip: false,
        message: "go",
        priorSuccessAt: null,
      }),
      runFlue: vi.fn(async () => 0),
      ...overrides,
    };
  }

  it("wipe mode wipes sandboxes and completes without flue", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const sandbox = join(root, "42", "7", "developer", "repo");
    await mkdir(sandbox, { recursive: true });
    await writeFile(join(sandbox, "x"), "keep");

    const { warm } = mockWarm();
    warm.markUp(sandboxWarmKey("42", 7, "developer"), sandbox);
    const completeJob = vi.fn(async () => {});
    const runFlueMock = vi.fn(async () => 0);

    await runClaimedJob(sampleJob({ mode: "wipe" }), {
      ...baseDeps({ warm, completeJob, runFlue: runFlueMock }),
      preflight: async () => {
        throw new Error("preflight should not run for wipe");
      },
    });

    expect(await pathExists(join(root, "42", "7"))).toBe(false);
    expect(warm.isUp(sandboxWarmKey("42", 7, "developer"))).toBe(false);
    expect(completeJob).toHaveBeenCalledWith("job-1");
    expect(runFlueMock).not.toHaveBeenCalled();
  });

  it("preflight skip completes without flue", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const completeJob = vi.fn(async () => {});
    const runFlueMock = vi.fn(async () => 0);

    await runClaimedJob(sampleJob(), {
      ...baseDeps({ completeJob, runFlue: runFlueMock }),
      preflight: async () => ({ skip: true, reason: "already succeeded" }),
    });

    expect(completeJob).toHaveBeenCalledWith("job-1");
    expect(runFlueMock).not.toHaveBeenCalled();
  });

  it("runs flue after layout + devenv; completes on exit 0", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const completeJob = vi.fn(async () => {});
    const runFlueMock = vi.fn(async () => 0);
    const written: string[] = [];
    const { warm, spawned } = mockWarm();

    await runClaimedJob(sampleJob(), {
      ...baseDeps({
        warm,
        completeJob,
        runFlue: runFlueMock,
        onDevenvYamlWritten: (p: string) => written.push(p),
      }),
      preflight: async () => ({
        skip: false,
        message: "do the work",
        priorSuccessAt: null,
      }),
    });

    const sandboxDir = join(root, "42", "7", "developer");
    expect(await pathExists(join(sandboxDir, "repo"))).toBe(true);
    expect(await pathExists(join(sandboxDir, "devenv.yaml"))).toBe(true);
    expect(written).toHaveLength(1);
    expect(spawned).toEqual([sandboxDir]);
    const yaml = await readFile(join(sandboxDir, "devenv.yaml"), "utf8");
    expect(yaml).toMatch(/agent-devenv\/roles\/developer/);

    expect(runFlueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        agentFile: "/opt/agency/src/agents/developer.ts",
        conversationId: "kit-mr-1001-developer",
        message: "do the work",
        cwd: sandboxDir,
      }),
    );
    expect(completeJob).toHaveBeenCalledWith("job-1");
  });

  it("second job on warm sandbox skips devenv regen", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const { warm, spawned } = mockWarm();
    const written: string[] = [];
    const runFlueMock = vi.fn(async () => 0);
    const deps = {
      ...baseDeps({
        warm,
        runFlue: runFlueMock,
        onDevenvYamlWritten: (p: string) => written.push(p),
        completeJob: vi.fn(async () => {}),
        failJob: vi.fn(async () => {}),
      }),
      preflight: async () =>
        ({
          skip: false as const,
          message: "go",
          priorSuccessAt: null,
        }),
    };

    await runClaimedJob(sampleJob({ id: "job-a" }), deps);
    expect(written).toHaveLength(1);
    expect(spawned).toHaveLength(1);
    expect(warm.isUp(sandboxWarmKey("42", 7, "developer"))).toBe(true);

    await runClaimedJob(sampleJob({ id: "job-b" }), deps);
    expect(written).toHaveLength(1);
    expect(spawned).toHaveLength(1);
    expect(runFlueMock).toHaveBeenCalledTimes(2);
    expect(deps.completeJob).toHaveBeenCalledWith("job-b");
  });

  it("prepends cold-start explanation when hint consumed", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    await mkdir(join(root, "42", "7"), { recursive: true });
    await writeFile(join(root, "42", "7", ".cold-start"), "1\n");

    let flueMessage = "";
    await runClaimedJob(sampleJob(), {
      ...baseDeps({
        runFlue: async (opts: { message: string }) => {
          flueMessage = opts.message;
          return 0;
        },
      }),
      preflight: async () => ({
        skip: false,
        message: "continue",
        priorSuccessAt: null,
      }),
    });

    expect(flueMessage).toBe(`${COLD_START_MESSAGE_PREFIX}continue`);
    expect(await pathExists(join(root, "42", "7", ".cold-start"))).toBe(false);
  });

  it("fails the job when flue exits non-zero", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const failJob = vi.fn(async () => {});

    await runClaimedJob(sampleJob(), {
      ...baseDeps({ failJob, runFlue: async () => 3 }),
      preflight: async () => ({
        skip: false,
        message: "go",
        priorSuccessAt: null,
      }),
    });

    expect(failJob).toHaveBeenCalledWith("job-1", "flue exited with code 3");
  });

  it("calls ensureRepo when clone deps provided", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const ensureRepo = vi.fn(async () => {});

    await runClaimedJob(sampleJob(), {
      ...baseDeps({
        ensureRepo,
        clone: {
          cloneUrl: "https://gitlab.example/p.git",
          branch: "feature",
          token: "tok",
        },
        runFlue: async () => 0,
      }),
      preflight: async () => ({
        skip: false,
        message: "go",
        priorSuccessAt: null,
      }),
    });

    expect(ensureRepo).toHaveBeenCalledWith(
      join(root, "42", "7", "developer"),
      {
        cloneUrl: "https://gitlab.example/p.git",
        branch: "feature",
        token: "tok",
      },
    );
  });

  it("calls refreshWikiView after layout (best-effort)", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const refreshWikiView = vi.fn(async () => ({ dir: "/wiki" }));
    const warn = vi.fn();

    await runClaimedJob(sampleJob(), {
      ...baseDeps({
        skipWikiRefresh: false,
        refreshWikiView,
        warn,
        runFlue: async () => 0,
        flueEnv: {
          GITLAB_TOKEN: "tok",
          KIT_MEMORY_GROUP: "dev-agency",
        },
      }),
      preflight: async () => ({
        skip: false,
        message: "go",
        priorSuccessAt: null,
      }),
    });

    expect(refreshWikiView).toHaveBeenCalledWith(
      expect.objectContaining({
        sandboxDir: join(root, "42", "7", "developer"),
        role: "developer",
        token: "tok",
        groupPath: "dev-agency",
      }),
    );
    expect(warn).not.toHaveBeenCalled();
  });

  it("continues when wiki refresh fails", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const warn = vi.fn();
    const completeJob = vi.fn(async () => {});

    await runClaimedJob(sampleJob(), {
      ...baseDeps({
        skipWikiRefresh: false,
        refreshWikiView: async () => {
          throw new Error("wiki boom");
        },
        warn,
        completeJob,
        runFlue: async () => 0,
        flueEnv: {
          GITLAB_TOKEN: "tok",
          KIT_MEMORY_GROUP: "dev-agency",
        },
      }),
      preflight: async () => ({
        skip: false,
        message: "go",
        priorSuccessAt: null,
      }),
    });

    expect(warn).toHaveBeenCalledWith(
      expect.stringContaining("wiki boom"),
    );
    expect(completeJob).toHaveBeenCalledWith("job-1");
  });

  it("uses epic-split conversation id", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const runFlueMock = vi.fn(async () => 0);

    await runClaimedJob(
      sampleJob({ mode: "epic-split", role: "scaffolder" }),
      {
        ...baseDeps({ runFlue: runFlueMock }),
        preflight: async () => ({
          skip: false,
          message: "split tasks",
          priorSuccessAt: null,
        }),
      },
    );

    expect(runFlueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "kit-mr-1001-scaffolder-epic-split",
        message: expect.stringContaining("kit::epic"),
        env: expect.objectContaining({
          KIT_AGENT_MODE: "epic-split",
        }),
      }),
    );
  });

  it("expands a short split stub into full instructions", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    let flueMessage = "";
    const runFlueMock = vi.fn(async (opts: { message: string }) => {
      flueMessage = opts.message;
      return 0;
    });

    await runClaimedJob(
      sampleJob({
        mode: "split",
        role: "scaffolder",
        message: "Split merged kit::spec MR !7",
      }),
      {
        ...baseDeps({ runFlue: runFlueMock }),
        preflight: async (job) => ({
          skip: false,
          message: job.message,
          priorSuccessAt: null,
        }),
      },
    );

    expect(runFlueMock).toHaveBeenCalledWith(
      expect.objectContaining({
        conversationId: "kit-mr-1001-scaffolder-split",
        message: expect.stringContaining("spec_split_to_plans"),
        env: expect.objectContaining({
          KIT_AGENT_MODE: "split",
        }),
      }),
    );
    expect(flueMessage).toContain("do **not** open task MRs in this mode");
  });
});
