import { describe, expect, it } from "vitest";
import {
  matchPlan,
  planBranches,
  type CandidateMr,
  type PlanFile,
} from "./link-plan.ts";
import { otherClaimants } from "./ownership.ts";

function plan(overrides: Partial<PlanFile> = {}): PlanFile {
  return {
    path: ".slopkit/plans/tasks/demo/plan.md",
    slug: "demo",
    kind: "task",
    title: "Do the thing",
    ...overrides,
  };
}

function mr(overrides: Partial<CandidateMr> = {}): CandidateMr {
  return {
    iid: 12,
    title: "Do the thing",
    source_branch: "plan/demo",
    ...overrides,
  };
}

describe("planBranches", () => {
  it("puts the branch mr_open_draft would pick first", () => {
    expect(planBranches("epic", "e")[0]).toBe("plan/epic/e");
    expect(planBranches("task", "t")[0]).toBe("plan/t");
    expect(planBranches("spec", "s")[0]).toBe("spec/s");
    expect(planBranches("milestone", "m")).toContain("plan/m");
  });

  it("keeps the branches the real history used", () => {
    // !45 was an epic on plan/<slug>, !91 a spec on plan/<slug>, !36 a spec on
    // the bare slug: the branch was whoever opened the MR's choice.
    expect(planBranches("epic", "e")).toEqual(["plan/epic/e", "epic/e", "plan/e"]);
    expect(planBranches("spec", "s")).toEqual(["spec/s", "plan/s", "s"]);
  });
});

describe("matchPlan", () => {
  it("links an exact branch and confirms the title", () => {
    expect(matchPlan(plan(), [mr()])).toEqual({
      kind: "linked",
      mrIid: 12,
      branch: "plan/demo",
      confirmedByTitle: true,
    });
  });

  it("links by branch when the title was edited, and says so", () => {
    expect(matchPlan(plan(), [mr({ title: "Draft: something else" })])).toEqual({
      kind: "linked",
      mrIid: 12,
      branch: "plan/demo",
      confirmedByTitle: false,
    });
  });

  it("ignores a kind prefix that repeats the plan's own kind", () => {
    expect(matchPlan(plan(), [mr({ title: "epic: Do the thing" })])).toMatchObject({
      kind: "linked",
      mrIid: 12,
      confirmedByTitle: false,
    });
    expect(
      matchPlan(plan({ kind: "epic" }), [
        mr({ title: "epic: Do the thing", source_branch: "plan/epic/demo" }),
      ]),
    ).toMatchObject({ kind: "linked", confirmedByTitle: true });
  });

  it("ignores a Draft: prefix when comparing titles", () => {
    expect(
      matchPlan(plan(), [mr({ title: "Draft: Do the thing" })].map((m) => ({
        ...m,
        title: m.title,
      }))),
    ).toMatchObject({ kind: "linked", confirmedByTitle: true });
  });

  it("reports an unmatched plan instead of borrowing a neighbour", () => {
    expect(matchPlan(plan(), [mr({ source_branch: "plan/other" })])).toEqual({
      kind: "unmatched",
      branches: ["plan/demo", "task/demo"],
    });
  });

  it("refuses to pick one of two MRs on a candidate branch", () => {
    expect(
      matchPlan(plan(), [mr({ iid: 1 }), mr({ iid: 2 })]),
    ).toEqual({
      kind: "ambiguous",
      branches: ["plan/demo", "task/demo"],
      iids: [1, 2],
    });
  });

  it("links an epic or spec that landed on plan/<slug>", () => {
    expect(
      matchPlan(plan({ kind: "epic", title: "Merge the gate" }), [
        mr({ title: "epic: Merge the gate", source_branch: "plan/demo" }),
      ]),
    ).toMatchObject({ kind: "linked", mrIid: 12, branch: "plan/demo" });
    expect(
      matchPlan(plan({ kind: "spec", title: "Relay console" }), [
        mr({ title: "Relay console", source_branch: "plan/demo" }),
      ]),
    ).toMatchObject({ kind: "linked", mrIid: 12, branch: "plan/demo" });
    expect(
      matchPlan(plan({ kind: "spec", title: "Operator agent" }), [
        mr({ title: "Operator agent", source_branch: "demo" }),
      ]),
    ).toMatchObject({ kind: "linked", mrIid: 12, branch: "demo" });
  });

  it("settles two candidate branches by the plan's title", () => {
    expect(
      matchPlan(plan(), [
        mr({ iid: 7, title: "Something else", source_branch: "plan/demo" }),
        mr({ iid: 8, title: "Do the thing", source_branch: "task/demo" }),
      ]),
    ).toEqual({
      kind: "linked",
      mrIid: 8,
      branch: "task/demo",
      confirmedByTitle: true,
    });
  });

  it("accepts the alternate branch an agent chose", () => {
    expect(
      matchPlan(plan(), [mr({ source_branch: "task/demo" })]),
    ).toMatchObject({ kind: "linked", mrIid: 12 });
  });
});

describe("cross-file ownership before the backfill links a plan", () => {
  it("reports a target already claimed by another mirror file", () => {
    const items = [
      {
        path: ".slopkit/specs/demo/SPEC.md",
        frontmatter: { title: "Demo", mr_iid: 12 },
      },
      {
        path: ".slopkit/plans/tasks/demo/plan.md",
        frontmatter: { title: "Demo" },
      },
    ];
    expect(
      otherClaimants(
        items,
        { kind: "mr", iid: 12 },
        ".slopkit/plans/tasks/demo/plan.md",
      ),
    ).toEqual([".slopkit/specs/demo/SPEC.md"]);
  });

  it("reports no owner when the target appears once", () => {
    const items = [
      {
        path: ".slopkit/plans/tasks/demo/plan.md",
        frontmatter: { title: "Demo" },
      },
    ];
    expect(
      otherClaimants(
        items,
        { kind: "mr", iid: 12 },
        ".slopkit/plans/tasks/demo/plan.md",
      ),
    ).toEqual([]);
  });
});
