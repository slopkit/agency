/**
 * The layer rewrites the adapters' bare `@slopkit/agency/...` specifiers at
 * install time (`rewriteTool` in `layers/operator-kit/default.nix`):
 *
 *     "@slopkit/agency/<path>"  ->  "../kit/<path>.ts"
 *
 * The repo sources keep the bare form so `tsc` resolves through `package.json`
 * `exports`; the installed copies must point at the mirrored `kit` tree beside
 * them at `$HOME/.opencode/`. This test pins both halves of that contract
 * against the same `sed` the layer runs, so a specifier the rewrite misses
 * fails here instead of in a live session.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const OPENCODE_DIR = dirname(new URL(import.meta.url).pathname);

/** Exactly the `sed` the layer runs (see `rewriteTool`). */
function rewrite(src: string): string {
  return src.replace(/"@slopkit\/agency\/([^"]*)"/g, '"../kit/$1.ts"');
}

function adapters(): string[] {
  return readdirSync(OPENCODE_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
}

describe("operator adapter rewrite", () => {
  it("leaves no bare @slopkit/agency specifier after rewriting", () => {
    for (const file of adapters()) {
      const text = readFileSync(join(OPENCODE_DIR, file), "utf8");
      const out = rewrite(text);
      expect(
        out.includes("@slopkit/agency/"),
        `${file} still references @slopkit/agency after the rewrite`,
      ).toBe(false);
    }
  });

  it("points every rewritten import at the mirrored kit tree with a .ts path", () => {
    for (const file of adapters()) {
      const out = rewrite(readFileSync(join(OPENCODE_DIR, file), "utf8"));
      for (const m of out.matchAll(/"\.\.\/kit\/([^"]+)"/g)) {
        expect(m[1].endsWith(".ts"), `${file}: ${m[1]} is not a .ts path`)
          .toBe(true);
      }
    }
  });

  it("rewrites the shared helper's context import too", () => {
    const out = rewrite(readFileSync(join(OPENCODE_DIR, "shared.ts"), "utf8"));
    expect(out).toContain('from "../kit/tools/context.ts"');
  });

  it("keeps the same relative depth from the installed tool dir", () => {
    // `.opencode/tools/x.ts` + `../kit/tools/step.ts` = `.opencode/kit/tools/step.ts`,
    // which is where `agencyKit` installs the tree.
    const out = rewrite(readFileSync(join(OPENCODE_DIR, "mr-comment.ts"), "utf8"));
    expect(out).toContain('from "../kit/tools/core/gitlab-actions.ts"');
    expect(out).toContain("./shared.ts");
  });
});
