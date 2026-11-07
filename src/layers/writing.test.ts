import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("writing layer", () => {
  const layer = readFileSync("layers/writing/default.nix", "utf8");
  const pin = readFileSync("layers/slopkit-skills/default.nix", "utf8");

  it("mounts the four artifact skills and the language base", () => {
    for (const skill of [
      "write-tech-core",
      "write-tech-spec",
      "write-tech-epic-plan",
      "write-tech-task-plan",
      "write-tech-pr-description",
    ]) {
      expect(layer).toContain(skill);
      expect(pin).toContain("skills/${name}");
    }
  });

  it("shares one pinned rev with the documenter layer", () => {
    expect(pin).toContain("gitlab.techtailors.net/slopkit/skills.git");
    expect(pin).toMatch(/rev = "[0-9a-f]{40}"/);
    expect(pin).toMatch(/hash = "sha256-[A-Za-z0-9+/=]+"/);
    const documenter = readFileSync(
      "layers/persona-documenter/default.nix",
      "utf8",
    );
    expect(documenter).toContain("../slopkit-skills");
    expect(documenter).not.toContain("pkgs.fetchgit");
  });

  it("is composed by every artifact-writing role", () => {
    for (const role of [
      "scaffolder",
      "planner",
      "developer",
      "guardian",
      "steward",
      "operator",
    ]) {
      const flake = readFileSync(`agents/agency-${role}/flake.nix`, "utf8");
      expect(flake, `agency-${role} does not register layers/writing`).toContain(
        "layers/writing",
      );
      // Registering the module is not enough: a layer only installs its
      // skills when the agent composes it. This is the bug that shipped a
      // planner with no write-tech skills while the flake looked right.
      const module = readFileSync(
        `agents/agency-${role}/default.nix`,
        "utf8",
      );
      expect(module, `agency-${role} does not compose layers.writing`).toContain(
        "layers.writing",
      );
    }
  });

  it("replaced the local plan skills instead of shadowing them", () => {
    for (const gone of ["writing-plans", "to-spec", "to-tickets"]) {
      expect(existsSync(`src/skills/${gone}`)).toBe(false);
    }
  });
});
