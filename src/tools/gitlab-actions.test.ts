import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STATUS } from "../gitlab/labels.ts";
import {
  createCommentTool,
  createPushBranchTool,
  createSplitToPlansTool,
  resolvePushBranch,
} from "./gitlab-actions.ts";
import type { ToolContext } from "./types.ts";

function mockGitlab() {
  return {
    createMrNote: vi.fn(async () => ({ id: 99 })),
    getFile: vi.fn(async () => null),
    commitFiles: vi.fn(async () => undefined),
    createBranch: vi.fn(async () => undefined),
    createMergeRequest: vi.fn(async () => ({
      id: 7007,
      iid: 7,
      web_url: "https://example/mr/7",
      labels: [],
      draft: true,
      title: "t",
      state: "opened",
      source_branch: "plan/x",
      target_branch: "main",
    })),
    getMergeRequest: vi.fn(),
  } as unknown as ToolContext["gitlab"];
}

function makeCtx(
  overrides: Partial<ToolContext> = {},
): ToolContext {
  return {
    role: "scaffolder",
    projectId: "1",
    mrIid: 3,
    gitlab: mockGitlab(),
    getCurrentLabels: async () => [STATUS.draft],
    getLabelEvents: async () => [],
    applyStatusChange: async () => undefined,
    ...overrides,
  };
}

const runOpts = {
  signal: new AbortController().signal,
  log: { info() {}, warn() {}, error() {} },
  toolCallId: "t1",
};

describe("mr_comment", () => {
  it("posts via GitLab API", async () => {
    const gitlab = mockGitlab();
    const tool = createCommentTool(makeCtx({ role: "planner", gitlab }));
    const result = await tool.run({
      data: { body: "hello human" },
      ...runOpts,
    }) as { output: { noteId: number } };
    expect(gitlab.createMrNote).toHaveBeenCalledWith(3, "hello human");
    expect(result.output.noteId).toBe(99);
  });
});

describe("spec_split_to_plans", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    delete process.env.CI_PROJECT_DIR;
    delete process.env.KIT_AGENT_MODE;
  });

  it("writes plan files and marker, commits on split mode", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-split-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.KIT_AGENT_MODE = "split";
    const gitlab = mockGitlab();
    const tool = createSplitToPlansTool(makeCtx({ gitlab }));
    const result = await tool.run({
      data: {
        items: [{
          kind: "task",
          slug: "TASK-001-demo",
          title: "Demo",
          body: "# Demo\n\nDo the thing.",
        }],
        specSlug: "demo",
        sourceMrIid: 3,
      },
      ...runOpts,
    }) as { output: { written: string[]; committed: boolean } };
    expect(result.output.committed).toBe(true);
    expect(result.output.written.some((p) => p.includes("TASK-001-demo"))).toBe(
      true,
    );
    expect(result.output.written).toContain(".slopkit/plans/.kit-split-mr-3");
    const plan = await readFile(
      join(dir, ".slopkit/plans/tasks/TASK-001-demo/plan.md"),
      "utf8",
    );
    expect(plan).toContain("title: Demo");
    expect(plan).toContain("Do the thing.");
    expect(gitlab.commitFiles).toHaveBeenCalled();
  });

  it("writes epic-split marker and commits task plans", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-epic-split-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.KIT_AGENT_MODE = "epic-split";
    const gitlab = mockGitlab();
    const tool = createSplitToPlansTool(makeCtx({ gitlab, mrIid: 9 }));
    const result = await tool.run({
      data: {
        items: [{
          kind: "task",
          slug: "TASK-010-auth",
          title: "Auth task",
          body: "# Auth\n",
          parentSlug: "EPIC-001",
        }],
      },
      ...runOpts,
    }) as { output: { written: string[]; committed: boolean } };
    expect(result.output.committed).toBe(true);
    expect(result.output.written).toContain(
      ".slopkit/plans/.kit-split-epic-mr-9",
    );
    expect(gitlab.commitFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        commitMessage: "kit: split tasks from epic !9",
      }),
    );
  });
});

describe("resolvePushBranch", () => {
  afterEach(() => {
    delete process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME;
    delete process.env.CI_COMMIT_REF_NAME;
  });

  it("uses CI MR source branch before calling the API", async () => {
    process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME = "kit/spec-demo";
    const gitlab = mockGitlab();
    const branch = await resolvePushBranch({ mrIid: 3, gitlab });
    expect(branch).toBe("kit/spec-demo");
    expect(gitlab.getMergeRequest).not.toHaveBeenCalled();
  });

  it("loads source_branch from the MR when env is missing", async () => {
    const gitlab = mockGitlab();
    vi.mocked(gitlab.getMergeRequest).mockResolvedValue({
      id: 3003,
      iid: 3,
      title: "t",
      state: "opened",
      labels: [],
      draft: true,
      web_url: "u",
      source_branch: "plan/from-api",
      target_branch: "main",
    });
    const branch = await resolvePushBranch({ mrIid: 3, gitlab });
    expect(branch).toBe("plan/from-api");
  });
});

describe("git_push_branch", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    delete process.env.CI_PROJECT_DIR;
    delete process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME;
  });

  it("omits branch and still pushes to the MR source branch", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-push-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME = "kit/spec-demo";
    const { writeFile, mkdir } = await import("node:fs/promises");
    await mkdir(join(dir, ".slopkit"), { recursive: true });
    await writeFile(join(dir, ".slopkit/note.md"), "hi\n", "utf8");
    const gitlab = mockGitlab();
    const tool = createPushBranchTool(makeCtx({ gitlab }));
    const result = await tool.run({
      data: {
        commitMessage: "docs: note",
        paths: [".slopkit/note.md"],
      },
      ...runOpts,
    }) as { output: { pushed: boolean; branch: string } };
    expect(result.output.pushed).toBe(true);
    expect(result.output.branch).toBe("kit/spec-demo");
    expect(gitlab.commitFiles).toHaveBeenCalledWith(
      expect.objectContaining({ branch: "kit/spec-demo" }),
    );
  });

  it("does not create an empty commit when remote content matches", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-push-same-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME = "plan/add-hello-txt";
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(dir, "hello.txt"), "hello", "utf8");
    const gitlab = mockGitlab();
    gitlab.getFile = vi.fn(async () => "hello");
    const tool = createPushBranchTool(makeCtx({ gitlab }));
    const result = await tool.run({
      data: {
        commitMessage: "feat: add hello.txt with contents hello",
        paths: ["hello.txt"],
      },
      ...runOpts,
    }) as { output: { pushed: boolean; reason: string } };
    expect(result.output.pushed).toBe(false);
    expect(result.output.reason).toBe("unchanged");
    expect(gitlab.commitFiles).not.toHaveBeenCalled();
  });
});
