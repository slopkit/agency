/**
 * Turning a checkout into a map: which extractor, which files, which symbols.
 *
 * The order is a fact about the project, not a preference: the project's own dev
 * shell first (it pins the server the project tests against), then the agency's
 * fallback set, then a syntax scan. `_meta.md` records what ran, so a reader can
 * tell a precise map from a thin one.
 */
import { readFile } from "node:fs/promises";
import { basename, join } from "node:path";
import { runProcess, type ProcessResult } from "../util/process.ts";
import { extractImports, languageOf } from "./imports.ts";
import type { MapFile } from "./map.ts";
import { startLspClient } from "./lsp.ts";
import { normaliseSymbols, type SymbolEntry } from "./symbols.ts";

/** A language server command, as the agency's fallback set declares it. */
export type ServerSpec = { command: string; args: string[] };

/**
 * The agency's fallback set. A project that runs its own server through its dev
 * shell does not reach this list; one that has none does.
 */
export const AGENCY_SERVERS: Record<string, ServerSpec> = {
  ts: { command: "typescript-language-server", args: ["--stdio"] },
  rust: { command: "rust-analyzer", args: [] },
  go: { command: "gopls", args: [] },
  python: { command: "pyright-langserver", args: ["--stdio"] },
};

/** Extensions the map indexes. A file it cannot scan is not listed at all. */
export const SOURCE_EXTENSIONS = [
  "ts",
  "tsx",
  "js",
  "jsx",
  "mjs",
  "cjs",
  "mts",
  "cts",
  "rs",
  "py",
  "go",
];

/** Directories whose contents say nothing about the project's own structure. */
const EXCLUDED = [
  "node_modules",
  ".git",
  "dist",
  "build",
  "coverage",
  "vendor",
  "target",
  ".devenv",
  ".slopkit",
  ".cache",
  "result",
];

/** The one-line symbol scan used when no server answers. */
const REGEX_SYMBOLS: Record<string, RegExp[]> = {
  ts: [
    /^\s*(?:export\s+)?(?:default\s+)?(?:abstract\s+)?(?:async\s+)?(?:function|class|interface|type|enum|namespace)\s+([A-Za-z_$][\w$]*)/,
    /^\s*(?:export\s+)?(?:const|let|var)\s+([A-Za-z_$][\w$]*)\s*[:=]/,
  ],
  rust: [
    /^\s*(?:pub(?:\([^)]*\))?\s+)?(?:async\s+)?(?:fn|struct|enum|trait|mod|const|static|type|union)\s+([A-Za-z_]\w*)/,
    /^\s*impl(?:<[^>]*>)?\s+([A-Za-z_]\w*)/,
  ],
  python: [
    /^\s*(?:async\s+)?(?:def|class)\s+([A-Za-z_]\w*)/,
  ],
  go: [
    /^\s*func\s+(?:\([^)]*\)\s*)?([A-Za-z_]\w*)/,
    /^\s*type\s+([A-Za-z_]\w*)\s+(?:struct|interface)/,
  ],
};

const MAX_FILE_BYTES = 512 * 1024;

/** Symbols from the syntax scan. No signatures, no nesting: that is the point. */
export function regexSymbols(path: string, text: string): SymbolEntry[] {
  const language = languageOf(path);
  if (!language) return [];
  const patterns = REGEX_SYMBOLS[language] ?? [];
  const out: SymbolEntry[] = [];
  const lines = text.split("\n");
  lines.forEach((line, index) => {
    for (const pattern of patterns) {
      const match = pattern.exec(line);
      if (!match) continue;
      out.push({
        name: match[1]!,
        kind: language === "ts" ? "symbol" : language,
        line: index + 1,
        endLine: index + 1,
        signature: line.trim().slice(0, 120),
      });
      break;
    }
  });
  return out;
}

/** Whether a command is on PATH. The name comes from the fixed set above. */
export async function commandExists(
  command: string,
  run: (command: string, args: string[]) => Promise<ProcessResult> = (cmd, args) =>
    runProcess(cmd, args, process.cwd()),
): Promise<boolean> {
  try {
    const result = await run("sh", ["-c", `command -v ${command}`]);
    return result.code === 0 && result.stdout.trim().length > 0;
  } catch {
    return false;
  }
}

/** The languages present, most files first. */
export function languagesPresent(files: readonly string[]): string[] {
  const counts = new Map<string, number>();
  for (const file of files) {
    const language = languageOf(file);
    if (!language) continue;
    counts.set(language, (counts.get(language) ?? 0) + 1);
  }
  return [...counts.entries()]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([language]) => language);
}

export type ExtractResult = {
  files: MapFile[];
  extractor: "lsp" | "regex";
  server?: string;
  /** Files whose symbols came from the syntax scan inside an LSP run. */
  fallbackFiles?: number;
};

