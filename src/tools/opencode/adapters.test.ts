/**
 * Guard: the OpenCode adapters and the operator ACL row must not drift.
 *
 * Layer `tools` are not ACL-scoped, so an adapter for a tool the operator does
 * not hold would hand it that tool anyway. The declared set must equal the
 * `operator` row of `src/tools/acl.ts`, and the layer must declare a key for
 * every adapter.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join, resolve } from "node:path";
import { describe, expect, it } from "vitest";
import { toolsAllowedForRole } from "../acl.ts";

const OPENCODE_DIR = dirname(new URL(import.meta.url).pathname);
const REPO_ROOT = resolve(OPENCODE_DIR, "..", "..", "..");
const LAYER_FILE = join(REPO_ROOT, "layers", "operator-kit", "default.nix");

/** ACL tool name → adapter filename (kebab-case). */
function adapterName(tool: string): string {
  return `${
    tool.replace(/([a-z0-9])([A-Z])/g, "$1-$2").replace(/\./g, "-")
      .toLowerCase()
  }.ts`;
}

function adapters(): string[] {
  return readdirSync(OPENCODE_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"))
    .filter((f) => f !== "shared.ts")
    .sort();
}

describe("opencode adapters", () => {
  it("cover exactly the operator ACL row", () => {
    const expected = toolsAllowedForRole("operator").map(adapterName).sort();
    expect(adapters()).toEqual(expected);
  });

  it("never declare session.subscribe (M3)", () => {
    expect(adapters()).toContain("session-stop.ts");
    expect(adapters()).not.toContain("session-subscribe.ts");
  });

  it("are all declared as layer tools on operator-kit", () => {
    const layer = readFileSync(LAYER_FILE, "utf8");
    for (const file of adapters()) {
      const key = `"${file.replace(/\.ts$/, "")}"`;
      expect(layer, `${key} missing from layers/operator-kit`).toContain(key);
    }
  });
});

/**
 * The layer rewrites adapter specifiers to `../kit/<path>.ts` and each such path
 * resolves only if `files.".opencode/kit/<path>.ts"` mirrors it. `rewrite.test.ts`
 * covers the specifier form and `flake-checks` loads the adapters in a full
 * session, but neither runs in `test-node`: a body whose mirror was forgotten
 * would pass unit CI and fail at session load. This walks each adapter's
 * rewritten graph against the layer's mirror list.
 */

function mirroredPaths(layer: string): Set<string> {
  const out = new Set<string>();
  const re = /files\."\.opencode\/kit\/([^"]+)"\.source = /g;
  for (const m of layer.matchAll(re)) out.add(m[1]);
  return out;
}

/** The relative specifiers an installed adapter would carry. */
function rewrittenLocalImports(file: string): string[] {
  const rewritten = readFileSync(join(OPENCODE_DIR, file), "utf8")
    .split('"@slopkit/agency/')
    .join('"../kit/');
  return [...rewritten.matchAll(/(?:from\s+|import\s*\()\s*"(\.[^"]+)"/g)]
    .map((m) => m[1]);
}

/**
 * Resolve `../kit/<path>` from an adapter at `.opencode/tools/`, including the
 * `.ts` extension the rewrite preserves.
 */
function kitPathOf(specifier: string): string | null {
  const path = specifier.replace(/^\.\.\/kit\//, "");
  return path.startsWith("../") || path.startsWith("/") ? null : path;
}

describe("operator-kit mirrors", () => {
  it("lists a files entry for every module the adapters import", () => {
    const layer = readFileSync(LAYER_FILE, "utf8");
    const mirrored = mirroredPaths(layer);
    const missing: string[] = [];
    for (const file of adapters()) {
      for (const specifier of rewrittenLocalImports(file)) {
        const path = kitPathOf(specifier);
        if (!path || path.endsWith("shared.ts")) continue;
        if (!mirrored.has(path)) missing.push(`${file} → ${path}`);
      }
    }
    expect(missing, "add the missing files.\".opencode/kit/…\" entries").toEqual(
      [],
    );
  });

  it("links the runtime client the stop factory imports", () => {
    const layer = readFileSync(LAYER_FILE, "utf8");
    expect(layer).toContain('links."node_modules/@slopkit/runtime-client"');
  });
});
