import { describe, expect, it } from "vitest";
import type { Change } from "../forge/types.ts";
import {
  guardianLaneHolder,
  planPathForBranch,
  type GuardianLaneForge,
} from "./guardian-lane.ts";

function change(number: number, labels: string[], sourceBranch = ""): Change {
  return {
    number,
    id: number,
    title: `!${number}`,
    description: null,
    state: "open",
    labels,
    draft: false,
    url: "",
    sourceBranch,
    targetBranch: "main",
  };
}

const plan = (splitFrom: number) =>
  `---\ntitle: x\nkind: task\nsplit_from_mr_iid: ${splitFrom}\n---\nbody\n`;

/** A forge whose open lists, MRs and files come from the test. */
function fakeForge(opts: {
  open?: Change[];
  mrs?: Change[];
  files?: Record<string, string>;
}): GuardianLaneForge & { reads: string[] } {
  const open = opts.open ?? [];
  const all = [...open, ...(opts.mrs ?? [])];
  const reads: string[] = [];
  return {
    reads,
    listOpenChangesByLabels: async (labels) =>
      open.filter((c) => labels.every((l) => c.labels.includes(l))),
    getChange: async (n) => {
      reads.push(`mr:${n}`);
      const found = all.find((c) => c.number === n);
      if (!found) throw new Error(`no MR !${n}`);
      return found;
    },
    getFile: async (path, ref) => opts.files?.[`${ref}:${path}`] ?? null,
  };
}

describe("planPathForBranch", () => {
  it("maps the branches mr_open_draft names to their plan files", () => {
    expect(planPathForBranch("plan/epic/x")).toBe(".slopkit/plans/epics/x/plan.md");
    expect(planPathForBranch("plan/x")).toBe(".slopkit/plans/tasks/x/plan.md");
    expect(planPathForBranch("feature/x")).toBeNull();
  });
});

describe("guardianLaneHolder", () => {
  it("is free when nothing is open", async () => {
    expect(await guardianLaneHolder(fakeForge({}), "main")).toBeNull();
  });

  it("is held by an open kit::protector MR", async () => {
    const forge = fakeForge({
      open: [change(7, ["kit::spec", "kit::protector", "status::draft"])],
    });
    expect(await guardianLaneHolder(forge, "main")).toEqual({
      iid: 7,
      reason: "open kit::protector MR",
    });
  });

  it("is held by an open task split from a guardian spec", async () => {
    const forge = fakeForge({
      open: [change(12, ["kit::task", "status::ready"], "plan/fix-five")],
      mrs: [change(10, ["kit::spec", "kit::protector"], "spec/guardian-five")],
      files: { "main:.slopkit/plans/tasks/fix-five/plan.md": plan(10) },
    });
    expect(await guardianLaneHolder(forge, "main")).toEqual({
      iid: 12,
      reason: "open child of kit::protector spec !10",
    });
  });

  it("follows a task through its merged epic to the guardian spec", async () => {
    const forge = fakeForge({
      open: [change(30, ["kit::task"], "plan/step-one")],
      mrs: [
        change(20, ["kit::epic"], "plan/epic/drain"),
        change(10, ["kit::spec", "kit::protector"], "spec/guardian-drain"),
      ],
      files: {
        "main:.slopkit/plans/tasks/step-one/plan.md": plan(20),
        "main:.slopkit/plans/epics/drain/plan.md": plan(10),
      },
    });
    expect(await guardianLaneHolder(forge, "main")).toEqual({
      iid: 30,
      reason: "open child of kit::protector spec !10",
    });
  });

  it("reads the plan from the MR's own branch when main has none", async () => {
    const forge = fakeForge({
      open: [change(12, ["kit::task"], "plan/fix-five")],
      mrs: [change(10, ["kit::spec", "kit::protector"])],
      files: { "plan/fix-five:.slopkit/plans/tasks/fix-five/plan.md": plan(10) },
    });
    expect((await guardianLaneHolder(forge, "main"))?.iid).toBe(12);
  });

  it("leaves children of other roles' specs out of the lane", async () => {
    const forge = fakeForge({
      open: [
        change(12, ["kit::task"], "plan/steward-thing"),
        change(13, ["kit::epic"], "plan/epic/hand-made"),
      ],
      mrs: [change(10, ["kit::spec"], "spec/steward-thing")],
      files: { "main:.slopkit/plans/tasks/steward-thing/plan.md": plan(10) },
    });
    expect(await guardianLaneHolder(forge, "main")).toBeNull();
  });

  it("reads each parent MR once across siblings", async () => {
    const forge = fakeForge({
      open: [
        change(12, ["kit::task"], "plan/a"),
        change(13, ["kit::task"], "plan/b"),
      ],
      mrs: [change(10, ["kit::spec"])],
      files: {
        "main:.slopkit/plans/tasks/a/plan.md": plan(10),
        "main:.slopkit/plans/tasks/b/plan.md": plan(10),
      },
    });
    expect(await guardianLaneHolder(forge, "main")).toBeNull();
    expect(forge.reads).toEqual(["mr:10"]);
  });
});
