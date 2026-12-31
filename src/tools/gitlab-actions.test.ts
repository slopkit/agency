import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { ToolStep } from "@flue/runtime";
import { afterEach, describe, expect, it, vi } from "vitest";
import { HUMAN, KIT, STATUS } from "../gitlab/labels.ts";
import {
  createAskHumanTool,
  createCommentTool,
  createMergeTool,
  createOpenDraftTool,
  createPushBranchTool,
  createSplitToPlansTool,
} from "./gitlab-actions.ts";
import { mergeOwner } from "../relay/pipeline-wake.ts";
import { resolvePushBranch } from "./core/gitlab-actions.ts";
import type { ToolContext } from "./types.ts";
import type { GitLabClient } from "../gitlab/client.ts";
import { gitLabForge } from "../forge/gitlab.ts";

function mockGitlab() {
  return {
    createMrNote: vi.fn(async () => ({ id: 99 })),
    createCommitComment: vi.fn(async () => ({ id: 44 })),
    uploadFile: vi.fn(async (path: string) => ({
      alt: path,
      url: `/uploads/secret/${path}`,
      full_path: `/uploads/secret/${path}`,
      markdown: `![${path}](/uploads/secret/${path})`,
    })),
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
    listMergeRequestsByLabels: vi.fn(async () => ({ mrs: [], pages: 0 })),
    listMergeRequestsCreatedSince: vi.fn(async () => []),
  } as unknown as GitLabClient;
}

function makeCtx(
  overrides: Partial<ToolContext> = {},
): ToolContext {
  return {
    role: "scaffolder",
    projectId: "1",
    mrIid: 3,
    forge: gitLabForge(mockGitlab()),
    getCurrentLabels: async () => [STATUS.draft],
    getLabelEvents: async () => [],
    applyStatusChange: async () => undefined,
    ...overrides,
  };
}

const stepStub: ToolStep = {
  async do(_name, fn) {
    return await fn();
  },
};

const runOpts = {
  signal: new AbortController().signal,
  log: { info() {}, warn() {}, error() {} },
  toolCallId: "t1",
  step: stepStub,
};

describe("mr_comment", () => {
  it("posts via GitLab API", async () => {
    const gitlab = mockGitlab();
    const tool = createCommentTool(makeCtx({ role: "planner", forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: { body: "hello human" },
      ...runOpts,
    }) as { output: { noteId: number } };
    const posted = vi.mocked(gitlab.createMrNote).mock.calls[0]?.[1] ?? "";
    expect(posted.startsWith("hello human")).toBe(true);
    expect(posted).toContain("\n\n---\n\n");
    expect(posted).toContain(
      "[Runtime session](https://rig-runtime.slopkit.dev/sessions/agency-1-3-planner)",
    );
    expect(result.output.noteId).toBe(99);
  });

  it("links the MR and the note it posted", async () => {
    const gitlab = mockGitlab();
    (gitlab as unknown as { getProject: () => Promise<unknown> }).getProject = vi.fn(
      async () => ({ id: 1, web_url: "https://gitlab.example/g/p/" }),
    );
    const tool = createCommentTool(makeCtx({ role: "planner", forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: { body: "hello human" },
      ...runOpts,
    }) as { output: { webUrl?: string; noteUrl?: string } };
    expect(result.output.webUrl).toBe("https://gitlab.example/g/p/-/merge_requests/3");
    expect(result.output.noteUrl).toBe(
      "https://gitlab.example/g/p/-/merge_requests/3#note_99",
    );
  });

  it("still posts when the project's page cannot be read", async () => {
    const gitlab = mockGitlab();
    (gitlab as unknown as { getProject: () => Promise<unknown> }).getProject = vi.fn(
      async () => {
        throw new Error("403");
      },
    );
    const tool = createCommentTool(makeCtx({ role: "planner", forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: { body: "hello human" },
      ...runOpts,
    }) as { output: { posted: boolean; noteUrl?: string } };
    expect(result.output.posted).toBe(true);
    expect(result.output.noteUrl).toBeUndefined();
  });

  it("posts a commit comment when there is no MR", async () => {
    const gitlab = mockGitlab();
    const tool = createCommentTool(makeCtx({
      role: "documenter",
      mrIid: 0,
      commitSha: "deadbeef0123456789abcd",
      forge: gitLabForge(gitlab),
    }));
    const result = await tool.run({
      data: { body: "internal change without impact on external API." },
      ...runOpts,
    }) as { output: { posted: boolean; commitSha?: string } };
    expect(gitlab.createMrNote).not.toHaveBeenCalled();
    expect(gitlab.createCommitComment).toHaveBeenCalledWith(
      "deadbeef0123456789abcd",
      expect.stringContaining("internal change"),
    );
    expect(result.output.commitSha).toBe("deadbeef0123456789abcd");
  });

  it("uploads screenshots and appends them without moving the footer", async () => {
    const gitlab = mockGitlab();
    const tool = createCommentTool(makeCtx({ role: "tester", forge: gitLabForge(gitlab) }));
    await tool.run({
      data: {
        body: "Preview verified.",
        images: [{
          path: ".hunt/runs/ab12/pricing/screens/pricing.png",
          caption: "Trial expiry · Pricing · trial expired",
        }],
      },
      ...runOpts,
    });
    expect(gitlab.uploadFile).toHaveBeenCalledWith(
      expect.stringMatching(/\/\.hunt\/runs\/ab12\/pricing\/screens\/pricing\.png$/),
    );
    const posted = vi.mocked(gitlab.createMrNote).mock.calls[0]?.[1] ?? "";
    expect(posted.startsWith("Preview verified.")).toBe(true);
    expect(posted).toContain("### Screenshots");
    expect(posted).toContain("**Trial expiry · Pricing · trial expired**");
    expect(posted).toMatch(/!\[[^\]]*\/\.hunt\/runs\/ab12\/pricing\/screens\/pricing\.png\]/);
    // The session footer stays last: a screenshot section is part of the
    // comment body, not something appended after the sessions index.
    expect(posted.indexOf("### Screenshots")).toBeLessThan(
      posted.indexOf("[Runtime session]"),
    );
  });

  it.each([
    [["a.png"], "### Screenshots\n"],
    [["a.mp4", "b.cast"], "### Recordings\n"],
    [["a.png", "b.webm"], "### Screenshots and recordings\n"],
  ])("heads %j with what it holds", async (paths, heading) => {
    const gitlab = mockGitlab();
    const tool = createCommentTool(makeCtx({ role: "tester", forge: gitLabForge(gitlab) }));
    await tool.run({
      data: { body: "Verified.", images: paths.map((path) => ({ path })) },
      ...runOpts,
    });
    expect(vi.mocked(gitlab.createMrNote).mock.calls[0]?.[1]).toContain(heading);
  });

  it("refuses images on a commit comment with no MR", async () => {
    const gitlab = mockGitlab();
    const tool = createCommentTool(makeCtx({
      role: "tester",
      mrIid: 0,
      commitSha: "deadbeef0123456789abcd",
      forge: gitLabForge(gitlab),
    }));
    await expect(tool.run({
      data: {
        body: "internal change",
        images: [{ path: "screen.png" }],
      },
      ...runOpts,
    })).rejects.toThrow("Images need a merge request");
    expect(gitlab.uploadFile).not.toHaveBeenCalled();
    expect(gitlab.createCommitComment).not.toHaveBeenCalled();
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
    const tool = createSplitToPlansTool(makeCtx({ forge: gitLabForge(gitlab) }));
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
    const tool = createSplitToPlansTool(makeCtx({ forge: gitLabForge(gitlab), mrIid: 9 }));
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
    const branch = await resolvePushBranch({ mrIid: 3, forge: gitLabForge(gitlab) });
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
    const branch = await resolvePushBranch({ mrIid: 3, forge: gitLabForge(gitlab) });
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
    const tool = createPushBranchTool(makeCtx({ forge: gitLabForge(gitlab) }));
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
    const tool = createPushBranchTool(makeCtx({ forge: gitLabForge(gitlab) }));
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

  it("deletes a path that exists only on the branch", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-push-rm-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME = "plan/hello-txt";
    const gitlab = mockGitlab();
    // The stray file is on the branch, not on disk: a delete needs no local
    // copy, which is what blocked the developer session on !2.
    gitlab.getFile = vi.fn(async (path: string) =>
      path === "demo-project/hello.txt" ? "hello\n" : null
    );
    const tool = createPushBranchTool(makeCtx({ forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: {
        commitMessage: "Remove stray nested workdir artifact",
        paths: [],
        removals: ["demo-project/hello.txt"],
      },
      ...runOpts,
    }) as { output: { pushed: boolean; removed: string[] } };
    expect(result.output.pushed).toBe(true);
    expect(result.output.removed).toEqual(["demo-project/hello.txt"]);
    expect(gitlab.commitFiles).toHaveBeenCalledWith({
      branch: "plan/hello-txt",
      commitMessage: "Remove stray nested workdir artifact",
      actions: [{
        action: "delete",
        filePath: "demo-project/hello.txt",
      }],
    });
  });

  it("pushes a create and a removal in one commit", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-push-mixed-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME = "plan/hello-txt";
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(dir, "hello.txt"), "hello\n", "utf8");
    const gitlab = mockGitlab();
    gitlab.getFile = vi.fn(async (path: string) =>
      path === "demo-project/hello.txt" ? "hello\n" : null
    );
    const tool = createPushBranchTool(makeCtx({ forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: {
        commitMessage: "hello.txt at the root, stray copy gone",
        paths: ["hello.txt"],
        removals: ["demo-project/hello.txt"],
      },
      ...runOpts,
    }) as { output: { pushed: boolean; files: string[]; removed: string[] } };
    expect(result.output.files).toEqual([
      "hello.txt",
      "demo-project/hello.txt",
    ]);
    expect(result.output.removed).toEqual(["demo-project/hello.txt"]);
    expect(gitlab.commitFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        actions: [
          { action: "create", filePath: "hello.txt", content: "hello\n" },
          { action: "delete", filePath: "demo-project/hello.txt" },
        ],
      }),
    );
  });

  it("skips a removal the branch no longer carries", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-push-rm-gone-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME = "plan/hello-txt";
    const gitlab = mockGitlab();
    const tool = createPushBranchTool(makeCtx({ forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: {
        commitMessage: "Remove stray nested workdir artifact",
        paths: [],
        removals: ["demo-project/hello.txt"],
      },
      ...runOpts,
    }) as { output: { pushed: boolean; reason: string } };
    expect(result.output.pushed).toBe(false);
    expect(result.output.reason).toBe("unchanged");
    expect(gitlab.commitFiles).not.toHaveBeenCalled();
  });

  it("refuses a path that escapes the repository", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-push-escape-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME = "plan/hello-txt";
    const gitlab = mockGitlab();
    const tool = createPushBranchTool(makeCtx({ forge: gitLabForge(gitlab) }));
    await expect(tool.run({
      data: {
        commitMessage: "escape",
        paths: [],
        removals: ["../secrets.txt"],
      },
      ...runOpts,
    })).rejects.toThrow(/escapes the repository/);
    expect(gitlab.commitFiles).not.toHaveBeenCalled();
  });

  it("refuses to push and remove the same path", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-push-both-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME = "plan/hello-txt";
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(dir, "hello.txt"), "hello\n", "utf8");
    const gitlab = mockGitlab();
    const tool = createPushBranchTool(makeCtx({ forge: gitLabForge(gitlab) }));
    await expect(tool.run({
      data: {
        commitMessage: "both",
        paths: ["hello.txt"],
        removals: ["hello.txt"],
      },
      ...runOpts,
    })).rejects.toThrow(/Cannot push and remove the same path/);
  });
});

