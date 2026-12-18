import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const FLUE_ROLES = [
  "developer",
  "documenter",
  "guardian",
  "indexer",
  "janitor",
  "planner",
  "reviewer",
  "scaffolder",
  "steward",
  "tester",
];

describe("slopkit-feedback layer", () => {
  const layer = readFileSync("layers/slopkit-feedback/default.nix", "utf8");
  const skill = readFileSync("layers/slopkit-feedback/SKILL.md", "utf8");

  it("is its own layer: a flake, a module and a skill", () => {
    for (const file of ["flake.nix", "default.nix", "SKILL.md"]) {
      expect(existsSync(`layers/slopkit-feedback/${file}`)).toBe(true);
    }
    expect(skill).toMatch(/^---\nname: slopkit-feedback\n/);
  });

  it("makes the key optional and secret, and never stores a value", () => {
    const key = layer.match(/MOB_API_KEY = \{[\s\S]*?\};/)?.[0] ?? "";
    expect(key).toContain("required = false");
    expect(key).toContain("secret = true");
    expect(key).not.toContain("default");
  });

  it("allows only Mob", () => {
    const domains = [...layer.matchAll(/domain = "([^"]+)"/g)].map((m) => m[1]);
    expect(domains).toEqual(["community.slopkit.dev"]);
  });

  it("is registered in the root flake and every role flake", () => {
    expect(readFileSync("flake.nix", "utf8")).toContain(
      "slopkit-feedback = import ./layers/slopkit-feedback/default.nix",
    );
    expect(readFileSync("agents/role-outputs.nix", "utf8")).toContain(
      "slopkit-feedback = import ../layers/slopkit-feedback/default.nix",
    );
    expect(readFileSync("agents/role.nix", "utf8")).toContain(
      "layers.slopkit-feedback",
    );
  });

  it("is composed by every Flue role through role.nix", () => {
    for (const role of FLUE_ROLES) {
      const module = readFileSync(`agents/agency-${role}/default.nix`, "utf8");
      expect(module, `agency-${role} does not import role.nix`).toContain(
        "../role.nix",
      );
    }
  });

  it("asks for suggestions a reader outside GitLab can follow", () => {
    const section = skill.slice(skill.indexOf("## What to write"));
    expect(section).toContain("Mob is public");
    expect(section).toMatch(/\*\*Leave out\*\* URLs/);
    expect(section).not.toMatch(/MR, pipeline or job URL/);
  });

  it("opts the agency itself in", () => {
    const ci = readFileSync(".gitlab-ci.yml", "utf8");
    const list = ci.match(/^ {2}KIT_FEEDBACK_PROJECTS: "([^"]*)"/m)?.[1] ?? "";
    expect(list.split(",").map((p) => p.trim())).toContain("slopkit/agency");
    const deploy = readFileSync("deploy.nix", "utf8");
    expect(deploy).toContain("KIT_FEEDBACK_PROJECTS = feedbackProjects");
    expect(deploy).toContain("MOB_API_KEY = mobKey");
  });
});
