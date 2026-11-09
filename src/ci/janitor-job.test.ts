import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("janitor-survey CI rules", () => {
  const ci = readFileSync("templates/gitlab-ci/agentic.yml", "utf8");
  const job = ci.slice(ci.indexOf("\nkit:janitor-survey:"));

  it("defines the survey and schedule-bootstrap jobs", () => {
    expect(ci.indexOf("\nkit:janitor-survey:")).toBeGreaterThanOrEqual(0);
    expect(ci.indexOf("\nkit:ensure-janitor-schedule:")).toBeGreaterThanOrEqual(
      0,
    );
  });

  it("supports all three triggers: schedule, manual, and mention side", () => {
    // The mention path is the relay's generic @kit-janitor dispatch, so the CI
    // side is the schedule + manual pair.
    expect(job).toContain(
      'if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_JANITOR == "1"',
    );
    expect(job).toContain(
      'if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"',
    );
    expect(job).toContain("when: manual");
    expect(job).toContain("when: always");
  });

  it("runs on the always-on agentix runner and calls the dispatcher", () => {
    expect(job).toContain("k8s");
    expect(job).toContain(
      'node --experimental-strip-types "$KIT_AGENCY_ROOT/src/cli/janitor-survey.ts"',
    );
  });

  it("ships the schedule bootstrap job", () => {
    const bootstrap = ci.slice(ci.indexOf("\nkit:ensure-janitor-schedule:"));
    expect(bootstrap).toContain(
      "scripts/ensure-janitor-schedule.ts",
    );
    expect(bootstrap).toContain("when: manual");
  });
});
