import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("persona-documenter layer", () => {
  const nix = readFileSync("layers/persona-documenter/default.nix", "utf8");
  const prompt = readFileSync("layers/persona-documenter/AGENTS.md", "utf8");
  const documenter = readFileSync("src/agents/documenter.ts", "utf8");

  it("pins only the write-tech skills this role writes with", () => {
    const writeTech = [
      "write-tech-core",
      "write-tech-how-to",
      "write-tech-reference",
      "write-tech-readme",
      "write-tech-changelog",
      "write-tech-commit-message",
    ];
    // The rev and hash live in the layer itself; the persona layer resolves the
    // same pin as `layers/writing`, and the self-contained test keeps them equal.
    expect(nix).toContain("import ./skills.nix");
    const pin = readFileSync("layers/persona-documenter/skills.nix", "utf8");
    expect(pin).toContain("gitlab.techtailors.net/slopkit/skills.git");
    for (const skill of writeTech) {
      expect(nix).toContain(skill);
      expect(documenter).toContain(skill);
    }
    // Pages owned by other roles stay off this tree.
    for (const skill of [
      "write-tech-landing",
      "write-tech-blog-post",
      "write-tech-pr-comment",
      "write-tech-pr-description-docs",
    ]) {
      expect(nix).not.toContain(skill);
      expect(documenter).not.toContain(skill);
    }
    expect(prompt).toContain("write-tech-changelog");
    expect(prompt).toContain("CHANGELOG.md");
    expect(existsSync("src/identities/avatars/barbara.png")).toBe(true);
  });

  it("runs inside the MR and judges against the shared skill", () => {
    expect(prompt).toContain("kit:layer:persona-documenter");
    expect(prompt).toContain("status::documenting");
    expect(prompt).toContain("status::documented");
    expect(prompt).toContain("Documented-by: bot-documenter");
    expect(prompt).toContain("review-documentation");
    expect(prompt).toContain("Never merge the");
    expect(prompt).toContain("Skip is the default");
    expect(documenter).toContain("review-documentation");
  });

  it("rejects what the code already says", () => {
    // The criteria live once, in the skill the documenter writes against.
    const criteria = readFileSync("src/skills/review-documentation/SKILL.md", "utf8");
    for (const banned of [
      "export",
      "precedence",
      "call graphs",
      "counts",
    ]) {
      expect(criteria.toLowerCase()).toContain(banned);
    }
    expect(criteria).toContain("Architecture");
  });

  it("forbids editing agent instruction files", () => {
    expect(prompt).toContain("Never touch agent instruction files");
    for (const target of [
      "AGENTS.md",
      "CLAUDE.md",
      "GEMINI.md",
      ".cursorrules",
      ".cursor/rules",
      ".github/copilot-instructions.md",
      ".slopkit/agents",
    ]) {
      expect(prompt).toContain(target);
      expect(documenter).toContain(target);
    }
  });
});
