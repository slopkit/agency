import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("persona-documenter layer", () => {
  const nix = readFileSync("layers/persona-documenter/default.nix", "utf8");
  const prompt = readFileSync("layers/persona-documenter/AGENTS.md", "utf8");

  it("pins write-tech skills from GitLab slopkit/skills", () => {
    const documenter = readFileSync("src/agents/documenter.ts", "utf8");
    const writeTech = [
      "write-tech-core",
      "write-tech-blog-post",
      "write-tech-getting-started",
      "write-tech-how-to",
      "write-tech-reference",
      "write-tech-readme",
      "write-tech-pr-comment",
      "write-tech-pr-description-docs",
      "write-tech-commit-message",
      "write-tech-changelog",
      "write-tech-landing",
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
    expect(prompt).toContain("write-tech-landing");
    expect(prompt).toContain("write-tech-changelog");
    expect(prompt).toContain("CHANGELOG.md");
    expect(existsSync("src/identities/avatars/barbara.png")).toBe(true);
  });

  it("requires a source-MR comment and forbids merging the feature MR", () => {
    expect(prompt).toContain("kit:layer:persona-documenter");
    expect(prompt).toContain("leave **one** note");
    expect(prompt).toContain("**commit comment** on the pushed SHA");
    expect(prompt).toContain("Do not merge the feature MR");
    expect(prompt).toContain("@kit-documenter revert");
  });

  it("forbids editing agent instruction files", () => {
    const documenter = readFileSync("src/agents/documenter.ts", "utf8");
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
