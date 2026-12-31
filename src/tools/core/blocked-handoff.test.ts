import { describe, expect, it, vi } from "vitest";
import type { Change, ChangeDiff, ChangeNote, Forge } from "../../forge/types.ts";
import {
  waitingCommentMarkdown,
  type WaitDescription,
} from "../../gitlab/blocked-by.ts";
import { KIT, STATUS } from "../../gitlab/labels.ts";
import { noStep } from "../step.ts";
import type { ToolContext } from "../types.ts";
import { attachSessionFooter } from "./gitlab-actions.ts";
import { setStatus, setStatusAny } from "./set-status.ts";

const PLAN_PATH = ".slopkit/plans/tasks/demo/plan.md";
const SOURCE_BRANCH = "plan/demo";

const REAL_HEADER = `---
title: A blocked task stays at draft and names its unmerged blockers
status: "status::draft"
kind: task
parent: steward-a-task-waits-for-its-blockers
spec: steward-a-task-waits-for-its-blockers
source_mr_iid: 446
split_from_mr_iid: 446
mr_iid: 468
blocked_by: 445
---
# A blocked task stays at draft and names its unmerged blockers

**Outcome:** a task waits.
`;

function plan(headerLine: string): string {
  return `---\ntitle: Demo\nkind: task\n${headerLine}\n---\n\nBody\n`;
}

type BlockerAnswer = Change["state"] | Error;

type FakeOptions = {
  labels?: string[];
  sourceBranch?: string;
  diffs?: ChangeDiff[];
  diffsError?: Error;
  planText?: string | Error;
  blockers?: Record<number, BlockerAnswer>;
  notes?: Array<{ id: number; body: string }>;
  noteWriteError?: Error | null;
};

function fakeForge(options: FakeOptions = {}) {
  const labels = options.labels ?? [KIT.task, STATUS.draft];
  const sourceBranch = options.sourceBranch ?? SOURCE_BRANCH;
  const diffs = options.diffs ?? [{
    oldPath: PLAN_PATH,
    newPath: PLAN_PATH,
    diff: "",
    newFile: true,
    deletedFile: false,
    renamedFile: false,
  }];
  const notes = [...(options.notes ?? [])];
  let noteWriteError: Error | null = options.noteWriteError ?? null;

  const getChange = vi.fn(async (number: number): Promise<Change> => {
    if (number === 468) {
      return {
        number,
        id: 9000 + number,
        title: "Demo",
        description: null,
        state: "open",
        labels,
        draft: true,
        url: "https://gitlab.example/slopkit/agency/-/merge_requests/468",
        sourceBranch,
        targetBranch: "main",
      };
    }
    const answer = options.blockers?.[number];
    if (answer instanceof Error) throw answer;
    return {
      number,
      id: 9000 + number,
      title: `Blocker !${number}`,
      description: null,
      state: answer ?? "open",
      labels: [],
      draft: false,
      url: `https://gitlab.example/slopkit/agency/-/merge_requests/${number}`,
      sourceBranch: `plan/blocker-${number}`,
      targetBranch: "main",
    };
  });
  const listChangeDiffs = vi.fn(async (): Promise<ChangeDiff[]> => {
    if (options.diffsError) throw options.diffsError;
    return diffs;
  });
  const getFile = vi.fn(async (_path: string, _ref: string) => {
    if (options.planText instanceof Error) throw options.planText;
    return options.planText ?? plan("blocked_by: 442");
  });
  const listChangeNotes = vi.fn(async (): Promise<ChangeNote[]> =>
    notes.map((note) => ({
      ...note,
      system: false,
      createdAt: "2026-12-30T09:00:00Z",
    }))
  );
  const addChangeNote = vi.fn(async (_number: number, body: string) => {
    if (noteWriteError) throw noteWriteError;
    const id = 7000 + notes.length;
    notes.push({ id, body });
    return { id };
  });
  const forge = {
    kind: "gitlab",
    getChange,
    listChangeDiffs,
    getFile,
    listChangeNotes,
    addChangeNote,
  } as unknown as Forge;
  return {
    forge,
    getChange,
    listChangeDiffs,
    getFile,
    listChangeNotes,
    addChangeNote,
    setNoteWriteError: (error: Error | null) => {
      noteWriteError = error;
    },
  };
}