describe("git_push_branch project root", () => {
  let dir: string;
  const cwd = process.cwd();
  afterEach(async () => {
    process.chdir(cwd);
    if (dir) await rm(dir, { recursive: true, force: true });
    delete process.env.CI_PROJECT_DIR;
    delete process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME;
  });

  it("resolves the clone below the session workdir", async () => {
    const { mkdir, writeFile } = await import("node:fs/promises");
    dir = await mkdtemp(join(tmpdir(), "kit-root-"));
    const clone = join(dir, "demo-project");
    await mkdir(join(clone, ".git"), { recursive: true });
    await writeFile(join(clone, "hello.txt"), "hello\n", "utf8");
    process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME = "plan/hello-txt";
    process.chdir(dir);
    const gitlab = mockGitlab();
    const tool = createPushBranchTool(makeCtx({ forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: {
        commitMessage: "hello.txt at the root",
        paths: ["hello.txt"],
      },
      ...runOpts,
    }) as { output: { pushed: boolean } };
    expect(result.output.pushed).toBe(true);
    // Without the fix this was read as `<workdir>/hello.txt` (absent) and the
    // agent pushed a nested `demo-project/hello.txt` instead.
    expect(gitlab.commitFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        actions: [{
          action: "create",
          filePath: "hello.txt",
          content: "hello\n",
        }],
      }),
    );
  });

  it("reads mr_comment screenshots from the clone, not the session workdir", async () => {
    const { mkdir } = await import("node:fs/promises");
    dir = await mkdtemp(join(tmpdir(), "kit-root-img-"));
    const clone = join(dir, "demo-project");
    await mkdir(join(clone, ".git"), { recursive: true });
    process.chdir(dir);
    const gitlab = mockGitlab();
    const tool = createCommentTool(makeCtx({ role: "tester", forge: gitLabForge(gitlab) }));
    await tool.run({
      data: {
        body: "Preview verified.",
        images: [{ path: "e2e/.hunt/runs/r1/smoke/screens/home.png" }, { path: "/tmp/abs.png" }],
      },
      ...runOpts,
    });
    // A Hunt suite in a subdirectory writes its screens there; the agent names
    // them relative to the repository, and the session starts above it.
    expect(gitlab.uploadFile).toHaveBeenNthCalledWith(
      1,
      join(clone, "e2e/.hunt/runs/r1/smoke/screens/home.png"),
    );
    expect(gitlab.uploadFile).toHaveBeenNthCalledWith(2, "/tmp/abs.png");
  });

  it("resolves the enclosing clone from a subdirectory", async () => {
    const { mkdir, writeFile } = await import("node:fs/promises");
    dir = await mkdtemp(join(tmpdir(), "kit-root-sub-"));
    const clone = join(dir, "demo-project");
    await mkdir(join(clone, ".git"), { recursive: true });
    await mkdir(join(clone, "src"), { recursive: true });
    await writeFile(join(clone, "hello.txt"), "hello\n", "utf8");
    process.env.CI_MERGE_REQUEST_SOURCE_BRANCH_NAME = "plan/hello-txt";
    process.chdir(join(clone, "src"));
    const gitlab = mockGitlab();
    const tool = createPushBranchTool(makeCtx({ forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: { commitMessage: "hello.txt", paths: ["hello.txt"] },
      ...runOpts,
    }) as { output: { pushed: boolean } };
    expect(result.output.pushed).toBe(true);
    expect(gitlab.commitFiles).toHaveBeenCalledWith(
      expect.objectContaining({
        actions: [{
          action: "create",
          filePath: "hello.txt",
          content: "hello\n",
        }],
      }),
    );
  });
});

