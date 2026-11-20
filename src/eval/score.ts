/**
 * Scoring one arm against the other.
 *
 * The map is allowed to be no less accurate than grep, and it has to be
 * materially cheaper. Accuracy alone cannot express the claim — a retrieval
 * benchmark with a strong agent found identical end accuracy with and without an
 * index — so cost is the gate and accuracy is the floor.
 */
import type { ArmAnswers, Question } from "./questions.ts";

export type ArmScore = {
  arm: ArmAnswers["arm"];
  answered: number;
  correct: number;
  total: number;
  accuracy: number;
  /** Median tokens per question, over the questions the arm reported. */
  medianTokens: number | null;
  misses: Array<{ id: string; expected: string; got: string }>;
};

function normalise(path: string): string {
  return path
    .trim()
    .replace(/^`+|`+$/g, "")
    .replace(/^\.\//, "")
    .replace(/^\/+/, "")
    .replace(/\\/g, "/")
    .replace(/\/+$/, "")
    .toLowerCase();
}

export function scoreArm(
  arm: ArmAnswers,
  questions: readonly Question[],
): ArmScore {
  let correct = 0;
  const misses: ArmScore["misses"] = [];
  const tokenValues: number[] = [];
  for (const question of questions) {
    const raw = arm.answers[question.id] ?? "";
    const got = normalise(raw);
    const accepted = [question.answer, ...(question.alsoAccept ?? [])].map(normalise);
    if (got && accepted.includes(got)) {
      correct += 1;
    } else {
      misses.push({ id: question.id, expected: question.answer, got: raw || "(no answer)" });
    }
    const tokens = arm.tokens?.[question.id];
    if (typeof tokens === "number" && Number.isFinite(tokens)) tokenValues.push(tokens);
  }
  tokenValues.sort((a, b) => a - b);
  const medianTokens = tokenValues.length === 0
    ? null
    : tokenValues.length % 2 === 1
    ? tokenValues[(tokenValues.length - 1) / 2]!
    : Math.round(
      (tokenValues[tokenValues.length / 2 - 1]! + tokenValues[tokenValues.length / 2]!) / 2,
    );
  return {
    arm: arm.arm,
    answered: Object.keys(arm.answers).length,
    correct,
    total: questions.length,
    accuracy: questions.length === 0 ? 0 : correct / questions.length,
    medianTokens,
    misses,
  };
}

export type Verdict = {
  pass: boolean;
  reasons: string[];
  accuracyOk: boolean;
  costOk: boolean | null;
  tokenRatio: number | null;
};

/** Default: the map may cost at most 60% of the grep arm's median tokens. */
export const DEFAULT_TOKEN_RATIO_MAX = 0.6;

/**
 * Compare the arms.
 *
 * A missing token count is not a pass: without it the run proves accuracy only,
 * and the cost claim is the one the map exists to make. It is reported as
 * `null`, so a table shows "not measured" instead of a green tick.
 */
export function compareArms(
  mapArm: ArmScore,
  grepArm: ArmScore,
  opts: { tokenRatioMax?: number } = {},
): Verdict {
  const max = opts.tokenRatioMax ?? DEFAULT_TOKEN_RATIO_MAX;
  const reasons: string[] = [];
  const accuracyOk = mapArm.accuracy >= grepArm.accuracy;
  if (!accuracyOk) {
    reasons.push(
      `accuracy ${(mapArm.accuracy * 100).toFixed(1)}% is below grep's ` +
      `${(grepArm.accuracy * 100).toFixed(1)}%`,
    );
  }
  let tokenRatio: number | null = null;
  let costOk: boolean | null = null;
  if (mapArm.medianTokens === null || grepArm.medianTokens === null) {
    reasons.push("token counts were not reported, so the cost claim is unproven");
  } else if (grepArm.medianTokens === 0) {
    reasons.push("grep arm reported zero median tokens, which cannot be compared");
  } else {
    tokenRatio = mapArm.medianTokens / grepArm.medianTokens;
    costOk = tokenRatio <= max;
    if (!costOk) {
      reasons.push(
        `median tokens ${mapArm.medianTokens} is ${(tokenRatio * 100).toFixed(0)}% of ` +
        `grep's ${grepArm.medianTokens}, above the ${(max * 100).toFixed(0)}% ceiling`,
      );
    }
  }
  const pass = accuracyOk && costOk === true;
  if (pass) {
    reasons.push(
      `accuracy holds and median tokens are ${(tokenRatio! * 100).toFixed(0)}% of grep's`,
    );
  }
  return { pass, reasons, accuracyOk, costOk, tokenRatio };
}

/** The table a human reads after a run. */
export function formatReport(
  questions: readonly Question[],
  mapArm: ArmScore,
  grepArm: ArmScore,
  verdict: Verdict,
): string {
  const pct = (value: number): string => `${(value * 100).toFixed(1)}%`;
  const lines = [
    `# Indexer eval — ${questions.length} questions`,
    "",
    "| Arm | Correct | Accuracy | Median tokens |",
    "| --- | --- | --- | --- |",
    `| map | ${mapArm.correct}/${mapArm.total} | ${pct(mapArm.accuracy)} | ${
      mapArm.medianTokens ?? "not measured"
    } |`,
    `| grep | ${grepArm.correct}/${grepArm.total} | ${pct(grepArm.accuracy)} | ${
      grepArm.medianTokens ?? "not measured"
    } |`,
    "",
    verdict.pass ? "PASS" : "FAIL",
    ...verdict.reasons.map((reason) => `- ${reason}`),
  ];
  if (mapArm.misses.length > 0) {
    lines.push("", "## Map arm misses", "");
    for (const miss of mapArm.misses) {
      lines.push(`- ${miss.id}: expected \`${miss.expected}\`, got \`${miss.got}\``);
    }
  }
  return `${lines.join("\n")}\n`;
}
