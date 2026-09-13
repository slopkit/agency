import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("persona-documenter layer", () => {
  const nix = readFileSync("layers/persona-documenter/default.nix", "utf8");
  const prompt = readFileSync("layers/persona-documenter/AGENTS.md", "utf8");

  it("pins write-tech skills from GitLab slopkit/skills", () => {
    expect(nix).toContain("gitlab.techtailors.net/slopkit/skills.git");
    expect(nix).toContain("write-tech-core");
    expect(nix).toContain("write-tech-readme");
    expect(nix).toContain("write-tech-commit-message");
    expect(nix).not.toContain("write-tech-blog-post");
    expect(existsSync("src/identities/avatars/barbara.png")).toBe(true);
  });

  it("requires a source-MR comment and forbids merging the feature MR", () => {
    expect(prompt).toContain("kit:layer:persona-documenter");
    expect(prompt).toContain("leave **one** note on the **source** merged MR");
    expect(prompt).toContain("Do not merge the feature MR");
    expect(prompt).toContain("@kit-documenter revert");
  });
});
