import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The report is only useful if it runs on a schedule and not on anything else.
 * A missing `KIT_RUN_MAINTENANCE` gate would make every enrolled project's
 * guardian cron run the agency report against itself; a missing `needs: []`
 * would queue a read-only report behind deploy and integration.
 */
describe("stalled-merges CI job", () => {
  const ci = readFileSync(".gitlab-ci.yml", "utf8");
  const start = ci.indexOf("\nstalled-merges:");
  const job = start < 0 ? "" : ci.slice(start, ci.indexOf("\n# ", start + 1));

  it("exists", () => {
    expect(job).not.toBe("");
  });

  it("is schedule-only, gated by KIT_RUN_MAINTENANCE", () => {
    expect(job).toContain(
      'if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_MAINTENANCE == "1"',
    );
    expect(job).toContain("when: always");
    expect(job).toContain("when: never");
  });

  it("waits for nothing and runs the report", () => {
    expect(job).toContain("needs: []");
    expect(job).toContain(
      "node --experimental-strip-types scripts/report-stalled-merges.ts",
    );
    expect(job).toContain("--min-age-hours 24");
    // The lane question's horizon is its own input: a job that passes only the
    // approval flag would silently age every lane by a day.
    expect(job).toContain("--lane-min-age-hours 12");
  });

  it("reads with a token that can list MRs, not one that can write", () => {
    expect(job).toContain("GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN");
    expect(job).not.toContain("GITLAB_CLEANUP_TOKEN");
  });

  it("stays green on findings: the issue is the signal, not the exit code", () => {
    // A red night keeps nothing safe — it teaches people to mute the schedule.
    expect(job).not.toContain("allow_failure");
    const script = readFileSync("scripts/report-stalled-merges.ts", "utf8");
    expect(script).not.toMatch(/return stalled\.length > 0 \? 1 : 0/);
    expect(script).toContain("syncStallIssue");
  });
});