type MergeOut = {
  merged: boolean;
  reason?: string;
  detail?: string;
  pipelineStatus?: string;
  targetBranch?: string;
};

function mergeGitlab(overrides: Record<string, unknown> = {}) {
  return {
    getMergeRequest: vi.fn(async () => ({
      id: 1,
      iid: 3,
      title: "t",
      state: "opened",
      labels: [STATUS.deployApproved],
      draft: false,
      web_url: "https://example/mr/3",
      source_branch: "plan/x",
      target_branch: "main",
      sha: "abc",
      has_conflicts: false,
    })),
    listMergeRequestPipelines: vi.fn(async () => [
      { id: 9, status: "success", web_url: "https://example/p/9" },
    ]),
    mergeMergeRequest: vi.fn(async () => ({
      state: "merged",
      iid: 3,
      web_url: "https://example/mr/3",
    })),
    updateMergeRequest: vi.fn(async () => ({
      state: "opened",
      iid: 3,
      draft: false,
    })),
    ...overrides,
  } as unknown as GitLabClient;
}

describe("mr_ask_human", () => {
  function askCtx(labels: string[], role: ToolContext["role"] = "developer") {
    const updateMergeRequest = vi.fn(
      async (_iid: number, _body: Record<string, unknown>) => ({}),
    );
    const createMrNote = vi.fn(
      async (_iid: number, _body: string) => ({ id: 55 }),
    );
    const gitlab = {
      getMergeRequest: vi.fn(async () => ({
        id: 1,
        iid: 3,
        title: "t",
        state: "opened",
        labels,
        draft: false,
        source_branch: "plan/x",
        target_branch: "main",
        has_conflicts: false,
      })),
      updateMergeRequest,
      createMrNote,
    } as unknown as GitLabClient;
    return { context: makeCtx({ role, forge: gitLabForge(gitlab) }), updateMergeRequest, createMrNote };
  }

  it("applies human::question and posts the question as a note", async () => {
    const { context, updateMergeRequest, createMrNote } = askCtx([KIT.task]);
    const tool = createAskHumanTool(context);
    const result = await tool.run({
      data: { question: "Which database should this target?" },
      ...runOpts,
    }) as { output: { label: string; noteId: number; labelAdded: boolean } };
    expect(updateMergeRequest).toHaveBeenCalledWith(3, {
      labels: `${KIT.task},${HUMAN.question}`,
    });
    const body = String(createMrNote.mock.calls[0]?.[1] ?? "");
    expect(body).toContain("asks a human");
    expect(body).toContain("Which database should this target?");
    expect(result.output.label).toBe(HUMAN.question);
    expect(result.output.labelAdded).toBe(true);
    expect(result.output.noteId).toBe(55);
  });

  it("posts a second question without adding the label twice", async () => {
    const { context, updateMergeRequest, createMrNote } = askCtx([
      KIT.task,
      HUMAN.question,
    ]);
    const tool = createAskHumanTool(context);
    const result = await tool.run({
      data: { question: "And which region?" },
      ...runOpts,
    }) as { output: { labelAdded: boolean } };
    expect(updateMergeRequest).not.toHaveBeenCalled();
    expect(createMrNote).toHaveBeenCalledTimes(1);
    expect(result.output.labelAdded).toBe(false);
  });

  it("refuses a merged MR", async () => {
    const gitlab = {
      getMergeRequest: vi.fn(async () => ({
        iid: 3,
        state: "merged",
        labels: [KIT.task],
      })),
    } as unknown as GitLabClient;
    const tool = createAskHumanTool(makeCtx({ forge: gitLabForge(gitlab) }));
    await expect(
      tool.run({ data: { question: "Can we ship?" }, ...runOpts }),
    ).rejects.toThrow(/cannot ask a human on a merged/);
  });

  it("refuses an empty question", async () => {
    const { context } = askCtx([KIT.task]);
    const tool = createAskHumanTool(context);
    await expect(
      tool.run({ data: { question: "   " }, ...runOpts }),
    ).rejects.toThrow(/needs the question/);
  });
});