export type ExtractOptions = {
  dir: string;
  /** Repo-relative source paths, already filtered. */
  paths: readonly string[];
  run?: (command: string, args: string[]) => Promise<ProcessResult>;
  /** A project-provided server, when its dev shell was entered. */
  projectServer?: ServerSpec;
  /** Skip the LSP path entirely (tests, or a project that forbids servers). */
  forceRegex?: boolean;
  initTimeoutMs?: number;
};

/**
 * Build the map's per-file input.
 *
 * A server that fails to start or fails mid-run is not fatal: the remaining
 * files are scanned, `extractor` stays `lsp` only when every file answered one,
 * and the count of scanned files is recorded rather than hidden.
 */
export async function extractFiles(opts: ExtractOptions): Promise<ExtractResult> {
  const texts = new Map<string, string>();
  for (const path of opts.paths) {
    try {
      const buffer = await readFile(join(opts.dir, path));
      if (buffer.byteLength > MAX_FILE_BYTES) continue;
      texts.set(path, buffer.toString("utf8"));
    } catch {
      // A file that vanished between listing and reading is not part of this run.
    }
  }
  const present = [...texts.keys()].sort();

  const importsFor = (path: string): string[] =>
    extractImports(path, texts.get(path) ?? "", new Set(present));

  const server = opts.forceRegex
    ? null
    : await chooseServer(opts, present);

  if (!server) {
    return {
      extractor: "regex",
      files: present.map((path) => ({
        path,
        symbols: regexSymbols(path, texts.get(path) ?? ""),
        imports: importsFor(path),
      })),
    };
  }

  const client = startLspClient({
    command: server.spec.command,
    args: server.spec.args,
    rootPath: opts.dir,
    ...(opts.initTimeoutMs !== undefined ? { initTimeoutMs: opts.initTimeoutMs } : {}),
  });
  let fallbackFiles = 0;
  const out: MapFile[] = [];
  try {
    for (const path of present) {
      let symbols: SymbolEntry[];
      try {
        const raw = await client.documentSymbol(`file://${join(opts.dir, path)}`);
        const lines = (texts.get(path) ?? "").split("\n");
        symbols = normaliseSymbols(raw, lines);
        if (symbols.length === 0) {
          // A server that answers nothing for a source file is not more precise
          // than the scan, and reporting it as a precise page would be wrong.
          symbols = regexSymbols(path, texts.get(path) ?? "");
          fallbackFiles += 1;
        }
      } catch {
        symbols = regexSymbols(path, texts.get(path) ?? "");
        fallbackFiles += 1;
      }
      out.push({ path, symbols, imports: importsFor(path) });
    }
  } finally {
    await client.stop();
  }
  const info = client.serverInfo();
  return {
    extractor: "lsp",
    files: out,
    ...(info.name || info.version
      ? { server: `${info.name ?? server.spec.command} ${info.version ?? ""}`.trim() }
      : { server: `${server.spec.command} (${server.source})` }),
    ...(fallbackFiles > 0 ? { fallbackFiles } : {}),
  };
}

async function chooseServer(
  opts: ExtractOptions,
  paths: readonly string[],
): Promise<{ spec: ServerSpec; source: "project" | "agency" } | null> {
  const run = opts.run ?? ((command: string, args: string[]) =>
    runProcess(command, args, opts.dir));
  if (opts.projectServer) {
    return { spec: opts.projectServer, source: "project" };
  }
  for (const language of languagesPresent(paths)) {
    const spec = AGENCY_SERVERS[language];
    if (!spec) continue;
    if (await commandExists(spec.command, run)) return { spec, source: "agency" };
  }
  return null;
}

/** The repo-relative source paths, from `rg --files` with the boring dirs out. */
export async function listSourceFiles(
  dir: string,
  run: (command: string, args: string[]) => Promise<ProcessResult> = (cmd, args) =>
    runProcess(cmd, args, dir),
): Promise<string[]> {
  const args = ["--files", ...EXCLUDED.flatMap((name) => ["--glob", `!${name}/**`])];
  const result = await run("rg", args);
  if (result.code !== 0) {
    throw new Error(`rg --files failed in ${dir}: ${result.stderr.trim()}`);
  }
  const excluded = new Set(EXCLUDED);
  return result.stdout
    .split("\n")
    .map((line) => line.trim())
    .filter((line) => languageOf(line) !== null && !basename(line).startsWith("."))
    // The globs above already exclude these; a runner that ignores them (a fake
    // in a test, an old rg) must not leak a vendored tree into the map.
    .filter((line) => !line.split("/").some((segment) => excluded.has(segment)))
    .sort();
}
