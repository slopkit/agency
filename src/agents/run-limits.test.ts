import { describe, expect, it } from "vitest";
import { Developer } from "./developer.ts";
import { Documenter } from "./documenter.ts";
import { Guardian } from "./guardian.ts";
import { Indexer } from "./indexer.ts";
import { Janitor } from "./janitor.ts";
import { Planner } from "./planner.ts";
import { Reviewer } from "./reviewer.ts";
import { Scaffolder } from "./scaffolder.ts";
import { Steward } from "./steward.ts";
import { Tester } from "./tester.ts";
import {
  type CostLimitHit,
  createRunCostLimit,
  RUN_COST_LIMIT_USD,
  RUN_TIMEOUT_MS,
  turnCostUsd,
} from "./run-limits.ts";

function turn(submissionId: string, total: number, extra: Record<string, unknown> = {}) {
  return {
    type: "turn",
    submissionId,
    instanceId: `inst-${submissionId}`,
    response: { usage: { cost: { total } } },
    ...extra,
  };
}

describe("run limits", () => {
  it("gives every role agent three hours, three attempts and a one-dollar run", () => {
    expect(RUN_TIMEOUT_MS).toBe(10_800_000);
    expect(RUN_COST_LIMIT_USD).toBe(1);
    const roles = [Scaffolder, Planner, Developer, Reviewer, Tester, Documenter, Guardian, Janitor, Steward, Indexer];
    for (const agent of roles) {
      expect((agent as { durability?: unknown }).durability).toEqual({ timeoutMs: 10_800_000, maxAttempts: 3 });
    }
  });

  it("ignores another agent's calls", () => {
    const hits: CostLimitHit[] = [];
    const observer = createRunCostLimit({ limitUsd: 1, agentName: "developer", onLimit: (hit) => hits.push(hit) });
    observer(turn("a", 2, { agentName: "reviewer" }));
    expect(hits).toEqual([]);
    observer(turn("a", 2, { agentName: "developer" }));
    expect(hits.map((hit) => hit.submissionId)).toEqual(["a"]);
  });

  it("prices only turn events with a positive finite cost", () => {
    expect(turnCostUsd(turn("s", 0.25))).toBe(0.25);
    expect(turnCostUsd({ ...turn("s", 0.25), type: "turn_start" })).toBe(0);
    expect(turnCostUsd(turn("s", Number.NaN))).toBe(0);
    expect(turnCostUsd(turn("s", -1))).toBe(0);
    expect(turnCostUsd({ type: "turn" })).toBe(0);
  });

  it("stops a submission once, on the call that reaches the limit", () => {
    const hits: CostLimitHit[] = [];
    const observer = createRunCostLimit({ limitUsd: 1, onLimit: (hit) => hits.push(hit) });
    observer(turn("a", 0.4));
    observer(turn("a", 0.4));
    observer(turn("b", 0.9));
    expect(hits).toEqual([]);
    observer(turn("a", 0.3, { purpose: "compaction" }));
    observer(turn("a", 0.3));
    expect(hits).toHaveLength(1);
    expect(hits[0]).toMatchObject({ instanceId: "inst-a", submissionId: "a", limitUsd: 1 });
    expect(hits[0]!.spentUsd).toBeCloseTo(1.1);
  });

  it("counts a delegated task's calls toward its submission", () => {
    const hits: CostLimitHit[] = [];
    const observer = createRunCostLimit({ limitUsd: 1, onLimit: (hit) => hits.push(hit) });
    observer(turn("a", 0.6));
    observer(turn("a", 0.6, { taskId: "t1", parentSession: "p" }));
    expect(hits.map((hit) => hit.submissionId)).toEqual(["a"]);
  });

  it("forgets the oldest submissions past maxTracked", () => {
    const hits: CostLimitHit[] = [];
    const observer = createRunCostLimit({ limitUsd: 1, maxTracked: 2, onLimit: (hit) => hits.push(hit) });
    observer(turn("a", 0.9));
    observer(turn("b", 0.1));
    observer(turn("c", 0.1));
    observer(turn("a", 0.2));
    expect(hits).toEqual([]);
    observer(turn("c", 0.95));
    expect(hits.map((hit) => hit.submissionId)).toEqual(["c"]);
  });
});
