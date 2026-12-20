import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("janitor-survey CI rules", () => {
  const ci = readFileSync("templates/gitlab-ci/agentic.yml", "utf8");
  const dailyStart = ci.indexOf("\nkit:janitor-review:");
  const manualStart = ci.indexOf("\nkit:janitor-survey:");
  const bootstrapStart = ci.indexOf("\nkit:ensure-janitor-schedule:");
  const daily = ci.slice(dailyStart, manualStart);
  const manual = ci.slice(manualStart, bootstrapStart);

  it("defines the daily, manual, and schedule-bootstrap jobs", () => {
    expect(ci.indexOf("\nkit:janitor-review:")).toBeGreaterThanOrEqual(0);
    expect(ci.indexOf("\nkit:janitor-survey:")).toBeGreaterThanOrEqual(0);
    expect(ci.indexOf("\nkit:ensure-janitor-schedule:")).toBeGreaterThanOrEqual(
      0,
    );
  });

  it("gates the daily job by KIT_RUN_JANITOR and keeps it red on failure", () => {
    expect(daily).toContain(
      'if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_JANITOR == "1"',
    );
    expect(daily).toContain("when: always");
    expect(daily).toContain("when: never");
    expect(daily).toContain("allow_failure: false");
  });

  it("makes the manual survey optional so it cannot block main", () => {
    expect(manual).toContain(
      'if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"',
    );
    expect(manual).toContain("when: manual");
    expect(manual).toContain("allow_failure: true");
    expect(manual).not.toContain("when: always");
  });

  it("runs on any Nix runner and calls the dispatcher", () => {
    for (const job of [daily, manual]) {
      expect(job).toContain("- nix");
      expect(job).not.toContain("k8s");
      expect(job).toContain(
        'node --experimental-strip-types "$KIT_AGENCY_ROOT/src/cli/janitor-survey.ts"',
      );
    }
  });

  it("ships the schedule bootstrap job", () => {
    const bootstrap = ci.slice(bootstrapStart);
    expect(bootstrap).toContain(
      "scripts/ensure-janitor-schedule.ts",
    );
    expect(bootstrap).toContain("when: manual");
    expect(bootstrap).toContain("allow_failure: true");
  });
});
