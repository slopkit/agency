import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("agency layer secrets", () => {
  const nix = readFileSync("layers/agency/default.nix", "utf8");

  it("declares secrets in Nix instead of a secretspec.toml path", () => {
    expect(nix).not.toMatch(/secretspec\s*=/);
    expect(existsSync("layers/agency/secretspec.toml")).toBe(false);
    expect(nix).toContain("GITLAB_TOKEN");
    expect(nix).toContain("FLUE_DATABASE_URL");
    expect(nix).toContain("DEEPSEEK_API_KEY");
    expect(nix).toContain("GITLAB_HOST");
    expect(nix).toContain("KIT_MEMORY_GROUP");
    expect(nix).toContain("OPENAI_API_KEY");
    expect(nix).toContain("ANTHROPIC_API_KEY");
    expect(nix).toMatch(/secret\s*=\s*true/);
  });

  // The real guard is the flake `agency-session-tools` check (binary
  // resolution in a built root); this keeps a dropped tool visible in the
  // package pipeline too, which is what every MR runs.
  it("ships the text tools the agent scripts call", () => {
    for (
      const pkg of [
        "pkgs.gnused",
        "pkgs.gawk",
        "pkgs.diffutils",
        "pkgs.ripgrep",
        "pkgs.glab",
      ]
    ) {
      expect(nix).toContain(pkg);
    }
  });
});
