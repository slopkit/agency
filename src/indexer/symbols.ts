/**
 * Normalise the two shapes `textDocument/documentSymbol` may answer with.
 *
 * A server that supports `hierarchicalDocumentSymbolSupport` answers with
 * `DocumentSymbol[]` (nested `children`, a `range` per symbol). One that does
 * not answers with `SymbolInformation[]` (flat, a `location.range`). Both mean
 * the same thing to the map, so both become one shape here rather than in the
 * renderer.
 */

export type SymbolEntry = {
  name: string;
  /** A readable kind: `function`, `class`, `struct`, `interface`, … */
  kind: string;
  /** The containing symbol's dotted path, e.g. `MemoryStore.write`. */
  container?: string;
  /** 1-based line of the declaration. */
  line: number;
  endLine: number;
  /** The declaration line as written, trimmed and bounded. */
  signature?: string;
};

const KIND_NAMES: Record<number, string> = {
  1: "file",
  2: "module",
  3: "namespace",
  4: "package",
  5: "class",
  6: "method",
  7: "property",
  8: "field",
  9: "constructor",
  10: "enum",
  11: "interface",
  12: "function",
  13: "variable",
  14: "constant",
  15: "string",
  16: "number",
  17: "boolean",
  18: "array",
  19: "object",
  20: "key",
  21: "null",
  22: "enum-member",
  23: "struct",
  24: "event",
  25: "operator",
  26: "type-parameter",
};

const SIGNATURE_LIMIT = 120;

function kindName(kind: unknown): string {
  if (typeof kind === "number") return KIND_NAMES[kind] ?? `kind-${kind}`;
  return "unknown";
}

type LspRange = {
  start?: { line?: number };
  end?: { line?: number };
};

type RawSymbol = {
  name?: unknown;
  kind?: unknown;
  range?: LspRange;
  location?: { range?: LspRange };
  children?: unknown;
};

function lineOf(range: LspRange | undefined): { line: number; endLine: number } {
  const start = typeof range?.start?.line === "number" ? range.start.line + 1 : 1;
  const end = typeof range?.end?.line === "number" ? range.end.line + 1 : start;
  return { line: start, endLine: Math.max(start, end) };
}

function signatureAt(lines: readonly string[] | undefined, line: number): string | undefined {
  const text = lines?.[line - 1];
  if (typeof text !== "string") return undefined;
  const trimmed = text.trim();
  if (!trimmed) return undefined;
  return trimmed.length <= SIGNATURE_LIMIT
    ? trimmed
    : `${trimmed.slice(0, SIGNATURE_LIMIT - 1).trimEnd()}…`;
}

/**
 * Flatten one document's symbols, depth-first, in source order.
 *
 * `lines` is the file's own text when the caller has it: the signature is the
 * declaration line, which is what makes a map entry recognisable. Without it a
 * symbol still carries its name, kind and position.
 */
export function normaliseSymbols(
  raw: readonly unknown[],
  lines?: readonly string[],
): SymbolEntry[] {
  const out: SymbolEntry[] = [];
  const walk = (items: readonly unknown[], container?: string): void => {
    for (const item of items) {
      if (!item || typeof item !== "object") continue;
      const symbol = item as RawSymbol;
      const name = typeof symbol.name === "string" ? symbol.name : "";
      if (!name) continue;
      const { line, endLine } = lineOf(symbol.range ?? symbol.location?.range);
      const entry: SymbolEntry = {
        name,
        kind: kindName(symbol.kind),
        line,
        endLine,
      };
      if (container) entry.container = container;
      const signature = signatureAt(lines, line);
      if (signature) entry.signature = signature;
      out.push(entry);
      const path = container ? `${container}.${name}` : name;
      if (Array.isArray(symbol.children) && symbol.children.length > 0) {
        walk(symbol.children, path);
      }
    }
  };
  walk(raw);
  return out;
}

/** One line per symbol, the shape both the global map and a module page use. */
export function formatSymbol(symbol: SymbolEntry): string {
  const path = symbol.container ? `${symbol.container}.${symbol.name}` : symbol.name;
  return `${symbol.line}: ${symbol.kind} ${path}${symbol.signature ? ` — ${symbol.signature}` : ""}`;
}