function contextFor(
  role: ToolContext["role"],
  forge: Forge,
  labels: string[],
) {
  const applyStatusChange = vi.fn(async () => undefined);
  const ctx: ToolContext = {
    role,
    projectId: "9",
    mrIid: 468,
    forge,
    getCurrentLabels: async () => labels,
    getLabelEvents: async () => [],
    applyStatusChange,
  };
  return { ctx, applyStatusChange };
}

function agentNote(
  body: string,
  role: ToolContext["role"] = "planner",
): { id: number; body: string } {
  return {
    id: 1,
    body: attachSessionFooter(body, { role, projectId: "9", mrIid: 468 }),
  };
}

describe("blocked handoff", () => {
  it("holds an open-blocker task at draft, posts one comment and moves nothing", async () => {
    const fake = fakeForge({ blockers: { 442: "open" } });
    const { ctx, applyStatusChange } = contextFor(
      "planner",
      fake.forge,
      [KIT.task, STATUS.draft],
    );
    const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(out.to).toBe(STATUS.draft);
    expect(out.from).toBe(STATUS.draft);
    expect(out.sideEffects).toEqual([]);
    expect(out.held).toMatchObject({
      reason: "blocked",
      blockers: [{ mrIid: 442, state: "open" }],
      commentPosted: true,
    });
    expect(out.held?.message).toContain("Stayed at status::draft");
    expect(out.held?.message).toContain("!442 (open)");
    expect(out.held?.message).toContain("A waiting comment was posted.");
    expect(applyStatusChange).not.toHaveBeenCalled();
    expect(fake.getFile).toHaveBeenCalledWith(PLAN_PATH, SOURCE_BRANCH);
    expect(fake.addChangeNote).toHaveBeenCalledTimes(1);
    const body = fake.addChangeNote.mock.calls[0][1];
    expect(body).toContain("!442 — open");
    expect(body).toContain("The task will be handed off once its blockers merge.");
    expect(body).not.toContain("human::question");
  });

  it("names a closed-without-merge blocker and an unreadable blocker", async () => {
    const fake = fakeForge({
      planText: plan("blocked_by: 443,444"),
      blockers: { 443: "closed", 444: new Error("404 not found") },
    });
    const { ctx, applyStatusChange } = contextFor(
      "planner",
      fake.forge,
      [KIT.task, STATUS.draft],
    );
    const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(out.held?.blockers).toEqual([
      { mrIid: 443, state: "closed" },
      { mrIid: 444, state: "unreadable" },
    ]);
    expect(out.held?.message).toContain("!443 (closed without merging)");
    expect(out.held?.message).toContain("!444 (unreadable)");
    expect(fake.addChangeNote.mock.calls[0][1]).toContain(
      "!444 — unreadable",
    );
    expect(applyStatusChange).not.toHaveBeenCalled();
  });

  it("refuses every agent role on the draft-to-ready edge alike", async () => {
    for (const role of ["planner", "scaffolder", "janitor"] as const) {
      const fake = fakeForge({ blockers: { 442: "open" } });
      const { ctx, applyStatusChange } = contextFor(
        role,
        fake.forge,
        [KIT.task, STATUS.draft],
      );
      const out = await setStatus(role, ctx, { to: STATUS.ready }, noStep);
      expect(out.held?.reason, role).toBe("blocked");
      expect(applyStatusChange).not.toHaveBeenCalled();
      expect(fake.addChangeNote).toHaveBeenCalledTimes(1);
    }
  });

  it("moves to ready when every blocker merged, and asks no person", async () => {
    const fake = fakeForge({
      planText: plan("blocked_by: 442,443"),
      blockers: { 442: "merged", 443: "merged" },
    });
    const { ctx, applyStatusChange } = contextFor(
      "planner",
      fake.forge,
      [KIT.task, STATUS.draft],
    );
    const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(out.held).toBeUndefined();
    expect(out.to).toBe(STATUS.ready);
    expect(applyStatusChange).toHaveBeenCalledWith({
      from: STATUS.draft,
      to: STATUS.ready,
      sideEffects: ["ensure_draft"],
    });
    expect(fake.addChangeNote).not.toHaveBeenCalled();
  });

  it("moves when the blocker list is absent or empty", async () => {
    for (
      const text of [
        "---\ntitle: Demo\nkind: task\n---\nBody\n",
        plan("blocked_by:"),
      ]
    ) {
      const fake = fakeForge({ planText: text });
      const { ctx, applyStatusChange } = contextFor(
        "planner",
        fake.forge,
        [KIT.task, STATUS.draft],
      );
      const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
      expect(out.held, text).toBeUndefined();
      expect(applyStatusChange, text).toHaveBeenCalledTimes(1);
      expect(
        fake.getChange.mock.calls.some((call) => call[0] === 442),
        text,
      ).toBe(false);
    }
  });

  it("moves when a single listed blocker merged", async () => {
    const fake = fakeForge({
      planText: plan("blocked_by: 442"),
      blockers: { 442: "merged" },
    });
    const { ctx, applyStatusChange } = contextFor(
      "planner",
      fake.forge,
      [KIT.task, STATUS.draft],
    );
    const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(out.held).toBeUndefined();
    expect(fake.getChange).toHaveBeenCalledWith(442);
    expect(applyStatusChange).toHaveBeenCalledTimes(1);
  });

  it("holds a present unparseable list, including a YAML block list, at draft", async () => {
    for (
      const header of [
        "blocked_by:\n  - 442",
        "blocked_by: 442,",
        "blocked_by: 442,,443",
        "blocked_by: 0",
        "blocked_by: not-a-number",
        "blocked_by: 442\nblocked_by: 443",
      ]
    ) {
      const fake = fakeForge({
        planText: `---\ntitle: Demo\nkind: task\n${header}\n---\nBody\n`,
      });
      const { ctx, applyStatusChange } = contextFor(
        "planner",
        fake.forge,
        [KIT.task, STATUS.draft],
      );
      const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
      expect(out.held?.reason, header).toBe("unreadable-list");
      expect(out.held?.commentPosted, header).toBe(true);
      expect(out.held?.message, header).toContain("Stayed at status::draft");
      expect(applyStatusChange, header).not.toHaveBeenCalled();
      expect(fake.addChangeNote.mock.calls[0][1]).toContain("is unreadable");
    }
  });

  it("holds a kit::task whose task plan cannot be fetched as an unreadable plan", async () => {
    const cases = [
      fakeForge({ planText: new Error("get file failed: 500") }),
      fakeForge({ diffsError: new Error("list diffs failed: 500") }),
    ];
    for (const fake of cases) {
      const { ctx, applyStatusChange } = contextFor(
        "planner",
        fake.forge,
        [KIT.task, STATUS.draft],
      );
      const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
      expect(out.held?.reason).toBe("unreadable-plan");
      expect(out.held?.blockers).toEqual([]);
      expect(out.held?.commentPosted).toBe(true);
      expect(out.held?.message).toContain("Stayed at status::draft");
      expect(out.held?.message).toContain("could not be read");
      expect(applyStatusChange).not.toHaveBeenCalled();
      expect(fake.addChangeNote.mock.calls[0][1]).toContain(
        "could not be read from the merge request's branch",
      );
    }
  });

  it("moves a kit::spec or kit::refactor MR without reading a task plan", async () => {
    for (const [kind, role] of [[KIT.spec, "scaffolder"], [KIT.refactor, "janitor"]] as const) {
      const fake = fakeForge({ labels: [kind, STATUS.draft] });
      fake.listChangeDiffs.mockRejectedValue(new Error("must not be called"));
      const { ctx, applyStatusChange } = contextFor(
        role,
        fake.forge,
        [kind, STATUS.draft],
      );
      const out = await setStatus(role, ctx, { to: STATUS.ready }, noStep);
      expect(out.held, kind).toBeUndefined();
      expect(out.to, kind).toBe(STATUS.ready);
      expect(fake.listChangeDiffs).not.toHaveBeenCalled();
      expect(applyStatusChange).toHaveBeenCalledTimes(1);
    }
  });

  it("moves a kit::task MR that changed no task plan file", async () => {
    const fake = fakeForge({
      diffs: [{
        oldPath: "src/thing.ts",
        newPath: "src/thing.ts",
        diff: "",
        newFile: false,
        deletedFile: false,
        renamedFile: false,
      }],
    });
    const { ctx, applyStatusChange } = contextFor(
      "planner",
      fake.forge,
      [KIT.task, STATUS.draft],
    );
    const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(out.held).toBeUndefined();
    expect(out.to).toBe(STATUS.ready);
    expect(fake.getFile).not.toHaveBeenCalled();
    expect(applyStatusChange).toHaveBeenCalledTimes(1);
  });

  it("reads the plan from the merge request's branch through its changed files", async () => {
    const fake = fakeForge({ blockers: { 442: "open" } });
    const { ctx } = contextFor("planner", fake.forge, [KIT.task, STATUS.draft]);
    // A local file is not consulted: the decision comes from getFile at the
    // branch, located in the changed files.
    await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(fake.listChangeDiffs).toHaveBeenCalledWith(468);
    expect(fake.getFile).toHaveBeenCalledWith(PLAN_PATH, SOURCE_BRANCH);
  });

  it("drives the decision from a real task plan header fixture", async () => {
    const open = fakeForge({
      planText: REAL_HEADER,
      blockers: { 445: "open" },
    });
    const first = contextFor("planner", open.forge, [KIT.task, STATUS.draft]);
    const held = await setStatus(
      "planner",
      first.ctx,
      { to: STATUS.ready },
      noStep,
    );
    expect(held.held?.blockers).toEqual([{ mrIid: 445, state: "open" }]);
    expect(first.applyStatusChange).not.toHaveBeenCalled();

    const merged = fakeForge({
      planText: REAL_HEADER,
      blockers: { 445: "merged" },
    });
    const second = contextFor("planner", merged.forge, [KIT.task, STATUS.draft]);
    const moved = await setStatus(
      "planner",
      second.ctx,
      { to: STATUS.ready },
      noStep,
    );
    expect(moved.held).toBeUndefined();
    expect(second.applyStatusChange).toHaveBeenCalledTimes(1);
  });
});

