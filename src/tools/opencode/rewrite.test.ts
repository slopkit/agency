/**
 * The layer rewrites the adapters at install time (`rewriteTool` in
 * `layers/operator-kit/default.nix`), swapping the literal prefix:
 *
 *     "@slopkit/agency/<path>.ts"  ->  "../kit/<path>.ts"
 *
 * The repo sources keep the bare form so `tsc` resolves it through
 * `package.json` `exports`; the installed copies must read the mirrored `kit`
 * tree beside them at `$HOME/.opencode/kit`. This test pins both halves against
 * the same transformation the layer performs, so a specifier the rewrite misses
 * fails here instead of in a live session.
 */
import { readFileSync, readdirSync } from "node:fs";
import { dirname, join } from "node:path";
import { describe, expect, it } from "vitest";

const OPENCODE_DIR = dirname(new URL(import.meta.url).pathname);

/** Exactly the swap the layer performs (`builtins.replaceStrings`). */
function rewrite(src: string): string {
  return src.split('"@slopkit/agency/').join('"../kit/');
}

function adapters(): string[] {
  return readdirSync(OPENCODE_DIR)
    .filter((f) => f.endsWith(".ts") && !f.endsWith(".test.ts"));
}

describe("operator adapter rewrite", () => {
  it("leaves no bare @slopkit/agency specifier after rewriting", () => {
    for (const file of adapters()) {
      const out = rewrite(readFileSync(join(OPENCODE_DIR, file), "utf8"));
      expect(
        out.includes("@slopkit/agency/"),
        `${file} still references @slopkit/agency after the rewrite`,
      ).toBe(false);
    }
  });

  it("every bare specifier carries a .ts path", () => {
    for (const file of adapters()) {
      const text = readFileSync(join(OPENCODE_DIR, file), "utf8");
      for (const m of text.matchAll(/"@slopkit\/agency\/([^"]+)"/g)) {
        expect(m[1].endsWith(".ts"), `${file}: ${m[1]} has no .ts extension`)
          .toBe(true);
      }
    }
  });

  it("rewrites to the mirrored kit tree at the right depth", () => {
    const out = rewrite(readFileSync(join(OPENCODE_DIR, "mr-comment.ts"), "utf8"));
    // `.opencode/tools/mr-comment.ts` + `../kit/tools/core/...` = `.opencode/kit/...`,
    // which is where `agencyKit` installs the mirrored `src`.
    expect(out).toContain('from "../kit/tools/core/gitlab-actions.ts"');
    expect(out).toContain('from "../kit/tools/step.ts"');
    expect(out).toContain('from "../kit/tools/opencode/shared.ts"');
  });

  it("leaves the shared helper free of bare specifiers", () => {
    // The helper is installed inside the mirrored kit, so it uses a relative
    // import that needs no rewriting in either world.
    const text = readFileSync(join(OPENCODE_DIR, "shared.ts"), "utf8");
    expect(text).not.toContain("@slopkit/agency/");
    expect(text).toContain('from "../context.ts"');
  });
});
