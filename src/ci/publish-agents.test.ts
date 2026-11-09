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
  "janitor",
] as const;

describe("publish-agents layout", () => {
  const sh = readFileSync("scripts/ci-publish-agents.sh", "utf8");
  const flake = readFileSync("flake.nix", "utf8");
  const roleOutputs = readFileSync("agents/role-outputs.nix", "utf8");

  it("drives locks, build, and publish through the rig CLI", () => {
    expect(sh).toContain("rig workspace update --input kit --ref");
    expect(sh).toContain("rig agent build agency-developer");
    expect(sh).toContain(
      'rig publish --all "$HOST" --tag latest --tag "$TAG" --system',
    );
    expect(sh).not.toContain("nix flake update");
    expect(sh).not.toContain("nix flake lock");
    expect(flake).toContain("/agency-${role}/flake.nix");
    expect(roleOutputs).toContain("import ./agency-${role}/default.nix");
    for (const role of ROLES) {
      expect(existsSync(`agents/agency-${role}/default.nix`)).toBe(true);
    }
  });

  it("dry-run builds the developer image (materialize + session root)", () => {
    expect(sh).toContain("RIG_PUBLISH_DRY_RUN");
    expect(sh).toContain("rig agent build agency-developer");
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