describe("blocked handoff waiting-comment dedupe", () => {
  const wait: WaitDescription = {
    reason: "blocked",
    blockers: [{ mrIid: 442, state: "open" }],
  };

  it("posts no second comment when the newest waiting comment names the same blockers and states", async () => {
    const fake = fakeForge({
      blockers: { 442: "open" },
      notes: [agentNote(waitingCommentMarkdown(wait))],
    });
    const { ctx, applyStatusChange } = contextFor(
      "planner",
      fake.forge,
      [KIT.task, STATUS.draft],
    );
    const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(out.held?.commentPosted).toBe(false);
    expect(out.held?.message).toContain("no new comment was posted");
    expect(fake.addChangeNote).not.toHaveBeenCalled();
    expect(applyStatusChange).not.toHaveBeenCalled();
  });

  it("posts one updated comment when a blocker changed state", async () => {
    const fake = fakeForge({
      blockers: { 442: "closed" },
      notes: [agentNote(waitingCommentMarkdown(wait))],
    });
    const { ctx, applyStatusChange } = contextFor(
      "planner",
      fake.forge,
      [KIT.task, STATUS.draft],
    );
    const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(out.held?.commentPosted).toBe(true);
    expect(out.held?.blockers).toEqual([{ mrIid: 442, state: "closed" }]);
    expect(fake.addChangeNote).toHaveBeenCalledTimes(1);
    expect(fake.addChangeNote.mock.calls[0][1]).toContain(
      "!442 — closed without merging",
    );
    expect(fake.addChangeNote.mock.calls[0][1]).toContain(
      "wait=blocked:442=closed",
    );
    expect(applyStatusChange).not.toHaveBeenCalled();
  });

  it("does not let an earlier planner announcement suppress the first waiting comment", async () => {
    const fake = fakeForge({
      blockers: { 442: "open" },
      notes: [
        agentNote("Starting to deepen the plan.", "planner"),
        agentNote("**planner** · plan summary", "planner"),
      ],
    });
    const { ctx } = contextFor("planner", fake.forge, [KIT.task, STATUS.draft]);
    const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(out.held?.commentPosted).toBe(true);
    expect(fake.addChangeNote).toHaveBeenCalledTimes(1);
  });

  it("counts a waiting comment from another agent role as the same wait", async () => {
    const fake = fakeForge({
      blockers: { 442: "open" },
      notes: [agentNote(waitingCommentMarkdown(wait), "scaffolder")],
    });
    const { ctx } = contextFor("planner", fake.forge, [KIT.task, STATUS.draft]);
    const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(out.held?.commentPosted).toBe(false);
    expect(fake.addChangeNote).not.toHaveBeenCalled();
  });

  it("ignores a waiting-shaped note without an agent role marker", async () => {
    const fake = fakeForge({
      blockers: { 442: "open" },
      notes: [{ id: 1, body: waitingCommentMarkdown(wait) }],
    });
    const { ctx } = contextFor("planner", fake.forge, [KIT.task, STATUS.draft]);
    const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(out.held?.commentPosted).toBe(true);
    expect(fake.addChangeNote).toHaveBeenCalledTimes(1);
  });

  it("keeps the same dedupe for an unreadable list", async () => {
    const unreadable: WaitDescription = {
      reason: "unreadable-list",
      detail: "blocked_by must be one comma-separated line; a block list or continued value is not accepted",
    };
    const fake = fakeForge({
      planText: "---\ntitle: Demo\nblocked_by:\n  - 442\n---\nBody\n",
      notes: [agentNote(waitingCommentMarkdown(unreadable))],
    });
    const { ctx } = contextFor("planner", fake.forge, [KIT.task, STATUS.draft]);
    const out = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(out.held?.reason).toBe("unreadable-list");
    expect(out.held?.commentPosted).toBe(false);
    expect(fake.addChangeNote).not.toHaveBeenCalled();
  });
});

