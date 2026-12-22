import { mkdtemp, mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { ToolStep } from "@flue/runtime";
import { KIT, STATUS } from "../../gitlab/labels.ts";
import type { ToolContext } from "../types.ts";
import { retypeMr } from "./retype.ts";
import type { GitLabClient } from "../../gitlab/client.ts";
import { gitLabForge } from "../../forge/gitlab.ts";

const stepStub: ToolStep = {
  async do(_name, fn) {
    return await fn();
  },
};

function ctx(
  labels: string[],
  title = "Draft: A small fix",
  role: ToolContext["role"] = "scaffolder",
) {
  const updateMergeRequest = vi.fn(
    async (_iid: number, _body: Record<string, unknown>) => ({}),
  );
  const commitFiles = vi.fn(async (_input: {
    branch: string;
    commitMessage: string;
    actions: Array<{ action: string; filePath: string; content: string }>;
  }) => undefined);
  const gitlab = {
    getMergeRequest: vi.fn(async () => ({
      id: 1,
      iid: 3,
      state: "opened",
      title,
      labels,
      source_branch: "spec/demo",
      target_branch: "main",
      has_conflicts: false,
    })),
    updateMergeRequest,
    commitFiles,
  };
  return {
    updateMergeRequest,
    commitFiles,
    context: {
      role,
      projectId: "1",
      mrIid: 3,
      forge: gitLabForge(gitlab as unknown as GitLabClient),
      getCurrentLabels: async () => labels,
      getLabelEvents: async () => [],
      applyStatusChange: async () => undefined,
    } as ToolContext,
  };
}

describe("retypeMr", () => {
  it("downgrades a draft spec to a task and keeps it in draft", async () => {
    const { context, updateMergeRequest } = ctx([KIT.spec, STATUS.draft]);
    const result = await retypeMr(context, { kind: "task" }, stepStub);
    expect(result).toMatchObject({
      retyped: true,
      reason: "downgraded",
      kind: "task",
    });
    const labels = String(updateMergeRequest.mock.calls[0]?.[1]?.labels);
    expect(labels).toContain(KIT.task);
    expect(labels).toContain(STATUS.draft);
    expect(labels).not.toContain(KIT.spec);
    // Still draft, so the planner plans it next rather than the developer.
    expect(updateMergeRequest.mock.calls[1]?.[1]).toMatchObject({
      draft: true,
      title: "Draft: A small fix",
    });
  });

  it("downgrades a draft spec to an epic and keeps it in draft", async () => {
    const { context, updateMergeRequest } = ctx([KIT.spec, STATUS.draft]);
    const result = await retypeMr(context, { kind: "epic" }, stepStub);
    expect(result).toMatchObject({
      retyped: true,
      reason: "downgraded",
      kind: "epic",
    });
    const labels = String(updateMergeRequest.mock.calls[0]?.[1]?.labels);
    expect(labels).toContain(KIT.epic);
    expect(labels).toContain(STATUS.draft);
    expect(labels).not.toContain(KIT.spec);
    expect(labels).not.toContain(KIT.task);
    // Still draft, so the planner plans the epic next.
    expect(updateMergeRequest.mock.calls[1]?.[1]).toMatchObject({
      draft: true,
      title: "Draft: A small fix",
    });
  });

  it("refuses to turn a task into an epic", async () => {
    const { context, updateMergeRequest } = ctx(
      [KIT.task, STATUS.draft],
      "Draft: A task",
      "planner",
    );
    await expect(retypeMr(context, { kind: "epic" }, stepStub))
      .rejects.toThrow(/only a spec can become an epic/);
    expect(updateMergeRequest).not.toHaveBeenCalled();
  });

  it("refuses to make an epic of a spec that already left draft", async () => {
    const { context } = ctx([KIT.spec, STATUS.ready]);
    await expect(retypeMr(context, { kind: "epic" }, stepStub))
      .rejects.toThrow(/only a draft spec can become an epic/);
  });

  it("escalates a draft epic back to a spec", async () => {
    const { context, updateMergeRequest } = ctx(
      [KIT.epic, STATUS.draft],
      "Draft: Too big",
      "planner",
    );
    const result = await retypeMr(context, { kind: "spec" }, stepStub);
    expect(result.reason).toBe("escalated");
    const labels = String(updateMergeRequest.mock.calls[0]?.[1]?.labels);
    expect(labels).toContain(KIT.spec);
    expect(labels).not.toContain(KIT.epic);
  });

  it("escalates a ready task back to a draft spec", async () => {
    const { context, updateMergeRequest } = ctx(
      [KIT.task, STATUS.ready],
      "Draft: Big thing",
      "planner",
    );
    const result = await retypeMr(context, { kind: "spec" }, stepStub);
    expect(result.reason).toBe("escalated");
    const labels = String(updateMergeRequest.mock.calls[0]?.[1]?.labels);
    expect(labels).toContain(KIT.spec);
    expect(labels).toContain(STATUS.draft);
    expect(labels).not.toContain(KIT.task);
  });

  it("refuses to downgrade an MR that already left draft", async () => {
    const { context } = ctx([KIT.spec, STATUS.ready]);
    await expect(retypeMr(context, { kind: "task" }, stepStub))
      .rejects.toThrow(/only a draft spec can become a task/);
  });

  it("is a no-op when the MR is already the target kind", async () => {
    const { context, updateMergeRequest } = ctx([KIT.task, STATUS.draft]);
    const result = await retypeMr(context, { kind: "task" }, stepStub);
    expect(result.retyped).toBe(false);
    expect(updateMergeRequest).not.toHaveBeenCalled();
  });
});

describe("retypeMr moves the merge request link off the spec brief", () => {
  let dir: string;

  afterEach(async () => {
    if (dir) await rm(dir, { recursive: true, force: true });
    delete process.env.CI_PROJECT_DIR;
  });

  it("drops mr_iid from the brief and puts it on an existing task plan", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-retype-"));
    process.env.CI_PROJECT_DIR = dir;
    const specRel = ".slopkit/specs/demo/SPEC.md";
    const planRel = ".slopkit/plans/tasks/demo/plan.md";
    await mkdir(join(dir, ".slopkit/specs/demo"), { recursive: true });
    await mkdir(join(dir, ".slopkit/plans/tasks/demo"), { recursive: true });
    await writeFile(
      join(dir, specRel),
      "---\nmr_iid: 3\n---\n# Demo\n",
      "utf8",
    );
    await writeFile(
      join(dir, planRel),
      "---\ntitle: Demo\nkind: task\n---\nBody.\n",
      "utf8",
    );
    const { context, commitFiles } = ctx([KIT.spec, STATUS.draft]);
    const result = await retypeMr(context, { kind: "task" }, stepStub);
    expect(result.retyped).toBe(true);
    expect(commitFiles).toHaveBeenCalledOnce();
    const commit = commitFiles.mock.calls[0]![0];
    expect(commit.branch).toBe("spec/demo");
    expect(commit.commitMessage).toContain("!3");
    const actions = new Map(
      commit.actions.map((action) => [action.filePath, action.content]),
    );
    expect(actions.get(specRel)).toBe("# Demo\n");
    expect(actions.get(planRel)).toContain("mr_iid: 3");

    const specLocal = await readFile(join(dir, specRel), "utf8");
    const planLocal = await readFile(join(dir, planRel), "utf8");
    expect(specLocal).not.toContain("mr_iid");
    expect(planLocal).toContain("mr_iid: 3");
  });

  it("puts the link on an existing epic plan when the spec becomes an epic", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-retype-epic-"));
    process.env.CI_PROJECT_DIR = dir;
    const specRel = ".slopkit/specs/demo/SPEC.md";
    const epicRel = ".slopkit/plans/epics/demo/plan.md";
    const taskRel = ".slopkit/plans/tasks/demo/plan.md";
    await mkdir(join(dir, ".slopkit/specs/demo"), { recursive: true });
    await mkdir(join(dir, ".slopkit/plans/epics/demo"), { recursive: true });
    await mkdir(join(dir, ".slopkit/plans/tasks/demo"), { recursive: true });
    await writeFile(join(dir, specRel), "---\nmr_iid: 3\n---\n# Demo\n", "utf8");
    await writeFile(
      join(dir, epicRel),
      "---\ntitle: Demo\nkind: epic\n---\nBody.\n",
      "utf8",
    );
    await writeFile(
      join(dir, taskRel),
      "---\ntitle: Demo\nkind: task\n---\nBody.\n",
      "utf8",
    );
    const { context, commitFiles } = ctx([KIT.spec, STATUS.draft]);
    await retypeMr(context, { kind: "epic" }, stepStub);
    expect(commitFiles).toHaveBeenCalledOnce();
    const actions = new Map(
      commitFiles.mock.calls[0]![0].actions.map((action) => [
        action.filePath,
        action.content,
      ]),
    );
    expect(actions.get(specRel)).toBe("# Demo\n");
    expect(actions.get(epicRel)).toContain("mr_iid: 3");
    // A task plan of the same slug is not the owner of an epic MR.
    expect(actions.has(taskRel)).toBe(false);
    expect(await readFile(join(dir, epicRel), "utf8")).toContain("mr_iid: 3");
  });

  it("still drops the brief link when no task plan exists yet", async () => {
    dir = await mkdtemp(join(tmpdir(), "kit-retype-brief-"));
    process.env.CI_PROJECT_DIR = dir;
    const specRel = ".slopkit/specs/demo/SPEC.md";
    await mkdir(join(dir, ".slopkit/specs/demo"), { recursive: true });
    await writeFile(
      join(dir, specRel),
      "---\ntitle: Demo\nkind: spec\nmr_iid: 3\n---\n# Demo\n",
      "utf8",
    );
    const { context, commitFiles } = ctx([KIT.spec, STATUS.draft]);
    await retypeMr(context, { kind: "task" }, stepStub);
    expect(commitFiles).toHaveBeenCalledOnce();
    const commit = commitFiles.mock.calls[0]![0];
    expect(commit.actions).toEqual([{
      action: "update",
      filePath: specRel,
      content: "---\ntitle: Demo\nkind: spec\n---\n# Demo\n",
    }]);
  });
});
