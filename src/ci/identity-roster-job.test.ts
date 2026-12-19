import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The roster report is only useful if it runs on this project's maintenance
 * schedule and nowhere else. It must also run as the group token, assigned
 * where the assignment takes effect: a group `GITLAB_TOKEN` outranks a job's
 * `variables:` block, so a line there would say one thing and run another.
 */
describe("identity-roster CI job", () => {
  const ci = readFileSync(".gitlab-ci.yml", "utf8");
  const start = ci.indexOf("\nidentity-roster:");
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
      "node --experimental-strip-types scripts/report-identity-roster.ts",
    );
  });

  it("runs as the group token, assigned on the command line", () => {
    expect(job).not.toContain("GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN");
    expect(job).toContain(
      'GITLAB_TOKEN="$GITLAB_GROUP_ACCESS_TOKEN" node --experimental-strip-types' +
        " scripts/report-identity-roster.ts",
    );
    expect(job).not.toContain("GITLAB_CLEANUP_TOKEN");
    expect(job).not.toContain("KIT_TOKEN_");
  });

  it("stays green on findings: the issue is the signal, not the exit code", () => {
    expect(job).not.toContain("allow_failure");
  });
});
