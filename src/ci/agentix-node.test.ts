import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("agentix Node 26 pin", () => {
  const agencyCi = readFileSync("scripts/ci-agentix-node.sh", "utf8");
  const agentic = readFileSync("templates/gitlab-ci/agentic.yml", "utf8");

  it("loads Node from the flake-locked nixpkgs, not a floating <nixpkgs>", () => {
    for (const yaml of [agencyCi, agentic]) {
      expect(yaml).not.toContain("import <nixpkgs>");
      expect(yaml).toContain("--inputs-from");
      expect(yaml).toContain("nixpkgs#nodejs_26");
    }
  });
});
