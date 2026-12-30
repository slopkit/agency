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

  it("are all declared as layer tools on operator-kit", () => {
    const layer = readFileSync(LAYER_FILE, "utf8");
    for (const file of adapters()) {
      const key = `"${file.replace(/\.ts$/, "")}"`;
      expect(layer, `${key} missing from layers/operator-kit`).toContain(key);
    }
  });
});

describe("operator-kit mirrors", () => {
  it("links the runtime client the stop factory imports", () => {
    const layer = readFileSync(LAYER_FILE, "utf8");
    expect(layer).toContain('links."node_modules/@slopkit/runtime-client"');
  });
});

/**
 * The description tool's input is declared twice — the Flue tool and the
 * operator's OpenCode adapter — and nothing fails when they drift, so a field
 * added to one silently vanishes on the other. `!155` shows what a missing
 * write path costs; this keeps the two declarations answering the same
 * arguments.
 */
function declaredArgs(source: string, marker: RegExp): string[] {
  const start = marker.exec(source);
  if (!start) throw new Error(`declaration not found: ${marker}`);
  const args: string[] = [];
  for (const line of source.slice(start.index + start[0].length).split("\n")) {
    const trimmed = line.trim();
    if (trimmed === "})," || trimmed === "},") break;
    const field = /^(\w+):/.exec(trimmed);
    if (field?.[1]) args.push(field[1]);
  }
  return args.sort();
}

function toolBlock(source: string, name: string): string {
  const at = source.indexOf(`name: "${name}"`);
  if (at === -1) throw new Error(`tool ${name} not found`);
  return source.slice(at);
}

describe("mr_update_description arguments", () => {
  it("offers the same fields on the Flue tool and the operator adapter", () => {
    const flue = readFileSync(
      join(REPO_ROOT, "src", "tools", "gitlab-actions.ts"),
      "utf8",
    );
    const opencode = readFileSync(
      join(OPENCODE_DIR, "mr-update-description.ts"),
      "utf8",
    );
    expect(
      declaredArgs(toolBlock(flue, "mr_update_description"), /input: v\.object\(\{/),
    ).toEqual(declaredArgs(opencode, /args: \{/));
  });

  it("declares mrIid on both, so a scheduled session can name its MR", () => {
    const flue = readFileSync(
      join(REPO_ROOT, "src", "tools", "gitlab-actions.ts"),
      "utf8",
    );
    expect(
      declaredArgs(toolBlock(flue, "mr_update_description"), /input: v\.object\(\{/),
    ).toContain("mrIid");
  });
});
