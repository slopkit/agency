import { existsSync, readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ROLES = [
  "scaffolder",
  "planner",
  "developer",
  "reviewer",
  "tester",
  "documenter",
  "steward",
  "guardian",
] as const;

describe("publish-agents layout", () => {
  const sh = readFileSync("scripts/ci-publish-agents.sh", "utf8");
  const flake = readFileSync("flake.nix", "utf8");
  const roleOutputs = readFileSync("agents/role-outputs.nix", "utf8");

  it("publishes each role from agents/agency-<role> so the image name matches the directory", () => {
    expect(sh).toContain('rig publish "${HOST}/agency-${role}:${TAG}"');
    expect(sh).toContain('"./agents/agency-${role}"');
    expect(sh).not.toContain('"./agents/${role}"');
    expect(flake).toContain("/agency-${role}/flake.nix");
    expect(roleOutputs).toContain("import ./agency-${role}/default.nix");
    for (const role of ROLES) {
      expect(existsSync(`agents/agency-${role}/default.nix`)).toBe(true);
    }
  });

  it("dry-run checks the developer module is on the session root", () => {
    expect(sh).toContain('"./agents/agency-developer#root"');
    expect(sh).toContain(
      ".agent-root/lib/node_modules/@slopkit/agency/src/agents/developer.ts",
    );
  });
});

describe("publish-agents CI rules", () => {
  const ci = readFileSync(".gitlab-ci.yml", "utf8");
  const job = ci.slice(ci.indexOf("\npublish-agents:"), ci.indexOf("\n.test_integration:"));

  it("publishes on the default branch", () => {
    expect(job).toContain('if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH');
  });

  it("dry-runs merge requests only when image inputs change", () => {
    expect(job).toContain('if: $CI_PIPELINE_SOURCE == "merge_request_event"');
    expect(job).toContain("changes:");
    expect(job).toContain("RIG_PUBLISH_DRY_RUN");
    for (const path of [
      "agents/**/*",
      "layers/**/*",
      "src/**/*",
      "package.json",
      "package-lock.json",
      "flue.config.ts",
      "db.ts",
      "scripts/ci-publish-agents.sh",
    ]) {
      expect(job).toContain(path);
    }
    expect(job).not.toContain(".slopkit");
    expect(job).not.toContain("docs/");
  });
});
