import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("steward-review CI rules", () => {
  const ci = readFileSync(".gitlab-ci.yml", "utf8");
  const job = ci.slice(ci.indexOf("\nsteward-review:"));

  it("is schedule-only and gated by KIT_RUN_STEWARD", () => {
    expect(job).toContain('if: $CI_PIPELINE_SOURCE == "schedule"');
    expect(job).toContain('$KIT_RUN_STEWARD == "1"');
    expect(job).toContain("when: always");
    expect(job).toContain("when: never");
  });

  it("runs the steward daily dispatcher", () => {
    expect(job).toContain("node --experimental-strip-types src/cli/steward-daily.ts");
  });
});
