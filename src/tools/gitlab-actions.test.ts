import { mkdtemp, readFile, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import { STATUS } from "../gitlab/labels.ts";
import {
  createCommentTool,
  createSplitToPlansTool,
} from "./gitlab-actions.ts";
import type { ToolContext } from "./types.ts";

function mockGitlab() {
  return {
    createMrNote: vi.fn(async () => ({ id: 99 })),
    getFile: vi.fn(async () => null),
    commitFiles: vi.fn(async () => undefined),
    createBranch: vi.fn(async () => undefined),
    createMergeRequest: vi.fn(async () => ({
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
    const plan = await readFile(
      join(dir, ".slopkit/plans/tasks/TASK-001-demo/plan.md"),
      "utf8",
    );
    expect(plan).toContain("title: Demo");
    expect(plan).toContain("Do the thing.");
    expect(gitlab.commitFiles).toHaveBeenCalled();
  });
});
