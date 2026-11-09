import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("writing layer", () => {
  const layer = readFileSync("layers/writing/default.nix", "utf8");
  const pin = readFileSync("layers/writing/skills.nix", "utf8");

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

  it("keeps the same pinned rev as the documenter layer", () => {
    expect(pin).toContain("gitlab.techtailors.net/slopkit/skills.git");
    expect(pin).toMatch(/rev = "[0-9a-f]{40}"/);
    expect(pin).toMatch(/hash = "sha256-[A-Za-z0-9+/=]+"/);
    expect(readFileSync("layers/persona-documenter/skills.nix", "utf8")).toBe(
      pin,
    );
    expect(readFileSync("layers/review-writing/skills.nix", "utf8")).toBe(pin);
    expect(readFileSync("layers/operator-skills/skills.nix", "utf8")).toBe(pin);
    expect(layer).toContain("import ./skills.nix");
  });

  it("is composed by every artifact-writing role", () => {
    for (const role of [
      "scaffolder",
      "planner",
      "developer",
      "guardian",
      "janitor",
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

  it("keeps the agency workflow skills but not a second document format", () => {
    expect(existsSync("src/skills/writing-plans")).toBe(false);
    for (const workflow of ["to-spec", "to-tickets"]) {
      const body = readFileSync(`src/skills/${workflow}/SKILL.md`, "utf8");
      // The workflow stays Agency-owned; the document shape does not, or it
      // drifts from the layer skill the agents also carry.
      expect(body).toContain("write-tech-");
      expect(body).not.toContain("<spec-template>");
      expect(body).not.toContain("<local-ticket-template>");
    }
  });
});
