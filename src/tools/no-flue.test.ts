/**
 * Guard: the OpenCode tool surface must stay Flue-free.
 *
 * The operator runs OpenCode with no Flue layer, so anything its adapters reach
 * must not import `@flue/runtime` (or the Flue module `src/agents/shared.ts`).
 * A static file grep would miss a leak that arrives transitively, so this test
 * walks the local import graph from each adapter and from every `core/` file.
 */
import { existsSync, readFileSync, readdirSync } from "node:fs";
import { dirname, join, relative, resolve } from "node:path";
import { describe, expect, it } from "vitest";

const TOOLS_DIR = dirname(new URL(import.meta.url).pathname);
const SRC_DIR = resolve(TOOLS_DIR, "..");
const FLUE_MODULE = join(SRC_DIR, "agents", "shared.ts");

/** `from "…"` / `import("…")` for relative specifiers only. */
function localImports(file: string): string[] {
  return importSpecifiers(file).filter((s) => s.startsWith("."));
}

/**
 * Module specifiers of every static import / dynamic `import()` in the file.
 * Prose in comments is not a specifier, so this cannot be fooled by a doc
 * comment that merely names `@flue/runtime`.
 */
function importSpecifiers(file: string): string[] {
  const text = readFileSync(file, "utf8");
  const out: string[] = [];
  const re = /(?:from\s+|import\s*\()\s*["']([^"']+)["']/g;
  for (const m of text.matchAll(re)) {
    out.push(m[1]);
  }
  return out;
}

function importsFlue(file: string): boolean {
  return importSpecifiers(file).some((s) =>
    s === "@flue/runtime" || s.startsWith("@flue/runtime/")
  );
}

function resolveSpecifier(from: string, spec: string): string | null {
  const base = resolve(dirname(from), spec);
  for (const candidate of [base, `${base}.ts`, join(base, "index.ts")]) {
    if (existsSync(candidate) && candidate.endsWith(".ts")) return candidate;
  }
  return null;
}

/** Every file reachable from `entry` via relative imports (including entry). */
function importGraph(entry: string): string[] {
  const seen = new Set<string>();
  const stack = [entry];
  while (stack.length) {
    const file = stack.pop()!;
    if (seen.has(file)) continue;
    seen.add(file);
    for (const spec of localImports(file)) {
      const next = resolveSpecifier(file, spec);
      if (next) stack.push(next);
    }
  }
  return [...seen];
}

function filesIn(dir: string): string[] {
  return readdirSync(dir, { withFileTypes: true })
    .flatMap((e) =>
      e.isDirectory()
        ? filesIn(join(dir, e.name))
        : [join(dir, e.name)]
    )
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
}

describe("OpenCode tool surface is Flue-free", () => {
  it("no core/ or opencode/ file imports @flue/runtime", () => {
    const files = [
      ...filesIn(join(TOOLS_DIR, "core")),
      ...filesIn(join(TOOLS_DIR, "opencode")),
      join(TOOLS_DIR, "step.ts"),
      join(TOOLS_DIR, "context.ts"),
      join(SRC_DIR, "memory", "core.ts"),
    ];
    for (const file of files) {
      expect(
        importsFlue(file),
        `${relative(SRC_DIR, file)} must not import @flue/runtime`,
      ).toBe(false);
    }
  });

  it("no adapter's transitive import graph reaches the Flue module", () => {
    for (const adapter of filesIn(join(TOOLS_DIR, "opencode"))) {
      const graph = importGraph(adapter);
      expect(
        graph,
        `${relative(SRC_DIR, adapter)} reaches src/agents/shared.ts`,
      ).not.toContain(FLUE_MODULE);
      for (const file of graph) {
        expect(
          importsFlue(file),
          `${relative(SRC_DIR, file)} (reached from ${
            relative(SRC_DIR, adapter)
          }) must not import @flue/runtime`,
        ).toBe(false);
      }
    }
  });
});
