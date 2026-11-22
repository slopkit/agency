/**
 * The eval's question set, derived from the code and not from the map.
 *
 * Every ground truth here comes from reading the source and the package
 * manifest, which is the point: a question set generated from the map would let
 * the map grade its own homework. Each question is validated before it is used —
 * a symbol that cannot be found in the file that declares it, or a reference
 * that no other file carries, is dropped rather than asked.
 */
import { dirname } from "node:path";
import { regexSymbols } from "../indexer/extract.ts";

export type QuestionKind = "definition" | "reference" | "config" | "entry" | "module";

export type Question = {
  id: string;
  kind: QuestionKind;
  question: string;
  /** The one path an answer must name. Compared case-insensitively, trimmed. */
  answer: string;
  /** Other paths that also count as correct, for reference questions. */
  alsoAccept?: string[];
  /** Where the ground truth came from, so a human can check the set. */
  evidence: string;
};

export type QuestionInput = {
  /** Repo-relative path → file text, for the files the eval scans. */
  files: ReadonlyMap<string, string>;
  /** The project's package manifest, when it has one. */
  manifest?: { main?: string; bin?: string | Record<string, string>; scripts?: Record<string, string> };
  /** How many questions to produce. Kinds are filled in a fixed order. */
  count?: number;
};

const IDENTIFIER = /^[A-Za-z_$][\w$]{2,}$/;

function isTestPath(path: string): boolean {
  return /(^|\/)(tests?|__tests__)\//.test(path) || /\.test\.[a-z]+$/.test(path) ||
    /_test\.\w+$/.test(path);
}

function sourceFiles(files: ReadonlyMap<string, string>): string[] {
  return [...files.keys()]
    .filter((path) => !isTestPath(path))
    .sort();
}

/** Every candidate symbol, in a deterministic order. */
function candidates(files: ReadonlyMap<string, string>): Array<{
  name: string;
  path: string;
  line: number;
}> {
  const out: Array<{ name: string; path: string; line: number }> = [];
  for (const path of sourceFiles(files)) {
    for (const symbol of regexSymbols(path, files.get(path) ?? "")) {
      if (!IDENTIFIER.test(symbol.name)) continue;
      if (symbol.name.length < 4) continue;
      out.push({ name: symbol.name, path, line: symbol.line });
    }
  }
  return out.sort(
    (a, b) => a.path.localeCompare(b.path) || a.line - b.line || a.name.localeCompare(b.name),
  );
}

/** Deterministic spread: every k-th candidate, so one area cannot dominate. */
function spread<T>(items: readonly T[], count: number): T[] {
  if (items.length === 0 || count === 0) return [];
  if (items.length <= count) return [...items];
  const step = items.length / count;
  return Array.from({ length: count }, (_, i) => items[Math.floor(i * step)]!);
}

function referencesOf(
  files: ReadonlyMap<string, string>,
  name: string,
  definitionPath: string,
): string[] {
  const pattern = new RegExp(`\\b${name.replace(/[.*+?^${}()|[\]\\]/g, "\\$&")}\\b`);
  return [...files.keys()]
    .filter((path) => path !== definitionPath && !isTestPath(path))
    .filter((path) => pattern.test(files.get(path) ?? ""))
    .sort();
}

export function generateQuestions(input: QuestionInput): Question[] {
  const count = Math.max(1, input.count ?? 15);
  const all = candidates(input.files);

  const definitionCandidates = all.filter((candidate) => {
    const text = input.files.get(candidate.path) ?? "";
    const body = text.split("\n")[candidate.line - 1] ?? "";
    return body.includes(candidate.name);
  });
  const referenceCandidates = definitionCandidates
    .map((candidate) => ({
      candidate,
      references: referencesOf(input.files, candidate.name, candidate.path),
    }))
    .filter((entry) => entry.references.length >= 1);

  const perKind = {
    definition: Math.max(2, Math.round(count * 0.3)),
    reference: Math.max(2, Math.round(count * 0.27)),
    module: Math.max(2, Math.round(count * 0.27)),
    config: Math.max(1, Math.round(count * 0.08)),
    entry: 1,
  };

  const questions: Question[] = [];
  const used = new Set<string>();

  for (const candidate of spread(definitionCandidates, perKind.definition)) {
    const key = `definition:${candidate.path}:${candidate.line}`;
    if (used.has(key)) continue;
    used.add(key);
    questions.push({
      id: `q${questions.length + 1}`,
      kind: "definition",
      question: `In which file is \`${candidate.name}\` declared?`,
      answer: candidate.path,
      evidence: `${candidate.path}:${candidate.line} declares ${candidate.name}`,
    });
  }

  for (const { candidate, references } of spread(referenceCandidates, perKind.reference)) {
    const key = `reference:${candidate.path}:${candidate.line}`;
    if (used.has(key)) continue;
    used.add(key);
    questions.push({
      id: `q${questions.length + 1}`,
      kind: "reference",
      question:
        `Name one file other than \`${candidate.path}\` that references \`${candidate.name}\`.`,
      answer: references[0]!,
      alsoAccept: references.slice(1),
      evidence: `${references.length} files mention ${candidate.name}`,
    });
  }

  for (const candidate of spread(definitionCandidates, perKind.module)) {
    if (questions.filter((question) => question.kind === "module").length >= perKind.module) break;
    const dir = dirname(candidate.path) === "." ? "." : dirname(candidate.path);
    const key = `module:${dir}`;
    if (used.has(key)) continue;
    used.add(key);
    questions.push({
      id: `q${questions.length + 1}`,
      kind: "module",
      question: `Which directory contains the declaration of \`${candidate.name}\`?`,
      answer: dir,
      evidence: `${candidate.path}:${candidate.line}`,
    });
  }

  const manifest = input.manifest;
  if (manifest?.scripts && Object.keys(manifest.scripts).length > 0) {
    const name = Object.keys(manifest.scripts).sort()[0]!;
    questions.push({
      id: `q${questions.length + 1}`,
      kind: "config",
      question: `Which file declares the \`${name}\` script?`,
      answer: "package.json",
      evidence: "the package manifest's scripts",
    });
  }

  if (manifest?.main) {
    questions.push({
      id: `q${questions.length + 1}`,
      kind: "entry",
      question: "Which file is the package entry point?",
      answer: manifest.main.replace(/^\.\//, ""),
      evidence: "the package manifest's main field",
    });
  } else if (typeof manifest?.bin === "string") {
    questions.push({
      id: `q${questions.length + 1}`,
      kind: "entry",
      question: "Which file is the package's command-line entry point?",
      answer: manifest.bin.replace(/^\.\//, ""),
      evidence: "the package manifest's bin field",
    });
  }

  return questions.slice(0, count);
}

/** The answer file a run produces, and the shape the scorer reads. */
export type ArmAnswers = {
  arm: "map" | "grep";
  /** Question id → the path the arm named. */
  answers: Record<string, string>;
  /** Question id → tokens the arm spent reaching its answer. */
  tokens?: Record<string, number>;
};
