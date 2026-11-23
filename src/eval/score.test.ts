import { describe, expect, it } from "vitest";
import { compareArms, formatReport, scoreArm } from "./score.ts";
import type { Question } from "./questions.ts";

const questions: Question[] = [
  { id: "q1", kind: "definition", question: "a", answer: "src/a.ts", evidence: "x" },
  { id: "q2", kind: "definition", question: "b", answer: "src/b.ts", evidence: "x" },
  {
    id: "q3",
    kind: "reference",
    question: "c",
    answer: "src/c.ts",
    alsoAccept: ["src/d.ts"],
    evidence: "x",
  },
];

describe("scoreArm", () => {
  it("matches paths after normalising quotes, dots, slashes, and case", () => {
    const score = scoreArm(
      {
        arm: "map",
        answers: { q1: "`src/A.ts`", q2: "./src/b.ts", q3: "/src/d.ts/" },
        tokens: { q1: 100, q2: 200, q3: 300 },
      },
      questions,
    );
    expect(score.correct).toBe(3);
    expect(score.accuracy).toBe(1);
    expect(score.medianTokens).toBe(200);
    expect(score.misses).toEqual([]);
  });

  it("records a miss with what was expected and what came back", () => {
    const score = scoreArm({ arm: "map", answers: { q1: "wrong.ts" } }, questions);
    expect(score.correct).toBe(0);
    expect(score.misses).toHaveLength(3);
    expect(score.misses[0]).toEqual({
      id: "q1",
      expected: "src/a.ts",
      got: "wrong.ts",
    });
  });

  it("reports no median when the arm reported no token counts", () => {
    expect(scoreArm({ arm: "grep", answers: {} }, questions).medianTokens).toBeNull();
  });
});

describe("compareArms", () => {
  const base = {
    arm: "map" as const,
    answered: 3,
    correct: 3,
    total: 3,
    accuracy: 1,
    medianTokens: 60,
    misses: [],
  };

  it("passes when accuracy holds and tokens fall to the ceiling", () => {
    const verdict = compareArms(base, { ...base, arm: "grep", medianTokens: 100 });
    expect(verdict.pass).toBe(true);
    expect(verdict.tokenRatio).toBeCloseTo(0.6);
  });

  it("fails when the map is less accurate even if it is cheaper", () => {
    const verdict = compareArms(
      { ...base, correct: 2, accuracy: 2 / 3 },
      { ...base, arm: "grep", medianTokens: 1000 },
    );
    expect(verdict.pass).toBe(false);
    expect(verdict.reasons.join(" ")).toContain("below grep's");
  });

  it("fails when the map costs more than the ceiling", () => {
    const verdict = compareArms(base, { ...base, arm: "grep", medianTokens: 90 });
    expect(verdict.pass).toBe(false);
    expect(verdict.costOk).toBe(false);
  });

  it("does not pass on accuracy alone when tokens were not measured", () => {
    const verdict = compareArms(base, { ...base, arm: "grep", medianTokens: null });
    expect(verdict.pass).toBe(false);
    expect(verdict.costOk).toBeNull();
    expect(verdict.reasons.join(" ")).toContain("unproven");
  });
});

describe("formatReport", () => {
  it("prints both arms and the verdict", () => {
    const mapScore = scoreArm({ arm: "map", answers: { q1: "src/a.ts" }, tokens: { q1: 5 } }, questions);
    const grepScore = scoreArm({ arm: "grep", answers: {}, tokens: { q1: 50 } }, questions);
    const report = formatReport(questions, mapScore, grepScore, compareArms(mapScore, grepScore));
    expect(report).toContain("| map |");
    expect(report).toContain("| grep |");
    expect(report).toMatch(/PASS|FAIL/);
    expect(report).toContain("## Map arm misses");
  });
});
