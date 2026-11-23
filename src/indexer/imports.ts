/**
 * Import edges, from a syntax pass.
 *
 * The language server protocol has no "list this file's imports" request, so a
 * map that wanted edges from LSP would pay one `textDocument/references` round
 * trip per symbol to approximate what a twenty-line scan answers. The scan is
 * deliberately conservative: it returns only edges that resolve to a file in
 * the repository, because an external package name says nothing about module
 * structure.
 *
 * It is not a parser. It handles the forms the supported languages actually use
 * for local imports, and an import form it does not recognise becomes a missing
 * edge rather than a wrong one.
 */
import { dirname, join, normalize } from "node:path";

const TS_EXTENSIONS = [
  ".ts",
  ".tsx",
  ".js",
  ".jsx",
  ".mjs",
  ".cjs",
  ".mts",
  ".cts",
];

const JS_IMPORT = [
  /^\s*import\s+(?:[\s\S]*?\s+from\s+)?["']([^"']+)["']/gm,
  /^\s*export\s+(?:[\s\S]*?\s+from\s+)["']([^"']+)["']/gm,
  /\brequire\(\s*["']([^"']+)["']\s*\)/g,
  /\bimport\(\s*["']([^"']+)["']\s*\)/g,
];

const RUST_USE = /^\s*(?:pub\s+)?(?:use|mod)\s+([A-Za-z0-9_:{}*,\s]+);/gm;

const PY_FROM = /^\s*from\s+(\.*[\w.]*)\s+import\s+/gm;
const PY_IMPORT = /^\s*import\s+([\w.]+)/gm;

const GO_IMPORT_BLOCK = /^\s*import\s*\(([\s\S]*?)\)/gm;
const GO_IMPORT_LINE = /^\s*import\s+"([^"]+)"/gm;

/** The language a path is scanned as, or null when the map does not scan it. */
export function languageOf(path: string): "ts" | "rust" | "python" | "go" | null {
  if (/\.(ts|tsx|js|jsx|mjs|cjs|mts|cts)$/.test(path)) return "ts";
  if (path.endsWith(".rs")) return "rust";
  if (path.endsWith(".py")) return "python";
  if (path.endsWith(".go")) return "go";
  return null;
}

/** Repo-relative, `/`-separated, without a leading `./`. */
function clean(path: string): string {
  return normalize(path).replace(/\\/g, "/").replace(/^\.\//, "");
}

/**
 * Resolve a relative TS/JS specifier against the importing file, probing the
 * extensions a bundler or `tsc` would. `index.*` is tried last, as Node does.
 */
function resolveRelative(
  from: string,
  specifier: string,
  files: ReadonlySet<string>,
): string | null {
  const base = clean(join(dirname(from), specifier));
  const candidates = [
    base,
    ...TS_EXTENSIONS.map((ext) => `${base}${ext}`),
    ...TS_EXTENSIONS.map((ext) => `${base}/index${ext}`),
  ];
  for (const candidate of candidates) {
    if (files.has(candidate)) return candidate;
  }
  return null;
}

/** `crate::a::b` from `src/lib.rs` is `src/a/b.rs` or `src/a/b/mod.rs`. */
function resolveRust(
  from: string,
  path: string,
  files: ReadonlySet<string>,
): string | null {
  const segments = path
    .replace(/[{}*]/g, "")
    .split("::")
    .map((segment) => segment.trim())
    .filter((segment) => segment && segment !== "self" && segment !== "super");
  if (segments[0] === "crate") segments.shift();
  if (segments.length === 0) return null;
  const relative = segments.join("/");
  const crateRoot = from.includes("/src/") || from.startsWith("src/")
    ? "src"
    : dirname(from);
  const candidates = [
    `${crateRoot}/${relative}.rs`,
    `${crateRoot}/${relative}/mod.rs`,
    `${relative}.rs`,
    `${relative}/mod.rs`,
  ].map(clean);
  for (const candidate of candidates) {
    if (files.has(candidate)) return candidate;
  }
  return null;
}

/** Python's relative imports count dots against the current package. */
function resolvePython(
  from: string,
  specifier: string,
  files: ReadonlySet<string>,
): string | null {
  const dots = /^\.+/.exec(specifier)?.[0].length ?? 0;
  const rest = specifier.slice(dots).replace(/\./g, "/");
  let base = dirname(from);
  for (let i = 1; i < dots; i += 1) base = dirname(base);
  const target = clean(join(base, rest));
  const candidates = [`${target}.py`, `${target}/__init__.py`];
  for (const candidate of candidates) {
    if (files.has(candidate)) return candidate;
  }
  // An absolute import is local only when a matching file exists at the root.
  if (dots === 0) {
    for (const candidate of [`${rest}.py`, `${rest}/__init__.py`].map(clean)) {
      if (files.has(candidate)) return candidate;
    }
  }
  return null;
}

/** Go import paths are repository-relative directory suffixes. */
function resolveGo(
  from: string,
  specifier: string,
  files: ReadonlySet<string>,
): string | null {
  const suffix = `/${specifier.replace(/^\.\//, "")}`;
  for (const candidate of files) {
    if (candidate.endsWith(".go") && candidate.includes(suffix)) return candidate;
  }
  return files.has(`${specifier}.go`) ? `${specifier}.go` : null;
}

/**
 * The local files a source file imports.
 *
 * Returns unique repo-relative paths, sorted, so two runs over the same tree
 * produce the same edges.
 */
export function extractImports(
  path: string,
  text: string,
  files: ReadonlySet<string>,
): string[] {
  const language = languageOf(path);
  if (!language) return [];
  const found = new Set<string>();
  const add = (target: string | null): void => {
    if (target && target !== path) found.add(clean(target));
  };

  if (language === "ts") {
    for (const pattern of JS_IMPORT) {
      pattern.lastIndex = 0;
      for (const match of text.matchAll(pattern)) {
        const specifier = match[1] ?? "";
        if (!specifier.startsWith(".")) continue;
        add(resolveRelative(path, specifier, files));
      }
    }
  } else if (language === "rust") {
    for (const match of text.matchAll(RUST_USE)) {
      const statement = match[0].trim();
      const target = (match[1] ?? "").trim();
      if (!target) continue;
      const isModuleDeclaration = /^(?:pub\s+)?mod\s/.test(statement);
      const isLocalUse = /^(crate|self|super)::/.test(target);
      // `use serde::Deserialize;` names a crate, not a file in this repository.
      if (!isModuleDeclaration && !isLocalUse) continue;
      add(resolveRust(path, target, files));
    }
  } else if (language === "python") {
    for (const match of text.matchAll(PY_FROM)) {
      add(resolvePython(path, (match[1] ?? "").trim(), files));
    }
    for (const match of text.matchAll(PY_IMPORT)) {
      add(resolvePython(path, (match[1] ?? "").trim(), files));
    }
  } else {
    for (const block of text.matchAll(GO_IMPORT_BLOCK)) {
      for (const line of (block[1] ?? "").split("\n")) {
        const quoted = /"([^"]+)"/.exec(line)?.[1];
        if (quoted) add(resolveGo(path, quoted, files));
      }
    }
    for (const match of text.matchAll(GO_IMPORT_LINE)) {
      add(resolveGo(path, (match[1] ?? "").trim(), files));
    }
  }

  return [...found].sort();
}