describe("mr_merge", () => {
  it("merges when deploy-approved and the latest pipeline is green", async () => {
    const gitlab = mergeGitlab();
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
    expect(gitlab.mergeMergeRequest).toHaveBeenCalledWith(3, { sha: "abc" });
  });

  it("refuses when the latest pipeline is not green", async () => {
    const gitlab = mergeGitlab({
      listMergeRequestPipelines: vi.fn(async () => [
        { id: 9, status: "failed", web_url: "https://example/p/9" },
      ]),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("pipeline_not_green");
    expect(result.output.pipelineStatus).toBe("failed");
    expect(gitlab.mergeMergeRequest).not.toHaveBeenCalled();
  });

  it("merges when the newest failed pipeline has no failed job", async () => {
    for (
      const jobs of [
        [{ id: 1, name: "test-node", status: "success" }],
        [
          { id: 1, name: "test-node", status: "success" },
          { id: 2, name: "lint", status: "skipped" },
        ],
        [],
      ]
    ) {
      const listPipelineJobs = vi.fn(async () => jobs);
      const gitlab = mergeGitlab({
        listMergeRequestPipelines: vi.fn(async () => [
          { id: 9, status: "failed", web_url: "https://example/p/9" },
        ]),
        listPipelineJobs,
      });
      const tool = createMergeTool(makeCtx({
        role: "developer",
        forge: gitLabForge(gitlab),
        getCurrentLabels: async () => [STATUS.deployApproved],
      }));
      const result = await tool.run({ data: {}, ...runOpts }) as {
        output: MergeOut;
      };
      expect(result.output.merged).toBe(true);
      expect(listPipelineJobs).toHaveBeenCalledWith(9);
      expect(gitlab.mergeMergeRequest).toHaveBeenCalled();
    }
  });

  it("still refuses a failed pipeline that has a failed job", async () => {
    const gitlab = mergeGitlab({
      listMergeRequestPipelines: vi.fn(async () => [
        { id: 9, status: "failed", web_url: "https://example/p/9" },
      ]),
      listPipelineJobs: vi.fn(async () => [
        { id: 1, name: "test-node", status: "failed" },
      ]),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("pipeline_not_green");
    expect(gitlab.mergeMergeRequest).not.toHaveBeenCalled();
  });

  it("still refuses when a failed pipeline's jobs cannot be read", async () => {
    const gitlab = mergeGitlab({
      listMergeRequestPipelines: vi.fn(async () => [
        { id: 9, status: "failed", web_url: "https://example/p/9" },
      ]),
      listPipelineJobs: vi.fn(async () => {
        throw new Error("500 second page");
      }),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("pipeline_not_green");
  });

  it("still refuses on a forge with no job listing", async () => {
    const mergeChange = vi.fn(async () => ({
      state: "merged",
      iid: 3,
      web_url: "https://example/mr/3",
    }));
    const forge = {
      kind: "github",
      getChange: async () => ({
        number: 3,
        id: 1,
        title: "t",
        description: null,
        state: "open",
        labels: [STATUS.deployApproved],
        draft: false,
        url: "https://example/mr/3",
        sourceBranch: "plan/x",
        targetBranch: "main",
        headSha: "abc",
        hasConflicts: false,
      }),
      listCiRuns: async () => [{ id: 9, status: "failed" }],
      mergeChange,
      updateChange: vi.fn(async () => {}),
    } as unknown as ToolContext["forge"];
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge,
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("pipeline_not_green");
    expect(mergeChange).not.toHaveBeenCalled();
  });

  it("still refuses a running pipeline", async () => {
    const gitlab = mergeGitlab({
      listMergeRequestPipelines: vi.fn(async () => [
        { id: 9, status: "running", web_url: "https://example/p/9" },
      ]),
      listPipelineJobs: vi.fn(async () => [
        { id: 1, name: "test-node", status: "success" },
      ]),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("pipeline_not_green");
  });

  it("refuses while an agent question is open", async () => {
    const gitlab = mergeGitlab();
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [
        STATUS.deployApproved,
        HUMAN.question,
      ],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("question_open");
    expect(result.output.detail).toContain("human::question");
    expect(gitlab.mergeMergeRequest).not.toHaveBeenCalled();
  });

  it("refuses when status is not deploy-approved", async () => {
    const gitlab = mergeGitlab();
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.readyForReview],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("not_deploy_approved");
    expect(gitlab.mergeMergeRequest).not.toHaveBeenCalled();
  });

  it("returns already merged without calling merge again", async () => {
    const gitlab = mergeGitlab({
      getMergeRequest: vi.fn(async () => ({
        iid: 3,
        state: "merged",
        labels: [STATUS.deployApproved],
        target_branch: "main",
        sha: "abc",
      })),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
    expect(gitlab.mergeMergeRequest).not.toHaveBeenCalled();
  });

  it("merges when every pipeline was skipped", async () => {
    // A documentation commit is markdown only, so its pipeline is skipped. The
    // newest pipeline that actually ran is the pre-docs build, and green there
    // is the intent.
    const gitlab = mergeGitlab({
      listMergeRequestPipelines: vi.fn(async () => [
        { id: 12, status: "skipped", web_url: "https://example/p/12" },
        { id: 11, status: "skipped", web_url: "https://example/p/11" },
      ]),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
  });

  it("reads the newest non-skipped pipeline, not the newest one", async () => {
    const gitlab = mergeGitlab({
      listMergeRequestPipelines: vi.fn(async () => [
        { id: 12, status: "skipped", web_url: "https://example/p/12" },
        { id: 11, status: "success", web_url: "https://example/p/11" },
      ]),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
  });

  it("refuses when a skipped pipeline hides a red build", async () => {
    const gitlab = mergeGitlab({
      listMergeRequestPipelines: vi.fn(async () => [
        { id: 12, status: "skipped", web_url: "https://example/p/12" },
        { id: 11, status: "failed", web_url: "https://example/p/11" },
      ]),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("pipeline_not_green");
  });

  it("refuses a canceled newest pipeline", async () => {
    const gitlab = mergeGitlab({
      listMergeRequestPipelines: vi.fn(async () => [
        { id: 13, status: "canceled", web_url: "https://example/p/13" },
        { id: 11, status: "success", web_url: "https://example/p/11" },
      ]),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("pipeline_not_green");
  });

  it("merges when there is no pipeline", async () => {
    const gitlab = mergeGitlab({
      listMergeRequestPipelines: vi.fn(async () => []),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
    expect(gitlab.mergeMergeRequest).toHaveBeenCalled();
  });

  it("undrafts before merging a still-draft MR", async () => {
    const gitlab = mergeGitlab({
      getMergeRequest: vi.fn(async () => ({
        iid: 3,
        title: "Draft: Add hello.txt",
        state: "opened",
        labels: [STATUS.deployApproved],
        draft: true,
        target_branch: "main",
        sha: "abc",
        has_conflicts: false,
      })),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
    expect(gitlab.updateMergeRequest).toHaveBeenCalledWith(3, {
      draft: false,
      title: "Add hello.txt",
    });
    expect(gitlab.mergeMergeRequest).toHaveBeenCalled();
  });

  /** A context whose merge is allowed: the label list is re-read at merge time. */
  function mergeableCtx(
    rereadLabels: string[],
    overrides: Record<string, unknown> = {},
    gateLabels: string[] = [STATUS.deployApproved],
    role: ToolContext["role"] = "developer",
  ): ToolContext {
    const getMergeRequest = vi.fn()
      .mockResolvedValueOnce({
        id: 1,
        iid: 3,
        title: "t",
        state: "opened",
        labels: [STATUS.deployApproved],
        draft: false,
        web_url: "https://example/mr/3",
        source_branch: "plan/x",
        target_branch: "main",
        sha: "abc",
        has_conflicts: false,
      })
      .mockResolvedValueOnce({ iid: 3, state: "merged", labels: rereadLabels });
    return makeCtx({
      role,
      forge: gitLabForge(mergeGitlab({ getMergeRequest, ...overrides })),
      getCurrentLabels: async () => gateLabels,
    });
  }

  it("clears the status label after a merge, from a list re-read after it", async () => {
    // The order is the point: the write happens after the merge returns, from
    // a list re-read then, so it carries what the merge webhook just wrote.
    const order: string[] = [];
    const mergeMergeRequest = vi.fn(async () => {
      order.push("merge");
      return { state: "merged", iid: 3, web_url: "https://example/mr/3" };
    });
    const updateMergeRequest = vi.fn(async () => {
      order.push("update");
      return { state: "merged", iid: 3, draft: false };
    });
    const tool = createMergeTool(mergeableCtx(
      [KIT.task, STATUS.blocked, HUMAN.question],
      { mergeMergeRequest, updateMergeRequest },
    ));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
    expect(updateMergeRequest).toHaveBeenCalledWith(3, {
      labels: KIT.task,
    });
    expect(order).toEqual(["merge", "update"]);
  });

  it("still reports the merge when clearing the labels fails", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const tool = createMergeTool(mergeableCtx([STATUS.blocked], {
        updateMergeRequest: vi.fn(async () => {
          throw new Error("403 from GitLab");
        }),
      }));
      const result = await tool.run({ data: {}, ...runOpts }) as {
        output: MergeOut;
      };
      expect(result.output.merged).toBe(true);
      const logged = error.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(logged).toContain("live-work labels not cleared");
    } finally {
      error.mockRestore();
    }
  });

  it("falls back to the pre-merge list when the re-read fails", async () => {
    // The defect this task closes: a failed re-read must not leave the status
    // on the merged MR. The fallback is the set the gate read, minus statuses.
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const getMergeRequest = vi.fn()
        .mockResolvedValueOnce({
          id: 1,
          iid: 3,
          title: "t",
          state: "opened",
          labels: [STATUS.deployApproved],
          draft: false,
          web_url: "https://example/mr/3",
          source_branch: "plan/x",
          target_branch: "main",
          sha: "abc",
          has_conflicts: false,
        })
        .mockRejectedValueOnce(new Error("502 from GitLab"));
      const updateMergeRequest = vi.fn(async () => ({
        state: "merged",
        iid: 3,
        draft: false,
      }));
      const tool = createMergeTool(mergeableCtx(
        [],
        { getMergeRequest, updateMergeRequest },
        [STATUS.deployApproved, KIT.task],
      ));
      const result = await tool.run({ data: {}, ...runOpts }) as {
        output: MergeOut;
      };
      expect(result.output.merged).toBe(true);
      expect(updateMergeRequest).toHaveBeenCalledWith(3, {
        labels: KIT.task,
      });
      const logged = error.mock.calls.map((call) => call.join(" ")).join("\n");
      expect(logged).toContain("labels unreadable after merge");
    } finally {
      error.mockRestore();
    }
  });

  it("never writes when the re-read fails and the pre-merge list had no status", async () => {
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const getMergeRequest = vi.fn()
        .mockResolvedValueOnce({
          id: 1,
          iid: 3,
          title: "t",
          state: "opened",
          labels: [KIT.spec, KIT.protector],
          draft: false,
          web_url: "https://example/mr/3",
          source_branch: "plan/x",
          target_branch: "main",
          sha: "abc",
          has_conflicts: false,
        })
        .mockRejectedValueOnce(new Error("502 from GitLab"));
      const updateMergeRequest = vi.fn(async () => ({
        state: "merged",
        iid: 3,
        draft: false,
      }));
      // A guardian spec merges without the human label, so the gate list can
      // carry no status at all — the only shape where the fallback has nothing
      // to strip and a write would only blank the MR.
      const tool = createMergeTool(mergeableCtx(
        [],
        { getMergeRequest, updateMergeRequest },
        [KIT.spec, KIT.protector],
        "guardian",
      ));
      const result = await tool.run({ data: {}, ...runOpts }) as {
        output: MergeOut;
      };
      expect(result.output.merged).toBe(true);
      expect(updateMergeRequest).not.toHaveBeenCalled();
    } finally {
      error.mockRestore();
    }
  });

  it("writes no labels when the MR carries no status", async () => {
    const updateMergeRequest = vi.fn(async () => ({
      state: "merged",
      iid: 3,
      draft: false,
    }));
    const tool = createMergeTool(mergeableCtx(
      [KIT.task],
      { updateMergeRequest },
    ));
    await tool.run({ data: {}, ...runOpts });
    expect(updateMergeRequest).not.toHaveBeenCalled();
  });

  it("reports conflicts instead of merging", async () => {
    const gitlab = mergeGitlab({
      getMergeRequest: vi.fn(async () => ({
        iid: 3,
        state: "opened",
        labels: [STATUS.deployApproved],
        target_branch: "main",
        sha: "abc",
        has_conflicts: true,
      })),
    });
    const tool = createMergeTool(makeCtx({
      role: "developer",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [STATUS.deployApproved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("conflicts");
    expect(result.output.targetBranch).toBe("main");
    expect(gitlab.mergeMergeRequest).not.toHaveBeenCalled();
  });

  it("lets documenter merge kit::docs from approved when preview is absent", async () => {
    const gitlab = mergeGitlab({
      getMergeRequest: vi.fn(async () => ({
        iid: 3,
        state: "opened",
        labels: [KIT.docs, STATUS.approved],
        draft: false,
        target_branch: "main",
        sha: "abc",
        has_conflicts: false,
      })),
    });
    const tool = createMergeTool(makeCtx({
      role: "documenter",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [KIT.docs, STATUS.approved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
    expect(gitlab.mergeMergeRequest).toHaveBeenCalled();
  });

  it("refuses documenter merge of kit::docs from approved when preview is set", async () => {
    const gitlab = mergeGitlab();
    const tool = createMergeTool(makeCtx({
      role: "documenter",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [KIT.docs, KIT.preview, STATUS.approved],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("not_deploy_approved");
    expect(gitlab.mergeMergeRequest).not.toHaveBeenCalled();
  });

  it("lets documenter merge kit::docs from deploy-approved", async () => {
    const gitlab = mergeGitlab();
    const tool = createMergeTool(makeCtx({
      role: "documenter",
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => [
        KIT.docs,
        KIT.preview,
        STATUS.deployApproved,
      ],
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
  });

  it("guardian merges its own kit::spec via explicit mrIid when green", async () => {
    const gitlab = mergeGitlab({
      getMergeRequest: vi.fn(async () => ({
        iid: 7, state: "opened", labels: [KIT.spec, KIT.protector], draft: true,
        title: "Spec: demo", target_branch: "main", sha: "abc", has_conflicts: false,
      })),
    });
    const tool = createMergeTool(makeCtx({ role: "guardian", forge: gitLabForge(gitlab), mrIid: 0 }));
    const result = await tool.run({ data: { mrIid: 7 }, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
    expect(gitlab.updateMergeRequest).toHaveBeenCalledWith(7, expect.objectContaining({ draft: false }));
    expect(gitlab.mergeMergeRequest).toHaveBeenCalledWith(7, { sha: "abc" });
  });

  it("guardian does not merge a non-spec MR without deploy-approved", async () => {
    const gitlab = mergeGitlab({
      getMergeRequest: vi.fn(async () => ({
        iid: 7, state: "opened", labels: [STATUS.readyForReview], draft: false,
        target_branch: "main", sha: "abc", has_conflicts: false,
      })),
    });
    const tool = createMergeTool(makeCtx({ role: "guardian", forge: gitLabForge(gitlab), mrIid: 0 }));
    const result = await tool.run({ data: { mrIid: 7 }, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("not_deploy_approved");
    expect(gitlab.mergeMergeRequest).not.toHaveBeenCalled();
  });

  it("guardian merges its kit::spec without waiting for the project pipeline", async () => {
    const gitlab = mergeGitlab({
      getMergeRequest: vi.fn(async () => ({
        iid: 7, state: "opened", labels: [KIT.spec, KIT.protector], draft: false,
        title: "Spec: demo", target_branch: "main", sha: "abc", has_conflicts: false,
      })),
      listMergeRequestPipelines: vi.fn(async () => [
        { id: 9, status: "failed", web_url: "https://example/p/9" },
      ]),
    });
    const tool = createMergeTool(makeCtx({ role: "guardian", forge: gitLabForge(gitlab), mrIid: 0 }));
    const result = await tool.run({ data: { mrIid: 7 }, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
    expect(gitlab.listMergeRequestPipelines).not.toHaveBeenCalled();
    expect(gitlab.mergeMergeRequest).toHaveBeenCalledWith(7, { sha: "abc" });
  });

  it("guardian spec merge still refuses when the MR has conflicts", async () => {
    const gitlab = mergeGitlab({
      getMergeRequest: vi.fn(async () => ({
        iid: 7, state: "opened", labels: [KIT.spec, KIT.protector], draft: false,
        title: "Spec: demo", target_branch: "main", sha: "abc", has_conflicts: true,
      })),
    });
    const tool = createMergeTool(makeCtx({ role: "guardian", forge: gitLabForge(gitlab), mrIid: 0 }));
    const result = await tool.run({ data: { mrIid: 7 }, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("conflicts");
    expect(gitlab.mergeMergeRequest).not.toHaveBeenCalled();
  });

  it("lets the janitor merge its kit::refactor MR", async () => {
    const gitlab = mergeGitlab({
      getMergeRequest: vi.fn(async () => ({
        iid: 7,
        state: "opened",
        labels: [KIT.refactor, STATUS.deployApproved],
        draft: false,
        title: "refactor: demo",
        target_branch: "main",
        sha: "abc",
        has_conflicts: false,
      })),
    });
    const tool = createMergeTool(makeCtx({ role: "janitor", forge: gitLabForge(gitlab), mrIid: 0 }));
    const result = await tool.run({ data: { mrIid: 7 }, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(true);
    expect(gitlab.mergeMergeRequest).toHaveBeenCalledWith(7, { sha: "abc" });
  });

  it("refuses a developer merge of the janitor's refactor MR", async () => {
    const gitlab = mergeGitlab({
      getMergeRequest: vi.fn(async () => ({
        iid: 7,
        state: "opened",
        labels: [KIT.refactor, STATUS.deployApproved],
        draft: false,
        title: "refactor: demo",
        target_branch: "main",
        sha: "abc",
        has_conflicts: false,
      })),
    });
    const tool = createMergeTool(makeCtx({ role: "developer", forge: gitLabForge(gitlab), mrIid: 0 }));
    const result = await tool.run({ data: { mrIid: 7 }, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("not_refactor_lane");
    expect(gitlab.mergeMergeRequest).not.toHaveBeenCalled();
  });

  it("refuses a janitor merge of a non-refactor MR", async () => {
    const gitlab = mergeGitlab({
      getMergeRequest: vi.fn(async () => ({
        iid: 7,
        state: "opened",
        labels: [KIT.task, STATUS.deployApproved],
        draft: false,
        title: "feat: demo",
        target_branch: "main",
        sha: "abc",
        has_conflicts: false,
      })),
    });
    const tool = createMergeTool(makeCtx({ role: "janitor", forge: gitLabForge(gitlab), mrIid: 0 }));
    const result = await tool.run({ data: { mrIid: 7 }, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.merged).toBe(false);
    expect(result.output.reason).toBe("not_refactor_lane");
    expect(gitlab.mergeMergeRequest).not.toHaveBeenCalled();
  });

  it.each([
    [KIT.task, STATUS.deployApproved],
    [KIT.epic, STATUS.deployApproved],
    [KIT.spec, STATUS.deployApproved],
    [KIT.refactor, STATUS.deployApproved],
    [KIT.protector, STATUS.deployApproved],
    [KIT.spec, KIT.protector, STATUS.deployApproved],
    [KIT.docs, STATUS.approved],
    [KIT.docs, STATUS.deployApproved],
    [KIT.docs, KIT.preview, STATUS.deployApproved],
  ].map((labels) => ({ labels, name: labels.join(" ") })))("accepts the role a green pipeline wakes: $name", async ({ labels }) => {
    const role = mergeOwner(labels);
    if (!role) throw new Error("nobody is woken to merge");
    const gitlab = mergeGitlab();
    const tool = createMergeTool(makeCtx({
      role,
      forge: gitLabForge(gitlab),
      getCurrentLabels: async () => labels,
    }));
    const result = await tool.run({ data: {}, ...runOpts }) as {
      output: MergeOut;
    };
    expect(result.output.reason, role).toBeUndefined();
    expect(result.output.merged).toBe(true);
  });
});

describe("mr_open_draft docs", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    delete process.env.CI_PROJECT_DIR;
    delete process.env.CI_DEFAULT_BRANCH;
  });

  it("opens an undraft kit::docs MR at ready-for-review", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-docs-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(dir, "README.md"), "# Demo\n", "utf8");
    const gitlab = mockGitlab();
    const tool = createOpenDraftTool(makeCtx({ role: "documenter", forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: {
        kind: "docs",
        slug: "follow-up-3",
        title: "docs: follow-up for !3",
        paths: ["README.md"],
      },
      ...runOpts,
    }) as {
      output: { mrIid: number; sourceBranch: string; labels: string[] };
    };
    expect(result.output.mrIid).toBe(7);
    expect(result.output.sourceBranch).toBe("docs/follow-up-3");
    expect(result.output.labels).toEqual([KIT.docs, STATUS.readyForReview]);
    expect(gitlab.createMergeRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: false,
        labels: [KIT.docs, STATUS.readyForReview],
        sourceBranch: "docs/follow-up-3",
      }),
    );
    expect(gitlab.commitFiles).toHaveBeenCalledWith(
      expect.objectContaining({ commitMessage: "docs: follow-up-3" }),
    );
  });

  it("adds kit::preview when requested", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-docs-preview-"));
    process.env.CI_PROJECT_DIR = dir;
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(dir, "README.md"), "# Demo\n", "utf8");
    const gitlab = mockGitlab();
    const tool = createOpenDraftTool(makeCtx({ role: "documenter", forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: {
        kind: "docs",
        slug: "site",
        title: "docs: site",
        paths: ["README.md"],
        preview: true,
      },
      ...runOpts,
    }) as { output: { labels: string[] } };
    expect(result.output.labels).toEqual([
      KIT.docs,
      STATUS.readyForReview,
      KIT.preview,
    ]);
  });
});

describe("mr_open_draft refactor", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    delete process.env.CI_PROJECT_DIR;
    delete process.env.CI_DEFAULT_BRANCH;
  });

  it("opens an undraft kit::refactor MR at ready-for-review", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-refactor-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    const { mkdir, writeFile } = await import("node:fs/promises");
    await mkdir(join(dir, "src"), { recursive: true });
    await writeFile(join(dir, "src/a.ts"), "export const a = 1;\n", "utf8");
    const gitlab = mockGitlab();
    const tool = createOpenDraftTool(makeCtx({ role: "janitor", forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: {
        kind: "refactor",
        slug: "extract-reader",
        title: "refactor: extract reader",
        paths: ["src/a.ts"],
      },
      ...runOpts,
    }) as {
      output: { mrIid: number; sourceBranch: string; labels: string[] };
    };
    expect(result.output.mrIid).toBe(7);
    expect(result.output.sourceBranch).toBe("refactor/extract-reader");
    expect(result.output.labels).toEqual([KIT.refactor, STATUS.readyForReview]);
    expect(gitlab.createMergeRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: false,
        labels: [KIT.refactor, STATUS.readyForReview],
        sourceBranch: "refactor/extract-reader",
      }),
    );
    expect(gitlab.commitFiles).toHaveBeenCalledWith(
      expect.objectContaining({ commitMessage: "refactor: extract-reader" }),
    );
  });

  it("refuses a refactor MR with no paths", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-refactor-empty-"));
    process.env.CI_PROJECT_DIR = dir;
    const tool = createOpenDraftTool(makeCtx({ role: "janitor" }));
    await expect(tool.run({
      data: {
        kind: "refactor",
        slug: "empty",
        title: "refactor: empty",
        paths: [],
      },
      ...runOpts,
    })).rejects.toThrow(/refactor MR needs paths/);
  });

  it("refuses a second refactor while one is open, before any write", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-refactor-open-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    await writeFile(join(dir, "a.ts"), "export const a = 1;\n", "utf8");
    const gitlab = mockGitlab();
    vi.mocked(gitlab.listMergeRequestsByLabels).mockResolvedValue({
      mrs: [{ iid: 12, labels: [KIT.refactor] }],
      pages: 1,
    } as never);
    const tool = createOpenDraftTool(makeCtx({ role: "janitor", forge: gitLabForge(gitlab) }));
    await expect(tool.run({
      data: {
        kind: "refactor",
        slug: "second",
        title: "refactor: second",
        paths: ["a.ts"],
      },
      ...runOpts,
    })).rejects.toThrow(
      /an open kit::refactor MR \(!12\) already fills the janitor's refactor lane/,
    );
    expect(gitlab.createBranch).not.toHaveBeenCalled();
    expect(gitlab.createMergeRequest).not.toHaveBeenCalled();
  });
});

describe("mr_open_draft janitor plan lane", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    delete process.env.CI_PROJECT_DIR;
    delete process.env.CI_DEFAULT_BRANCH;
  });

  function specFile(slug: string): string {
    return `.slopkit/specs/${slug}/SPEC.md`;
  }

  it("refuses a second janitor plan while one is open", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-spec-lane-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    const { mkdir } = await import("node:fs/promises");
    const planPath = specFile("janitor-first");
    await mkdir(join(dir, ".slopkit/specs/janitor-first"), {
      recursive: true,
    });
    await writeFile(join(dir, planPath), "# Spec\n", "utf8");
    const gitlab = mockGitlab();
    vi.mocked(gitlab.listMergeRequestsByLabels).mockResolvedValue({
      mrs: [{
        iid: 13,
        labels: [KIT.spec],
        author: { username: "bot-janitor" },
      }],
      pages: 1,
    } as never);
    const tool = createOpenDraftTool(makeCtx({ role: "janitor", forge: gitLabForge(gitlab) }));
    await expect(tool.run({
      data: {
        kind: "spec",
        slug: "janitor-first",
        title: "spec: second",
        planPath,
      },
      ...runOpts,
    })).rejects.toThrow(
      /an open kit::spec MR \(!13\) already fills the janitor's plan lane/,
    );
    expect(gitlab.createBranch).not.toHaveBeenCalled();
    expect(gitlab.createMergeRequest).not.toHaveBeenCalled();
  });

  it("ignores another role's open spec", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-spec-other-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    const { mkdir } = await import("node:fs/promises");
    const planPath = specFile("janitor-first");
    await mkdir(join(dir, ".slopkit/specs/janitor-first"), {
      recursive: true,
    });
    await writeFile(join(dir, planPath), "# Spec\n", "utf8");
    const gitlab = mockGitlab();
    vi.mocked(gitlab.listMergeRequestsByLabels).mockResolvedValue({
      mrs: [{
        iid: 14,
        labels: [KIT.spec],
        author: { username: "bot-steward" },
      }],
      pages: 1,
    } as never);
    const tool = createOpenDraftTool(makeCtx({ role: "janitor", forge: gitLabForge(gitlab) }));
    const result = await tool.run({
      data: {
        kind: "spec",
        slug: "janitor-first",
        title: "spec: first",
        planPath,
      },
      ...runOpts,
    }) as { output: { mrIid: number } };
    expect(result.output.mrIid).toBe(7);
    expect(gitlab.createMergeRequest).toHaveBeenCalled();
  });
});

describe("mr_open_draft one clean-up MR a day", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    delete process.env.CI_PROJECT_DIR;
    delete process.env.CI_DEFAULT_BRANCH;
  });

  /** A forge whose janitor already opened `mr`, which has since merged. */
  async function openedToday(mr: { iid: number; labels: string[] }) {
    dir = await mkdtemp(join(tmpdir(), "kit-janitor-day-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    await writeFile(join(dir, "a.ts"), "export const a = 1;\n", "utf8");
    await writeFile(join(dir, "SPEC.md"), "# Spec\n", "utf8");
    const gitlab = mockGitlab();
    vi.mocked(gitlab.listMergeRequestsCreatedSince).mockResolvedValue([{
      ...mr,
      state: "merged",
      author: { username: "bot-janitor" },
    }] as never);
    return gitlab;
  }
  const refactor = {
    kind: "refactor" as const,
    slug: "second",
    title: "refactor: second",
    paths: ["a.ts"],
  };
  const spec = {
    kind: "spec" as const,
    slug: "janitor-second",
    title: "spec: second",
    planPath: "SPEC.md",
  };

  it.each([
    ["a refactor after a refactor", KIT.refactor, refactor],
    ["a plan after a refactor", KIT.refactor, spec],
    ["a refactor after a plan", KIT.spec, refactor],
  ])("refuses %s, before any write", async (_name, label, data) => {
    const gitlab = await openedToday({ iid: 21, labels: [label] });
    const tool = createOpenDraftTool(makeCtx({
      role: "janitor",
      mrIid: 0,
      runDate: "2026-12-30",
      forge: gitLabForge(gitlab),
    }));
    await expect(tool.run({ data, ...runOpts })).rejects.toThrow(
      /the janitor already opened !21 today/,
    );
    expect(gitlab.listMergeRequestsCreatedSince).toHaveBeenCalledWith(
      "2026-12-30T00:00:00Z",
    );
    expect(gitlab.createBranch).not.toHaveBeenCalled();
    expect(gitlab.createMergeRequest).not.toHaveBeenCalled();
  });

  it("opens one MR when one response asks for both", async () => {
    const gitlab = await openedToday({ iid: 21, labels: [KIT.refactor] });
    vi.mocked(gitlab.listMergeRequestsCreatedSince).mockImplementation(async () =>
      vi.mocked(gitlab.createMergeRequest).mock.calls.length === 0
        ? []
        : [{ iid: 7, labels: [KIT.refactor] }] as never
    );
    const tool = createOpenDraftTool(makeCtx({
      role: "janitor",
      mrIid: 0,
      forge: gitLabForge(gitlab),
    }));
    const settled = await Promise.allSettled([
      tool.run({ data: refactor, ...runOpts }),
      tool.run({ data: spec, ...runOpts }),
    ]);
    expect(settled.map((s) => s.status)).toEqual(["fulfilled", "rejected"]);
    expect(gitlab.createMergeRequest).toHaveBeenCalledTimes(1);
  });

  it("still opens the plan a person asked for on an MR", async () => {
    const gitlab = await openedToday({ iid: 21, labels: [KIT.refactor] });
    const tool = createOpenDraftTool(makeCtx({
      role: "janitor",
      mrIid: 3,
      forge: gitLabForge(gitlab),
    }));
    await tool.run({ data: spec, ...runOpts });
    expect(gitlab.createMergeRequest).toHaveBeenCalled();
  });

  it("does not hold the scaffolder that splits the janitor's plan", async () => {
    const gitlab = await openedToday({ iid: 21, labels: [KIT.spec] });
    const tool = createOpenDraftTool(makeCtx({
      role: "scaffolder",
      mrIid: 0,
      forge: gitLabForge(gitlab),
    }));
    await tool.run({
      data: { kind: "epic", slug: "e", title: "epic: e", planPath: "SPEC.md" },
      ...runOpts,
    });
    expect(gitlab.createMergeRequest).toHaveBeenCalled();
  });
});

describe("mr_open_draft links the plan to its MR", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    delete process.env.CI_PROJECT_DIR;
    delete process.env.CI_DEFAULT_BRANCH;
  });

  it("writes the new iid into the plan frontmatter and the workdir copy", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-link-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    const { mkdir, readFile, writeFile } = await import("node:fs/promises");
    const rel = ".slopkit/plans/tasks/demo-task/plan.md";
    await mkdir(join(dir, ".slopkit/plans/tasks/demo-task"), { recursive: true });
    await writeFile(
      join(dir, rel),
      "---\ntitle: Demo\nkind: task\nspec: demo\n---\nBody.\n",
      "utf8",
    );
    const gitlab = mockGitlab();
    const tool = createOpenDraftTool(makeCtx({ forge: gitLabForge(gitlab) }));
    await tool.run({
      data: { kind: "task", slug: "demo", title: "Task: demo", planPath: rel },
      ...runOpts,
    });

    const calls = vi.mocked(gitlab.commitFiles).mock.calls;
    expect(calls).toHaveLength(2);
    const link = calls[1][0] as {
      commitMessage: string;
      actions: Array<{ action: string; filePath: string; content: string }>;
    };
    expect(link.commitMessage).toBe("plan: link demo to !7");
    expect(link.actions[0].action).toBe("update");
    expect(link.actions[0].content).toContain("mr_iid: 7");

    const local = await readFile(join(dir, rel), "utf8");
    expect(local).toContain("mr_iid: 7");
    expect(local).toContain("spec: demo"); // other keys survive the round trip
    expect(local).not.toContain("mr_iid: 7\nmr_iid");
  });

  it("keeps an existing mr_iid when it already matches", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-link-same-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    const { mkdir, writeFile } = await import("node:fs/promises");
    const rel = ".slopkit/plans/tasks/same/plan.md";
    await mkdir(join(dir, ".slopkit/plans/tasks/same"), { recursive: true });
    await writeFile(
      join(dir, rel),
      "---\ntitle: Same\nmr_iid: 7\n---\nBody.\n",
      "utf8",
    );
    const gitlab = mockGitlab();
    const tool = createOpenDraftTool(makeCtx({ forge: gitLabForge(gitlab) }));
    await tool.run({
      data: { kind: "task", slug: "same", title: "Task: same", planPath: rel },
      ...runOpts,
    });
    // One commit for the file, none for the link.
    expect(vi.mocked(gitlab.commitFiles).mock.calls).toHaveLength(1);
  });

  it("does not touch docs MRs", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-link-docs-"));
    process.env.CI_PROJECT_DIR = dir;
    const { writeFile } = await import("node:fs/promises");
    await writeFile(join(dir, "README.md"), "# Demo\n", "utf8");
    const gitlab = mockGitlab();
    const tool = createOpenDraftTool(makeCtx({ role: "documenter", forge: gitLabForge(gitlab) }));
    await tool.run({
      data: { kind: "docs", slug: "d", title: "docs", paths: ["README.md"] },
      ...runOpts,
    });
    expect(vi.mocked(gitlab.commitFiles).mock.calls).toHaveLength(1);
  });
});

describe("mr_open_draft spec", () => {
  let dir: string;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    delete process.env.CI_PROJECT_DIR;
    delete process.env.CI_DEFAULT_BRANCH;
  });

  it("opens a draft kit::spec MR on a spec/ branch", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-spec-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    const { mkdir, writeFile } = await import("node:fs/promises");
    const rel = ".slopkit/specs/steward-demo/SPEC.md";
    await mkdir(join(dir, ".slopkit/specs/steward-demo"), { recursive: true });
    await writeFile(join(dir, rel), "# Demo\n", "utf8");
    const gitlab = mockGitlab();
    const tool = createOpenDraftTool(
      makeCtx({ role: "steward", mrIid: 0, forge: gitLabForge(gitlab) }),
    );
    const result = await tool.run({
      data: {
        kind: "spec",
        slug: "steward-demo",
        title: "Spec: demo",
        planPath: rel,
      },
      ...runOpts,
    }) as {
      output: { mrIid: number; sourceBranch: string; labels: string[] };
    };
    expect(result.output.sourceBranch).toBe("spec/steward-demo");
    expect(result.output.labels).toEqual([KIT.spec, STATUS.draft]);
    expect(gitlab.createMergeRequest).toHaveBeenCalledWith(
      expect.objectContaining({
        draft: true,
        labels: [KIT.spec, STATUS.draft],
        sourceBranch: "spec/steward-demo",
      }),
    );
    expect(gitlab.commitFiles).toHaveBeenCalledWith(
      expect.objectContaining({ commitMessage: "spec: steward-demo" }),
    );
  });

  it("adds kit::protector to guardian specs", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-spec-guardian-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    const { mkdir, writeFile } = await import("node:fs/promises");
    const rel = ".slopkit/specs/guardian-demo/SPEC.md";
    await mkdir(join(dir, ".slopkit/specs/guardian-demo"), { recursive: true });
    await writeFile(join(dir, rel), "# Demo\n", "utf8");
    const gitlab = mockGitlab();
    const tool = createOpenDraftTool(
      makeCtx({ role: "guardian", mrIid: 0, forge: gitLabForge(gitlab) }),
    );
    const result = await tool.run({
      data: {
        kind: "spec",
        slug: "guardian-demo",
        title: "Spec",
        planPath: rel,
      },
      ...runOpts,
    }) as {
      output: { labels: string[] };
    };
    expect(result.output.labels).toEqual([KIT.spec, KIT.protector, STATUS.draft]);
  });

  it("opens a spec MR with an empty description when none is given", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-spec-guardian-desc-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    const { mkdir, writeFile } = await import("node:fs/promises");
    const rel = ".slopkit/specs/guardian-desc/SPEC.md";
    await mkdir(join(dir, ".slopkit/specs/guardian-desc"), { recursive: true });
    await writeFile(join(dir, rel), "# Demo\n", "utf8");
    const gitlab = mockGitlab();
    const tool = createOpenDraftTool(
      makeCtx({ role: "guardian", mrIid: 0, forge: gitLabForge(gitlab) }),
    );
    await tool.run({
      data: {
        kind: "spec",
        slug: "guardian-desc",
        title: "Spec",
        planPath: rel,
      },
      ...runOpts,
    });
    // The tool stays generic: an MR may open with no description. The
    // planning agent writes the plan block with `mr_update_description`;
    // a stub ("Opened by …") only hid a run that forgot to.
    expect(gitlab.createMergeRequest).toHaveBeenCalledWith(
      expect.objectContaining({ description: "" }),
    );
  });
});

/**
 * Flue serializes every durable step's return value and rejects `undefined`.
 * Regression: steps whose callback returned void (create-branch, commit)
 * crashed the turn with "value must not contain undefined values".
 */
function assertSerializable(value: unknown, path: string): void {
  if (value === undefined) {
    throw new Error(`${path} value must not contain undefined values`);
  }
  if (Array.isArray(value)) {
    value.forEach((item, i) => assertSerializable(item, `${path}[${i}]`));
  } else if (value && typeof value === "object") {
    for (const [key, item] of Object.entries(value)) {
      assertSerializable(item, `${path}.${key}`);
    }
  }
}

const strictStep: ToolStep = {
  async do(name, fn) {
    const value = await fn();
    assertSerializable(value, `Tool step "${name}"`);
    return value;
  },
};

describe("durable step values", () => {
  let dir: string | undefined;
  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    delete process.env.CI_PROJECT_DIR;
    delete process.env.KIT_AGENT_MODE;
    delete process.env.CI_DEFAULT_BRANCH;
  });

  it("mr_open_draft records serializable step values", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-strict-draft-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.CI_DEFAULT_BRANCH = "main";
    const { mkdir, writeFile } = await import("node:fs/promises");
    const rel = ".slopkit/plans/tasks/x/plan.md";
    await mkdir(join(dir, ".slopkit/plans/tasks/x"), { recursive: true });
    await writeFile(join(dir, rel), "# X\n", "utf8");
    const tool = createOpenDraftTool(makeCtx());
    await expect(
      tool.run({
        data: { kind: "task", slug: "x", title: "X", planPath: rel },
        ...runOpts,
        step: strictStep,
      }),
    ).resolves.toBeTruthy();
  });

  it("spec_split_to_plans records serializable step values", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-strict-split-"));
    process.env.CI_PROJECT_DIR = dir;
    process.env.KIT_AGENT_MODE = "split";
    const tool = createSplitToPlansTool(makeCtx());
    await expect(
      tool.run({
        data: {
          items: [{ kind: "task", slug: "x", title: "X", body: "# X\n" }],
        },
        ...runOpts,
        step: strictStep,
      }),
    ).resolves.toBeTruthy();
  });
});
