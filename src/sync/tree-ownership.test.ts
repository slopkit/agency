import { resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { duplicateClaims } from "./ownership.ts";
import { collectPushItems } from "./push.ts";

describe("the mirror tree has one owner per merge request", () => {
  const root = resolve(".");

  it("no merge request iid is claimed by more than one mirror file", async () => {
    const { items } = await collectPushItems(root);
    expect(duplicateClaims(items)).toEqual([]);
  });

  it("the cleaned spec briefs no longer claim their retyped task merge requests", async () => {
    const { items } = await collectPushItems(root);
    const byRelative = new Map(
      items.map((item) => [
        item.path.slice(root.length + 1).replaceAll("\\", "/"),
        item.frontmatter.mr_iid,
      ]),
    );
    const pairs: Array<[string, string, number]> = [
      [
        ".slopkit/specs/steward-the-relay-that-acts-unasked/SPEC.md",
        ".slopkit/plans/tasks/steward-the-relay-that-acts-unasked/plan.md",
        168,
      ],
      [
        ".slopkit/specs/steward-a-red-pipeline-in-the-starting-state/SPEC.md",
        ".slopkit/plans/tasks/steward-a-red-pipeline-in-the-starting-state/plan.md",
        245,
      ],
      [
        ".slopkit/specs/steward-a-publish-that-holds-the-merge-queue/SPEC.md",
        ".slopkit/plans/tasks/steward-a-publish-that-holds-the-merge-queue/plan.md",
        248,
      ],
      [
        ".slopkit/specs/steward-a-preview-that-never-serves/SPEC.md",
        ".slopkit/plans/tasks/steward-a-preview-that-never-serves/plan.md",
        265,
      ],
      [
        ".slopkit/specs/steward-a-merge-count-that-counts-writes/SPEC.md",
        ".slopkit/plans/tasks/merge-and-close-counts-count-events/plan.md",
        288,
      ],
      [
        ".slopkit/specs/steward-a-dry-run-budget-sized-for-a-warm-store/SPEC.md",
        ".slopkit/plans/tasks/steward-a-dry-run-budget-sized-for-a-warm-store/plan.md",
        309,
      ],
    ];
    for (const [spec, plan, iid] of pairs) {
      expect(byRelative.get(spec), spec).toBeUndefined();
      expect(byRelative.get(plan), plan).toBe(iid);
    }
  });
});
