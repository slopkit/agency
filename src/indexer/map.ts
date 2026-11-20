/**
 * The code map: a global index page and one page per module.
 *
 * The map exists to route a reader, not to archive the repository. A global
 * page is capped so it stays readable in one pass; a module page carries the
 * detail a reader asks for once the global page has pointed at it. There is no
 * full-repository page: `grep` already answers "find this text", and a page of
 * every symbol is the cost the map exists to avoid.
 *
 * Everything here is a pure function of its input, sorted, so the same tree
 * renders the same bytes and a diff between runs shows what changed.
 */
import { dirname } from "node:path";
import type { SymbolEntry } from "./symbols.ts";
import { formatSymbol } from "./symbols.ts";

export type MapFile = {
  /** Repo-relative path. */
  path: string;
  symbols: SymbolEntry[];
  /** Repo-relative paths this file imports. */
  imports: string[];
};

export type MapModule = {
  /** Directory path, e.g. `src/indexer`. Empty string is the repository root. */
  dir: string;
  /** Slug used in the module page's file name. */
  slug: string;
  files: number;
  symbols: number;
  /** Distinct files outside the module that import into it. */
  importedBy: number;
};

export type MapInput = {
  files: readonly MapFile[];
  /** Which extractor produced the symbols; recorded so a thin page is visible. */
  extractor: "lsp" | "regex";
  server?: string;
  commit: string;
  generated: string;
  globalLineCap?: number;
  moduleMinFiles?: number;
  moduleMax?: number;
};

export type MapPage = { path: string; content: string };

export type MapOutput = {
  pages: MapPage[];
  modules: MapModule[];
};

const DEFAULT_GLOBAL_LINES = 600;
const DEFAULT_MIN_FILES = 5;
const DEFAULT_MAX_MODULES = 15;

/** `src/indexer` → `src-indexer`; the root is `root`. */
export function moduleSlug(dir: string): string {
  if (!dir) return "root";
  return dir
    .replace(/^\/+|\/+$/g, "")
    .replace(/[^A-Za-z0-9._-]+/g, "-")
    .replace(/-{2,}/g, "-")
    .toLowerCase();
}

/**
 * Pick the modules.
 *
 * A module is a directory with at least `moduleMinFiles` source files. The
 * biggest by symbol count win, capped at `moduleMax`; a file in a directory that
 * is not selected belongs to its nearest selected ancestor, and a file with no
 * selected ancestor belongs to the root group.
 */
export function selectModules(
  files: readonly MapFile[],
  opts: { minFiles?: number; max?: number } = {},
): MapModule[] {
  const minFiles = opts.minFiles ?? DEFAULT_MIN_FILES;
  const max = opts.max ?? DEFAULT_MAX_MODULES;
  const direct = new Map<string, { files: number; symbols: number }>();
  for (const file of files) {
    const dir = dirname(file.path) === "." ? "" : dirname(file.path);
    const entry = direct.get(dir) ?? { files: 0, symbols: 0 };
    entry.files += 1;
    entry.symbols += file.symbols.length;
    direct.set(dir, entry);
  }
  const candidates = [...direct.entries()]
    .filter(([, value]) => value.files >= minFiles)
    .sort((a, b) => b[1].symbols - a[1].symbols || a[0].localeCompare(b[0]))
    .slice(0, max)
    .map(([dir]) => dir);

  const moduleOf = (path: string): string => {
    let dir = dirname(path) === "." ? "" : dirname(path);
    for (;;) {
      if (candidates.includes(dir)) return dir;
      if (!dir) return "";
      dir = dirname(dir) === "." ? "" : dirname(dir);
    }
  };

  const byModule = new Map<string, MapFile[]>();
  for (const file of files) {
    const dir = moduleOf(file.path);
    const bucket = byModule.get(dir) ?? [];
    bucket.push(file);
    byModule.set(dir, bucket);
  }

  const modules: MapModule[] = [];
  for (const [dir, own] of byModule) {
    const ownPaths = new Set(own.map((file) => file.path));
    const importers = new Set<string>();
    for (const file of files) {
      if (ownPaths.has(file.path)) continue;
      if (file.imports.some((target) => ownPaths.has(target))) {
        importers.add(file.path);
      }
    }
    modules.push({
      dir,
      slug: moduleSlug(dir),
      files: own.length,
      symbols: own.reduce((sum, file) => sum + file.symbols.length, 0),
      importedBy: importers.size,
    });
  }
  return modules.sort(
    (a, b) => b.symbols - a.symbols || a.dir.localeCompare(b.dir),
  );
}

function header(input: MapInput): string[] {
  const symbols = input.files.reduce((sum, file) => sum + file.symbols.length, 0);
  return [
    `Generated from \`${input.commit}\` by \`${input.extractor}\`` +
    (input.server ? ` (\`${input.server}\`)` : "") +
    ` on ${input.generated}.`,
    "",
    `${input.files.length} files, ${symbols} symbols.`,
    "Line numbers are the current tree's. Edit the code, not this page.",
    "",
  ];
}

function importsMermaid(modules: readonly MapModule[], files: readonly MapFile[]): string[] {
  const index = new Map(modules.map((module, i) => [module.dir, `m${i}`]));
  const moduleOf = (path: string): string => {
    let dir = dirname(path) === "." ? "" : dirname(path);
    for (;;) {
      if (index.has(dir)) return dir;
      if (!dir) return "";
      dir = dirname(dir) === "." ? "" : dirname(dir);
    }
  };
  const edges = new Set<string>();
  for (const file of files) {
    const from = moduleOf(file.path);
    for (const target of file.imports) {
      const to = moduleOf(target);
      if (from !== to) edges.add(`${from}\u0000${to}`);
    }
  }
  if (edges.size === 0) return [];
  const lines = ["## Module imports", "", "```mermaid", "graph LR"];
  for (const module of modules) {
    lines.push(`  ${index.get(module.dir)}["${module.dir || "."}"]`);
  }
  for (const edge of [...edges].sort()) {
    const [from, to] = edge.split("\u0000");
    lines.push(`  ${index.get(from!)} --> ${index.get(to!)}`);
  }
  lines.push("```", "");
  return lines;
}

