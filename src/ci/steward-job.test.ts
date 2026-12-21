import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const ci = readFileSync(".gitlab-ci.yml", "utf8");

/**
 * One top-level job block: from its key to the next column-0 line. A blank
 * line before the next job must not truncate it — `steward-page` follows
 * `steward-review` that way, and the old slice ran to end of file.
 */
function jobBlock(name: string): string {
  const lines = ci.split("\n");
  const start = lines.findIndex((l) => l === `${name}:`);
  if (start < 0) throw new Error(`job ${name} not found`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((l) => /^[^\s#]/.test(l) || l.startsWith("#"));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

describe("steward-review CI rules", () => {
  const job = jobBlock("steward-review");

  it("is schedule-only, gated by KIT_RUN_MAINTENANCE, and runs on any Nix runner", () => {
    expect(job).toContain(
      'if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_MAINTENANCE == "1"',
    );
    expect(job).toContain("- nix");
    expect(job).not.toContain("k8s");
    expect(job).toContain("when: always");
    expect(job).toContain("when: never");
  });

  it("runs the steward daily dispatcher", () => {
    expect(job).toContain("node --experimental-strip-types src/cli/steward-daily.ts");
  });

  it("names the run in the script block, before the dispatcher", () => {
    const script = job.slice(job.indexOf("script:"), job.indexOf("rules:"));
    expect(script).toContain(
      'echo "steward-daily pipeline=$CI_PIPELINE_ID scheduled_at=$CI_PIPELINE_CREATED_AT"',
    );
    expect(script.indexOf("steward-daily pipeline=")).toBeLessThan(
      script.indexOf("src/cli/steward-daily.ts"),
    );
  });

  it("passes no watch flag, so the entry's own default is the policy", () => {
    expect(job).not.toContain("--watch-s");
  });

  it("keeps no page guard in after_script, which cannot fail the job", () => {
    // The guard is a job of its own now; a copy here would be the check that
    // prints above "Job succeeded".
    expect(job).not.toContain("after_script:");
    expect(job).not.toContain("ERROR: MISSING");
  });
});

describe("steward-page CI rules", () => {
  const job = jobBlock("steward-page");

  it("is a maintenance job that starts without waiting for the review job", () => {
    expect(job).toContain("stage: maintenance");
    expect(job).toContain("needs: []");
    expect(job).toContain("- nix");
    expect(job).not.toContain("k8s");
  });

  it("runs the page guard with an explicit budget", () => {
    expect(job).toContain(
      "node --experimental-strip-types scripts/assert-steward-page.ts",
    );
    expect(job).toContain('--date "$(date -u +%F)"');
    expect(job).toContain("--wait-s 1800");
  });

  it("shares steward-review's schedule rule and nothing else", () => {
    expect(job).toContain(
      'if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_MAINTENANCE == "1"',
    );
    expect(job).toContain("when: always");
    expect(job).toContain("when: never");
    expect(job).toContain("GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN");
  });
});

it("keeps no shell copy of the page guard anywhere in the CI file", () => {
  expect(ci).not.toContain("seq 12");
  expect(ci).not.toContain("ERROR: MISSING");
});
