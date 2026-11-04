import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("steward-review CI rules", () => {
  const ci = readFileSync(".gitlab-ci.yml", "utf8");
  const job = ci.slice(ci.indexOf("\nsteward-review:"));

  it("is schedule-only, gated by KIT_RUN_MAINTENANCE, and runs on agentix", () => {
    expect(job).toContain('if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_MAINTENANCE == "1"');
    expect(job).toContain("k8s");
    expect(job).toContain("when: always");
    expect(job).toContain("when: never");
  });

  it("runs the steward daily dispatcher", () => {
    expect(job).toContain("node --experimental-strip-types src/cli/steward-daily.ts");
  });

  it("names the run in the script block, before the dispatcher", () => {
    // In `script`, not `after_script`: the line has to be readable before the
    // run's own guard fires.
    const script = job.slice(job.indexOf("script:"), job.indexOf("after_script:"));
    expect(script).toContain(
      'echo "steward-daily pipeline=$CI_PIPELINE_ID scheduled_at=$CI_PIPELINE_CREATED_AT"',
    );
    expect(script.indexOf("steward-daily pipeline=")).toBeLessThan(
      script.indexOf("src/cli/steward-daily.ts"),
    );
  });

  it("waits up to three minutes for today's page before calling it missing", () => {
    const after = job.slice(job.indexOf("after_script:"));
    expect(after).toContain("seq 12");
    expect(after).toContain("sleep 15");
    // The wait must not turn an empty curl into an unset-variable exit.
    expect(after).toContain('CODE="${CODE:-000}"');
    expect(after).toContain("ERROR: MISSING $P (slopkit/kit-memory answered $CODE)");
  });
});
