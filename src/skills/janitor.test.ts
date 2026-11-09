import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("refactoring skill", () => {
  const skill = readFileSync("src/skills/refactoring/SKILL.md", "utf8");

  it("separates direct and planned work", () => {
    expect(skill).toContain("**Direct.**");
    expect(skill).toContain("**Planned.**");
  });

  it("requires behavior preservation and a before/after check", () => {
    expect(skill).toContain("without changing behavior");
    expect(skill).toContain("Run them");
    expect(skill).toContain("before you edit");
    expect(skill).toContain("structure only");
  });

  it("carries the smell sweep and the abstraction guidance", () => {
    expect(skill).toContain("Duplicated code");
    expect(skill).toContain("Divergent change");
    expect(skill).toContain("Speculative generality");
    expect(skill).toContain("deep modules");
    expect(skill).toContain("Rule of Three");
  });

  it("has a good-practices section naming the source books", () => {
    expect(skill).toContain("## Good practices");
    expect(skill).toContain("Martin Fowler");
    expect(skill).toContain("Kent Beck");
    expect(skill).toContain("Michael Feathers");
    expect(skill).toContain("John Ousterhout");
    expect(skill).toContain("Joshua Kerievsky");
  });

  it("names the proof a refactor MR must carry", () => {
    expect(skill).toContain("## Proof for a refactor MR");
    expect(skill).toContain("structure only");
    expect(skill).toContain("What was deliberately left alone");
  });
});

describe("janitor skill", () => {
  const skill = readFileSync("src/skills/janitor/SKILL.md", "utf8");

  it("covers survey, mention, and state modes", () => {
    expect(skill).toContain("## Survey mode");
    expect(skill).toContain("## Mention mode");
    expect(skill).toContain("## State lane");
  });

  it("caps the direct batch and prefers no MR over an empty one", () => {
    expect(skill).toContain("at most three tidyings");
    expect(skill).toContain("never open\n   an empty MR");
  });

  it("owns the kit::refactor merge lane without human approval", () => {
    expect(skill).toContain("kit::refactor");
    expect(skill).toContain("do not need `human::approved`");
    expect(skill).toContain("Never merge an MR that lacks `kit::refactor`");
  });
});
