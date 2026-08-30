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
  sleepSandbox,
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

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

describe("runFlue", () => {
  it("invokes npx flue run with id and message", async () => {
    const spawnFn = vi.fn(async () => 0);
    const code = await runFlue(
      {
        agentFile: "/opt/agency/src/agents/developer.ts",
        conversationId: "kit-mr-1001-developer",
        message: "go",
        data: '{"role":"developer"}',
        cwd: "/sandbox",
      },
      spawnFn,
    );
    expect(code).toBe(0);
    expect(spawnFn).toHaveBeenCalledWith(
      "npx",
      [
        "flue",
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
});

describe("warm env", () => {
  it("wake is a no-op when already up; sleep clears", () => {
    const warm = createWarmEnv();
    const key = sandboxWarmKey("42", 7, "developer");
    expect(warm.isUp(key)).toBe(false);
    warm.markUp(key);
    expect(warm.isUp(key)).toBe(true);
    sleepSandbox(warm, key);
    expect(warm.isUp(key)).toBe(false);
  });

  it("clearMr drops all roles under the MR", () => {
    const warm = createWarmEnv();
    warm.markUp(sandboxWarmKey("42", 7, "developer"));
    warm.markUp(sandboxWarmKey("42", 7, "reviewer"));
    warm.markUp(sandboxWarmKey("42", 8, "developer"));
    warm.clearMr("42", 7);
    expect(warm.isUp(sandboxWarmKey("42", 7, "developer"))).toBe(false);
    expect(warm.isUp(sandboxWarmKey("42", 7, "reviewer"))).toBe(false);
    expect(warm.isUp(sandboxWarmKey("42", 8, "developer"))).toBe(true);
  });
});

describe("runClaimedJob", () => {
  let root: string;

  afterEach(() => {
    if (root) rmSync(root, { recursive: true, force: true });
  });

  it("wipe mode wipes sandboxes and completes without flue", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const sandbox = join(root, "42", "7", "developer", "repo");
    await mkdir(sandbox, { recursive: true });
    await writeFile(join(sandbox, "x"), "keep");

    const completeJob = vi.fn(async () => {});
    const failJob = vi.fn(async () => {});
    const runFlueMock = vi.fn(async () => 0);
    const warm = createWarmEnv();
    warm.markUp(sandboxWarmKey("42", 7, "developer"));

    await runClaimedJob(sampleJob({ mode: "wipe" }), {
      agencyRoot: "/opt/agency",
      sandboxBase: root,
      warm,
      completeJob,
      failJob,
      preflight: async () => {
        throw new Error("preflight should not run for wipe");
      },
      runFlue: runFlueMock,
    });

    expect(await pathExists(join(root, "42", "7"))).toBe(false);
    expect(warm.isUp(sandboxWarmKey("42", 7, "developer"))).toBe(false);
    expect(completeJob).toHaveBeenCalledWith("job-1");
    expect(runFlueMock).not.toHaveBeenCalled();
    expect(failJob).not.toHaveBeenCalled();
  });

  it("preflight skip completes without flue", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const completeJob = vi.fn(async () => {});
    const runFlueMock = vi.fn(async () => 0);

    await runClaimedJob(sampleJob(), {
      agencyRoot: "/opt/agency",
      sandboxBase: root,
      warm: createWarmEnv(),
      completeJob,
      failJob: vi.fn(async () => {}),
      preflight: async () => ({ skip: true, reason: "already succeeded" }),
      runFlue: runFlueMock,
    });

    expect(completeJob).toHaveBeenCalledWith("job-1");
    expect(runFlueMock).not.toHaveBeenCalled();
  });

  it("runs flue after layout + devenv; completes on exit 0", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const completeJob = vi.fn(async () => {});
    const runFlueMock = vi.fn(async () => 0);
    const written: string[] = [];

    await runClaimedJob(sampleJob(), {
      agencyRoot: "/opt/agency",
      sandboxBase: root,
      warm: createWarmEnv(),
      completeJob,
      failJob: vi.fn(async () => {}),
      preflight: async () => ({
        skip: false,
        message: "do the work",
        priorSuccessAt: null,
      }),
      runFlue: runFlueMock,
      onDevenvYamlWritten: (p) => written.push(p),
    });

    const sandboxDir = join(root, "42", "7", "developer");
    expect(await pathExists(join(sandboxDir, "repo"))).toBe(true);
    expect(await pathExists(join(sandboxDir, "devenv.yaml"))).toBe(true);
    expect(written).toHaveLength(1);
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
    const warm = createWarmEnv();
    const written: string[] = [];
    const runFlueMock = vi.fn(async () => 0);
    const deps = {
      agencyRoot: "/opt/agency",
      sandboxBase: root,
      warm,
      completeJob: vi.fn(async () => {}),
      failJob: vi.fn(async () => {}),
      preflight: async () =>
        ({
          skip: false as const,
          message: "go",
          priorSuccessAt: null,
        }),
      runFlue: runFlueMock,
      onDevenvYamlWritten: (p: string) => written.push(p),
    };

    await runClaimedJob(sampleJob({ id: "job-a" }), deps);
    expect(written).toHaveLength(1);
    expect(warm.isUp(sandboxWarmKey("42", 7, "developer"))).toBe(true);

    await runClaimedJob(sampleJob({ id: "job-b" }), deps);
    expect(written).toHaveLength(1);
    expect(runFlueMock).toHaveBeenCalledTimes(2);
    expect(deps.completeJob).toHaveBeenCalledWith("job-b");
  });

  it("prepends cold-start explanation when hint consumed", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    await mkdir(join(root, "42", "7"), { recursive: true });
    await writeFile(join(root, "42", "7", ".cold-start"), "1\n");

    let flueMessage = "";
    await runClaimedJob(sampleJob(), {
      agencyRoot: "/opt/agency",
      sandboxBase: root,
      warm: createWarmEnv(),
      completeJob: vi.fn(async () => {}),
      failJob: vi.fn(async () => {}),
      preflight: async () => ({
        skip: false,
        message: "continue",
        priorSuccessAt: null,
      }),
      runFlue: async (opts) => {
        flueMessage = opts.message;
        return 0;
      },
    });

    expect(flueMessage).toBe(`${COLD_START_MESSAGE_PREFIX}continue`);
    expect(await pathExists(join(root, "42", "7", ".cold-start"))).toBe(false);
  });

  it("fails the job when flue exits non-zero", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const failJob = vi.fn(async () => {});

    await runClaimedJob(sampleJob(), {
      agencyRoot: "/opt/agency",
      sandboxBase: root,
      warm: createWarmEnv(),
      completeJob: vi.fn(async () => {}),
      failJob,
      preflight: async () => ({
        skip: false,
        message: "go",
        priorSuccessAt: null,
      }),
      runFlue: async () => 3,
    });

    expect(failJob).toHaveBeenCalledWith("job-1", "flue exited with code 3");
  });

  it("calls ensureRepo when clone deps provided", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const ensureRepo = vi.fn(async () => {});

    await runClaimedJob(sampleJob(), {
      agencyRoot: "/opt/agency",
      sandboxBase: root,
      warm: createWarmEnv(),
      clone: {
        cloneUrl: "https://gitlab.example/p.git",
        branch: "feature",
        token: "tok",
      },
      completeJob: vi.fn(async () => {}),
      failJob: vi.fn(async () => {}),
      preflight: async () => ({
        skip: false,
        message: "go",
        priorSuccessAt: null,
      }),
      runFlue: async () => 0,
      ensureRepo,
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

  it("uses epic-split conversation id", async () => {
    root = await mkdtemp(join(tmpdir(), "kit-worker-"));
    const runFlueMock = vi.fn(async () => 0);

    await runClaimedJob(
      sampleJob({ mode: "epic-split", role: "scaffolder" }),
      {
        agencyRoot: "/opt/agency",
        sandboxBase: root,
        warm: createWarmEnv(),
        completeJob: vi.fn(async () => {}),
        failJob: vi.fn(async () => {}),
        preflight: async () => ({
          skip: false,
          message: "split tasks",
          priorSuccessAt: null,
        }),
        runFlue: runFlueMock,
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
        agencyRoot: "/opt/agency",
        sandboxBase: root,
        warm: createWarmEnv(),
        completeJob: vi.fn(async () => {}),
        failJob: vi.fn(async () => {}),
        preflight: async (job) => ({
          skip: false,
          message: job.message,
          priorSuccessAt: null,
        }),
        runFlue: runFlueMock,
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
