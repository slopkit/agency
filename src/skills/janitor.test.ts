import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("refactoring skill", () => {
  const skill = readFileSync("src/skills/refactoring/SKILL.md", "utf8");
  // Prose reflows; assertions read the same text on one line.
  const flat = skill.replaceAll(/\s+/g, " ");

  it("separates direct and planned work", () => {
    expect(skill).toContain("**Direct.**");
    expect(skill).toContain("**Planned.**");
  });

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

  it("says when an abstraction or a new package earns its place", () => {
    expect(skill).toContain("## Adding a layer of abstraction");
    expect(skill).toContain("A boundary already exists and is leaking");
    expect(skill).toContain("release cadence");
    expect(flat).toContain("An abstraction with one caller and no such boundary is speculative");
  });

  it("gates a dependency on maintenance and a way out", () => {
    expect(skill).toContain("official SDK");
    expect(skill).toContain("last twelve months");
    expect(skill).toContain("**Pinning.**");
    expect(skill).toContain("**Exit.**");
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
  // Prose reflows; assertions read the same text on one line.
  const flat = skill.replaceAll(/\s+/g, " ");

  it("covers survey, mention, and state modes", () => {
    expect(skill).toContain("## Survey mode");
    expect(skill).toContain("## Mention mode");
    expect(skill).toContain("## State lane");
  });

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

  it("allows adopting a maintained dependency and requires deleting what it replaces", () => {
    expect(skill).toContain("**Dependency adoption.**");
    expect(skill).toContain("preferably the official SDK");
    expect(skill).toContain("last twelve months");
    expect(skill).toContain("Delete the old code in the same MR");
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
