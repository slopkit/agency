import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ROLES = [
  "scaffolder",
  "planner",
  "developer",
  "reviewer",
  "tester",
  "documenter",
] as const;

describe("publish-agents layout", () => {
  const sh = readFileSync("scripts/ci-publish-agents.sh", "utf8");
  const flake = readFileSync("flake.nix", "utf8");
  const roleOutputs = readFileSync("agents/role-outputs.nix", "utf8");

  it("pushes each role from agents/agency-<role> so the image name matches the directory", () => {
    expect(sh).toContain('rig push "${HOST}/agency-${role}:${TAG}"');
    expect(sh).toContain('"./agents/agency-${role}"');
    expect(sh).not.toContain('"./agents/${role}"');
    expect(flake).toContain("/agency-${role}/flake.nix");
    expect(roleOutputs).toContain("import ./agency-${role}/default.nix");
    for (const role of ROLES) {
      expect(existsSync(`agents/agency-${role}/default.nix`)).toBe(true);
    }
  });
});
