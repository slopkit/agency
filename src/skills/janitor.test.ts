import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("refactoring skill", () => {
  const skill = readFileSync("src/skills/refactoring/SKILL.md", "utf8");

  it("defines the three classes of change and requires a before/after check", () => {
    expect(skill).toContain("changes structure without changing what a caller");
    expect(skill).toContain("**Structure**");
    expect(skill).toContain("**Declared micro-delta**");
    expect(skill).toContain("**Contract**");
    expect(skill).toContain("Run them");
    expect(skill).toContain("before you edit");
  });

  it("bounds a declared micro-delta", () => {
    expect(skill).toContain("## Declared micro-deltas");
    expect(skill).toContain("No test, snapshot, type, or documented example asserts the old form");
    expect(skill).toContain("It is not a bug fix");
  });
});

describe("janitor skill", () => {
  const skill = readFileSync("src/skills/janitor/SKILL.md", "utf8");
  // Prose reflows; assertions read the same text on one line.
  const flat = skill.replaceAll(/\s+/g, " ");

  it("caps the tidy batch and prefers no MR over an empty one", () => {
    expect(skill).toContain("Up to three structural moves");
    expect(flat).toContain("never open an empty MR");
  });

  it("allows one larger move on an existing seam", () => {
    expect(skill).toContain("**One move.**");
    expect(skill).toContain("**Extraction.**");
    expect(skill).toContain("The seam must already exist");
    expect(skill).toContain("release cadence");
  });

  it("allows a declared micro-delta and forbids an undeclared one", () => {
    expect(skill).toContain("**Declared micro-delta.**");
    expect(skill).toContain("## Behavior deltas");
    expect(skill).toContain("do not weaken the assertion to ship it");
    expect(skill).toContain("Ship an undeclared behavior change");
  });

  it("keeps contracts and bug fixes out of the lane", () => {
    expect(flat).toContain("do not rename one for taste");
    expect(skill).toContain("Diagnose a bug and report it");
  });

  it("requires the project's dev shell for proof", () => {
    expect(skill).toContain("`devenv shell -- <command>`");
    expect(flat).toContain("Checks run outside the dev shell are not proof");
    expect(skill).toContain("A missing tool is a fact about your session");
  });

  it("owns the kit::refactor merge lane", () => {
    expect(skill).toContain("kit::refactor");
    expect(skill).toContain("you own this lane");
    expect(skill).toContain("Never merge an MR that lacks `kit::refactor`");
  });
});
