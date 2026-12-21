import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("guardian-review CI rules", () => {
  const ci = readFileSync("templates/gitlab-ci/agentic.yml", "utf8");

  it("defines the guardian-review and schedule-bootstrap jobs", () => {
    expect(ci.indexOf("\nkit:guardian-review:")).toBeGreaterThanOrEqual(0);
    expect(ci.indexOf("\nkit:ensure-guardian-schedule:")).toBeGreaterThanOrEqual(0);
  });

  const job = ci.slice(ci.indexOf("\nkit:guardian-review:"));

  it("is schedule-only, gated by KIT_RUN_GUARDIAN, and runs on any Nix runner", () => {
    expect(job).toContain('if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_GUARDIAN == "1"');
    expect(job).toContain("- nix");
    expect(job).not.toContain("k8s");
    expect(job).toContain("when: always");
    expect(job).toContain("when: never");
  });

  it("runs the guardian daily dispatcher", () => {
    expect(job).toContain(
      'node --experimental-strip-types "$KIT_AGENCY_ROOT/src/cli/guardian-daily.ts"',
    );
  });

  it("ships the schedule bootstrap job", () => {
    expect(ci).toContain("kit:ensure-guardian-schedule:");
  });
});
