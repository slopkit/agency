import { describe, expect, it } from "vitest";
import {
  buildSpecRuns,
  findSpecRun,
  planIdentity,
  toPlanEntry,
  type PlanEntry,
  type TreeMr,
} from "./tree.ts";
import type { ConsoleSessionRef } from "./inbox.ts";

const spec: PlanEntry = {
  path: ".slopkit/specs/operator-agent/SPEC.md",
  slug: "operator-agent",
  kind: "spec",
  title: "Operator: a chat agent",
  mrIid: 36,
};

const epic: PlanEntry = {
  path: ".slopkit/plans/epics/operator-session-control/plan.md",
  slug: "operator-session-control",
  kind: "epic",
  title: "Operator session control",
  specSlug: "operator-agent",
  mrIid: 40,
};

const taskA: PlanEntry = {
  path: ".slopkit/plans/tasks/operator-tool-surface-parity/plan.md",
  slug: "operator-tool-surface-parity",
  kind: "task",
  title: "Full session-control tool surface",
  parentSlug: "operator-session-control",
  specSlug: "operator-agent",
  mrIid: 55,
};

const taskB: PlanEntry = {
  path: ".slopkit/plans/tasks/operator-control-workflow-docs/plan.md",
  slug: "operator-control-workflow-docs",
  kind: "task",
  title: "Document the control workflow",
  parentSlug: "operator-session-control",
  specSlug: "operator-agent",
  mrIid: 56,
};

const taskNoMr: PlanEntry = {
  path: ".slopkit/plans/tasks/orphan-task/plan.md",
  slug: "orphan-task",
  kind: "task",
  title: "Orphan task",
  specSlug: "operator-agent",
};

function mr(iid: number, status: string, state = "opened"): TreeMr {
  return {
    iid,
    title: `MR ${iid}`,
    state,
    status,
    webUrl: `https://gitlab.example/mr/${iid}`,
  };
}

describe("planIdentity", () => {
  it("reads the four real layouts", () => {
    expect(planIdentity(".slopkit/specs/demo/SPEC.md")).toEqual({
      kind: "spec",
      slug: "demo",
    });
    expect(planIdentity(".slopkit/plans/epics/e/plan.md")).toEqual({
      kind: "epic",
      slug: "e",
    });
    expect(planIdentity(".slopkit/plans/tasks/t/plan.md")).toEqual({
      kind: "task",
      slug: "t",
    });
    expect(planIdentity(".slopkit/plans/milestones/m/plan.md")).toEqual({
      kind: "milestone",
      slug: "m",
    });
  });

  it("ignores anything else, including a spec note", () => {
    expect(planIdentity(".slopkit/specs/demo/notes.md")).toBeNull();
    expect(planIdentity(".slopkit/plans/tasks/t/notes.md")).toBeNull();
    expect(planIdentity("README.md")).toBeNull();
  });
});

describe("toPlanEntry", () => {
  it("trusts the file's kind over the path and keeps the edges", () => {
    const entry = toPlanEntry(".slopkit/plans/tasks/x/plan.md", {
      kind: "epic",
      title: "T",
      parent: "parent",
      spec: "spec",
      mr_iid: 9,
    });
    expect(entry).toEqual({
      path: ".slopkit/plans/tasks/x/plan.md",
      slug: "x",
      kind: "epic",
      title: "T",
      parentSlug: "parent",
      specSlug: "spec",
      mrIid: 9,
    });
  });

  it("falls back to the path kind and drops non-string edges", () => {
    const entry = toPlanEntry(".slopkit/plans/tasks/x/plan.md", {});
    expect(entry?.kind).toBe("task");
    expect(entry?.parentSlug).toBeUndefined();
    expect(entry?.mrIid).toBeUndefined();
  });
});

describe("buildSpecRuns", () => {
  it("assembles spec, epic, tasks, and counts", () => {
    const [run] = buildSpecRuns({
      projectId: 8,
      plans: [spec, epic, taskA, taskB],
      mrs: [mr(36, "", "merged"), mr(40, "status::draft"), mr(55, "status::blocked"), mr(56, "status::ready")],
      sessions: [],
    });
    expect(run.slug).toBe("operator-agent");
    expect(run.epics).toHaveLength(1);
    expect(run.epics[0].tasks.map((t) => t.slug)).toEqual([
      "operator-tool-surface-parity",
      "operator-control-workflow-docs",
    ]);
    expect(run.epics[0]).toMatchObject({ merged: 0, total: 2 });
    expect(run.counts).toEqual({ merged: 0, active: 1, blocked: 1, total: 2 });
  });

  it("renders a plan with no mr_iid as an unlinked row, not a fake status", () => {
    const [run] = buildSpecRuns({
      projectId: 8,
      plans: [spec, epic, taskNoMr],
      mrs: [],
      sessions: [],
    });
    expect(run.orphans).toHaveLength(1);
    expect(run.orphans[0]).toMatchObject({
      slug: "orphan-task",
      statusText: "not linked",
      mrIid: null,
      url: null,
    });
  });

  it("puts a task whose epic is missing in orphans, not in a phantom epic", () => {
    const stray: PlanEntry = {
      ...taskA,
      slug: "stray",
      parentSlug: "no-such-epic",
    };
    const [run] = buildSpecRuns({
      projectId: 8,
      plans: [spec, epic, stray],
      mrs: [],
      sessions: [],
    });
    expect(run.epics[0].tasks).toEqual([]);
    expect(run.orphans.map((t) => t.slug)).toEqual(["stray"]);
  });

  it("invents a run for a task whose spec file is absent", () => {
    const runs = buildSpecRuns({
      projectId: 8,
      plans: [{ ...taskA, specSlug: "ghost-spec" }],
      mrs: [mr(55, "status::ready")],
      sessions: [],
    });
    expect(runs.map((r) => r.slug)).toEqual(["ghost-spec"]);
    expect(runs[0].orphans).toHaveLength(1);
  });

  it("attaches a live session to the task row", () => {
    const session: ConsoleSessionRef = {
      name: "agency-8-55-developer",
      role: "developer",
      status: "running",
    };
    const [run] = buildSpecRuns({
      projectId: 8,
      plans: [spec, epic, taskA],
      mrs: [mr(55, "status::in-progress")],
      sessions: [session],
    });
    expect(run.epics[0].tasks[0].session).toEqual(session);
  });

  it("counts merged tasks and ignores drafts from the active count", () => {
    const [run] = buildSpecRuns({
      projectId: 8,
      plans: [spec, epic, taskA, taskB],
      mrs: [mr(55, "status::approved", "merged"), mr(56, "status::draft")],
      sessions: [],
    });
    expect(run.counts).toEqual({ merged: 1, active: 0, blocked: 0, total: 2 });
  });

  it("orders runs by size, then title", () => {
    const runs = buildSpecRuns({
      projectId: 8,
      plans: [
        { ...spec, slug: "small", title: "Small", mrIid: 1 },
        {
          ...spec,
          slug: "big",
          title: "Big",
          path: ".slopkit/specs/big/SPEC.md",
          mrIid: 2,
        },
        { ...epic, slug: "big-epic", specSlug: "big", mrIid: 3 },
        { ...taskA, slug: "big-task", parentSlug: "big-epic", specSlug: "big", mrIid: 4 },
      ],
      mrs: [],
      sessions: [],
    });
    expect(runs.map((r) => r.slug)).toEqual(["big", "small"]);
  });
});

describe("findSpecRun", () => {
  it("returns null for an unknown slug", () => {
    expect(findSpecRun([], "nope")).toBeNull();
  });
});
