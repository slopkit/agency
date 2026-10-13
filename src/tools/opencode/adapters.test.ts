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

  it("never declare session.stop (M4) or session.subscribe (M3)", () => {
    expect(adapters()).not.toContain("session-stop.ts");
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