/** The global page: modules first, then the largest files by import in-degree. */
export function renderGlobalMap(input: MapInput, modules: readonly MapModule[]): string {
  const cap = input.globalLineCap ?? DEFAULT_GLOBAL_LINES;
  const inDegree = new Map<string, number>();
  for (const file of input.files) {
    for (const target of file.imports) {
      inDegree.set(target, (inDegree.get(target) ?? 0) + 1);
    }
  }
  const ranked = [...input.files].sort(
    (a, b) =>
      (inDegree.get(b.path) ?? 0) - (inDegree.get(a.path) ?? 0) ||
      b.symbols.length - a.symbols.length ||
      a.path.localeCompare(b.path),
  );

  const lines: string[] = ["# Code map", "", ...header(input), "## Modules", ""];
  for (const module of modules) {
    const label = module.dir || ".";
    lines.push(
      `- [\`${label}/\`](${module.slug}.md): ${module.files} files, ` +
      `${module.symbols} symbols, imported by ${module.importedBy}`,
    );
  }
  lines.push("", ...importsMermaid(modules, input.files), "## Files", "");

  let shown = 0;
  let omitted = 0;
  for (const file of ranked) {
    const symbols = file.symbols.slice(0, 12);
    const block = [
      `### \`${file.path}\``,
      ...symbols.map((symbol) => `- ${formatSymbol(symbol)}`),
      ...(file.symbols.length > symbols.length
        ? [`- … ${file.symbols.length - symbols.length} more symbols`]
        : []),
      "",
    ];
    if (lines.length + block.length > cap) {
      omitted += 1;
      continue;
    }
    lines.push(...block);
    shown += 1;
  }
  if (omitted > 0) {
    lines.push(
      `_${omitted} file${omitted === 1 ? "" : "s"} not shown: the global map stops at ${cap} lines. ` +
      "Open the module page, or `grep`._",
      "",
    );
  }
  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}

/** One module page: its files and their symbols, with the edges into it. */
export function renderModuleMap(
  input: MapInput,
  module: MapModule,
  pagePathByDir: ReadonlyMap<string, string>,
): string {
  const dirOf = (path: string): string => {
    let dir = dirname(path) === "." ? "" : dirname(path);
    for (;;) {
      if (pagePathByDir.has(dir)) return dir;
      if (!dir) return "";
      dir = dirname(dir) === "." ? "" : dirname(dir);
    }
  };
  const own = input.files
    .filter((file) => dirOf(file.path) === module.dir)
    .sort((a, b) => a.path.localeCompare(b.path));
  const lines: string[] = [
    `# Module \`${module.dir || "."}\``,
    "",
    `[← code map](index.md)`,
    "",
    ...header(input),
  ];
  const importers = input.files
    .filter((file) => dirOf(file.path) !== module.dir)
    .filter((file) => file.imports.some((target) => dirOf(target) === module.dir))
    .map((file) => file.path)
    .sort();
  if (importers.length > 0) {
    lines.push("## Imported by", "", ...importers.map((path) => `- \`${path}\``), "");
  }
  lines.push("## Files", "");
  for (const file of own) {
    lines.push(`### \`${file.path}\``, "");
    if (file.symbols.length === 0) {
      lines.push("_No symbols reported for this file._", "");
      continue;
    }
    lines.push(...file.symbols.map((symbol) => `- ${formatSymbol(symbol)}`), "");
  }
  return `${lines.join("\n").replace(/\n+$/, "")}\n`;
}

/** `_meta.md`: what produced this map, so a thin page is visible as one. */
export function renderMeta(input: MapInput, modules: readonly MapModule[]): string {
  const symbols = input.files.reduce((sum, file) => sum + file.symbols.length, 0);
  return [
    "# Map metadata",
    "",
    `- commit: \`${input.commit}\``,
    `- generated: ${input.generated}`,
    `- extractor: ${input.extractor}`,
    `- server: ${input.server ?? "(none)"}`,
    `- files: ${input.files.length}`,
    `- symbols: ${symbols}`,
    `- modules: ${modules.length}`,
    "",
    "Written by the map job. Do not edit: the next run replaces it.",
    "",
  ].join("\n");
}

/** The whole code-map directory. */
export function buildMapPages(input: MapInput): MapOutput {
  const modules = selectModules(input.files, {
    minFiles: input.moduleMinFiles,
    max: input.moduleMax,
  });
  const pagePathByDir = new Map<string, string>();
  for (const module of modules) {
    pagePathByDir.set(module.dir, `code-map/${module.slug}.md`);
  }
  const pages: MapPage[] = [
    { path: "code-map/index.md", content: renderGlobalMap(input, modules) },
    ...modules.map((module) => ({
      path: pagePathByDir.get(module.dir)!,
      content: renderModuleMap(input, module, pagePathByDir),
    })),
  ];
  return { pages, modules };
}

/** Which module a file belongs to, for callers that need the mapping alone. */
export function moduleFor(path: string, modules: readonly MapModule[]): string {
  const selected = new Map(modules.map((module) => [module.dir, module]));
  let dir = dirname(path) === "." ? "" : dirname(path);
  for (;;) {
    if (selected.has(dir)) return dir;
    if (!dir) return "";
    dir = dirname(dir) === "." ? "" : dirname(dir);
  }
}
