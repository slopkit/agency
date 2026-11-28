#!/usr/bin/env node
/**
 * Does the code map actually help an agent find things?
 *
 * Two modes, both manual for now:
 *
 *   npm run eval:indexer -- prepare
 *     Builds the map, derives the question set from the source, and writes
 *     `.kit-indexer-eval/` with the questions, the map, and one prompt per arm.
 *
 *   npm run eval:indexer -- score
 *     Reads the two answer files, scores them with exact path matching, prints
 *     the table, and exits 1 when the map is less accurate or not cheaper.
 *
 * The two arms run in separate checkouts: the map arm has `code-map/` beside it,
 * the grep arm does not. Running both in one checkout would let the grep arm
 * find the map with `glob`, which is the contamination the split exists to stop.
 */
import { readFile, mkdir, writeFile } from "node:fs/promises";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { errorMessage } from "../src/errors.ts";
import { extractFiles, listSourceFiles } from "../src/indexer/extract.ts";
import { buildMapPages } from "../src/indexer/map.ts";
import {
  generateQuestions,
  type ArmAnswers,
  type Question,
} from "../src/eval/questions.ts";
import { compareArms, formatReport, scoreArm } from "../src/eval/score.ts";

const ROOT = process.env.CI_PROJECT_DIR || process.cwd();
const OUT = join(ROOT, ".kit-indexer-eval");
const QUESTION_COUNT = Number(process.env.KIT_EVAL_QUESTIONS || "15");

type Manifest = {
  main?: string;
  bin?: string | Record<string, string>;
  scripts?: Record<string, string>;
};

async function readManifest(): Promise<Manifest | undefined> {
  const path = join(ROOT, "package.json");
  if (!existsSync(path)) return undefined;
  try {
    return JSON.parse(await readFile(path, "utf8")) as Manifest;
  } catch {
    return undefined;
  }
}

async function prepare(): Promise<number> {
  const paths = await listSourceFiles(ROOT);
  const files = new Map<string, string>();
  for (const path of paths) {
    try {
      const buffer = await readFile(join(ROOT, path));
      if (buffer.byteLength > 512 * 1024) continue;
      files.set(path, buffer.toString("utf8"));
    } catch {
      // A file that vanished mid-walk is not part of this set.
    }
  }
  const manifest = await readManifest();
  const questions = generateQuestions({
    files,
    ...(manifest ? { manifest } : {}),
    count: QUESTION_COUNT,
  });
  if (questions.length === 0) {
    console.log("eval:indexer: no questions could be derived from this tree");
    return 1;
  }

  const extracted = await extractFiles({ dir: ROOT, paths });
  const input = {
    files: extracted.files,
    extractor: extracted.extractor,
    ...(extracted.server ? { server: extracted.server } : {}),
    commit: "eval",
    generated: new Date().toISOString().slice(0, 10),
  };
  const { pages, modules } = buildMapPages(input);

  await mkdir(OUT, { recursive: true });
  const mapDir = join(OUT, "map");
  await mkdir(join(mapDir, "code-map"), { recursive: true });
  for (const page of pages) {
    await writeFile(join(mapDir, page.path), page.content, "utf8");
  }
  await writeFile(
    join(OUT, "questions.json"),
    `${JSON.stringify(questions, null, 2)}\n`,
    "utf8",
  );

  const listing = questions
    .map((question) => `- ${question.id} (${question.kind}): ${question.question}`)
    .join("\n");
  const format = [
    "Answer with one JSON object, no prose:",
    '{"answers": {"q1": "<repo-relative path>", "q2": "<repo-relative path>"}, ' +
    '"tokens": {"q1": <number the turn spent>, "q2": <number>}}',
  ].join("\n");

  await writeFile(
    join(OUT, "arm-map.md"),
    [
      "# Eval arm A — with the code map",
      "",
      "You are in a checkout of this repository. A code map is at `.kit-indexer-eval/map/code-map/index.md`",
      "with one page per module beside it. You may read it. You may also use `grep`, `glob`, and read files.",
      "",
      "## Questions",
      "",
      listing,
      "",
      format,
    ].join("\n"),
    "utf8",
  );
  await writeFile(
    join(OUT, "arm-grep.md"),
    [
      "# Eval arm B — grep only",
      "",
      "You are in a checkout of this repository. Use `grep`, `glob`, and read files.",
      "There is no pre-built index: do not look for one.",
      "",
      "## Questions",
      "",
      listing,
      "",
      format,
    ].join("\n"),
    "utf8",
  );

  console.log(
    `eval:indexer: prepared ${questions.length} questions and ${modules.length} module pages in ${OUT}`,
  );
  console.log("Run each arm in its own checkout, then: npm run eval:indexer -- score");
  return 0;
}

async function readAnswers(path: string, arm: ArmAnswers["arm"]): Promise<ArmAnswers> {
  const parsed = JSON.parse(await readFile(path, "utf8")) as Partial<ArmAnswers>;
  if (!parsed.answers || typeof parsed.answers !== "object") {
    throw new Error(`${path} has no "answers" object`);
  }
  return {
    arm,
    answers: parsed.answers as Record<string, string>,
    ...(parsed.tokens ? { tokens: parsed.tokens } : {}),
  };
}

async function score(): Promise<number> {
  const questionsPath = join(OUT, "questions.json");
  const mapPath = join(OUT, "arm-map.json");
  const grepPath = join(OUT, "arm-grep.json");
  for (const path of [questionsPath, mapPath, grepPath]) {
    if (!existsSync(path)) {
      console.error(`eval:indexer: missing ${path} (run prepare, then both arms)`);
      return 1;
    }
  }
  const questions = JSON.parse(await readFile(questionsPath, "utf8")) as Question[];
  const mapArm = scoreArm(await readAnswers(mapPath, "map"), questions);
  const grepArm = scoreArm(await readAnswers(grepPath, "grep"), questions);
  const verdict = compareArms(mapArm, grepArm);
  const report = formatReport(questions, mapArm, grepArm, verdict);
  await writeFile(join(OUT, "report.md"), report, "utf8");
  console.log(report);
  return verdict.pass ? 0 : 1;
}

async function main(): Promise<number> {
  const mode = process.argv[2] ?? "prepare";
  if (mode === "prepare") return prepare();
  if (mode === "score") return score();
  console.error(`eval:indexer: unknown mode "${mode}" (use prepare or score)`);
  return 2;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(`eval:indexer failed: ${errorMessage(error)}`);
      process.exit(1);
    });
}
