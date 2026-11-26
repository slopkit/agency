import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ROLES = [
  "developer",
  "documenter",
  "guardian",
  "indexer",
  "janitor",
  "operator",
  "planner",
  "reviewer",
  "scaffolder",
  "steward",
  "tester",
];

describe("quickpage layer", () => {
  const layer = readFileSync("layers/quickpage/default.nix", "utf8");
  const pin = readFileSync("layers/quickpage/skills.nix", "utf8");

  it("is its own layer: a flake, a module and a local pin", () => {
    for (const file of ["flake.nix", "default.nix", "skills.nix"]) {
      expect(existsSync(`layers/quickpage/${file}`)).toBe(true);
    }
    expect(layer).toContain("import ./skills.nix");
    expect(layer).toContain('skills.skill "quickpage"');
  });

  it("carries the same pinned slopkit/skills rev as every other layer", () => {
    expect(pin).toContain("gitlab.techtailors.net/slopkit/skills.git");
    expect(pin).toMatch(/rev = "[0-9a-f]{40}"/);
    for (const other of [
      "writing",
      "persona-documenter",
      "review-writing",
      "operator-skills",
    ]) {
      expect(readFileSync(`layers/${other}/skills.nix`, "utf8")).toBe(pin);
    }
  });

  it("makes the push token optional and never stores a value", () => {
    const token = layer.match(/GAWK_PUSH_TOKEN = \{[\s\S]*?\};/)?.[0] ?? "";
    expect(token).toContain("required = false");
    expect(token).toContain("secret = true");
    expect(token).not.toContain("default");
    const roast = layer.match(/ROAST_AGENT_TOKEN = \{[\s\S]*?\};/)?.[0] ?? "";
    expect(roast).toContain("secret = true");
  });

  it("allows only the quickpage and roast hosts", () => {
    const domains = [...layer.matchAll(/domain = "([^"]+)"/g)].map((m) => m[1]);
    expect(domains.sort()).toEqual([
      "quickpage.slopkit.dev",
      "roast.slopkit.dev",
    ]);
  });

  it("is registered in the root flake", () => {
    expect(readFileSync("flake.nix", "utf8")).toContain(
      "quickpage = import ./layers/quickpage/default.nix",
    );
  });

  it("is composed by every agency role", () => {
    for (const role of ROLES) {
      const flake = readFileSync(`agents/agency-${role}/flake.nix`, "utf8");
      expect(flake, `agency-${role} does not register layers/quickpage`).toContain(
        "layers/quickpage",
      );
      const module = readFileSync(`agents/agency-${role}/default.nix`, "utf8");
      expect(module, `agency-${role} does not compose layers.quickpage`).toContain(
        "layers.quickpage",
      );
    }
  });

  it("mounts the skill in every Flue role module", () => {
    for (const role of ROLES.filter((r) => r !== "operator")) {
      const source = readFileSync(`src/agents/${role}.ts`, "utf8");
      expect(source, `${role} does not mount the skill`).toContain(
        'useLayerSkill("quickpage")',
      );
    }
  });
});