describe("blocked handoff durable replay", () => {
  it("does not repeat the comment write when the steps replay", async () => {
    const fake = fakeForge({ blockers: { 442: "open" } });
    const { ctx, applyStatusChange } = contextFor(
      "planner",
      fake.forge,
      [KIT.task, STATUS.draft],
    );
    const cache = new Map<string, unknown>();
    const step = {
      do: async <T,>(name: string, fn: () => Promise<T>): Promise<T> => {
        if (cache.has(name)) return cache.get(name) as T;
        const value = await fn();
        cache.set(name, value);
        return value;
      },
    };
    const first = await setStatus("planner", ctx, { to: STATUS.ready }, step);
    const second = await setStatus("planner", ctx, { to: STATUS.ready }, step);
    expect(first.held?.commentPosted).toBe(true);
    expect(second.held?.commentPosted).toBe(true);
    expect(fake.addChangeNote).toHaveBeenCalledTimes(1);
    expect(applyStatusChange).not.toHaveBeenCalled();
  });
});

describe("blocked handoff failures", () => {
  it("keeps the task at draft when the waiting comment cannot be written, and a retry posts it once", async () => {
    const fake = fakeForge({
      blockers: { 442: "open" },
      noteWriteError: new Error("comment write failed: 500"),
    });
    const { ctx, applyStatusChange } = contextFor(
      "planner",
      fake.forge,
      [KIT.task, STATUS.draft],
    );
    const first = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(first.held?.commentPosted).toBe(false);
    expect(first.held?.noteError).toContain("comment write failed");
    expect(first.held?.message).toContain("could not be written");
    expect(first.held?.message).toContain("later retry will post it once");
    expect(applyStatusChange).not.toHaveBeenCalled();

    fake.setNoteWriteError(null);
    const second = await setStatus("planner", ctx, { to: STATUS.ready }, noStep);
    expect(second.held?.commentPosted).toBe(true);
    expect(fake.addChangeNote).toHaveBeenCalledTimes(2);
    expect(applyStatusChange).not.toHaveBeenCalled();
  });

  it("leaves the operator console approval ungated with an open blocker", async () => {
    const fake = fakeForge({ blockers: { 442: "open" } });
    fake.listChangeDiffs.mockRejectedValue(new Error("must not be called"));
    const { ctx, applyStatusChange } = contextFor(
      "operator",
      fake.forge,
      [KIT.task, STATUS.draft],
    );
    const out = await setStatusAny(ctx, { to: STATUS.ready }, noStep);
    expect(out.held).toBeUndefined();
    expect(out.to).toBe(STATUS.ready);
    expect(fake.listChangeDiffs).not.toHaveBeenCalled();
    expect(fake.addChangeNote).not.toHaveBeenCalled();
    expect(applyStatusChange).toHaveBeenCalledWith({
      from: STATUS.draft,
      to: STATUS.ready,
      sideEffects: ["ensure_draft"],
    });
  });
});
