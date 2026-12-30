import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("janitor CI rules", () => {
  const ci = readFileSync("templates/gitlab-ci/agentic.yml", "utf8");
  const dailyStart = ci.indexOf("\nkit:janitor-review:");
  const manualStart = ci.indexOf("\nkit:janitor-survey:");
  const daily = ci.slice(dailyStart, manualStart);
  const manual = ci.slice(manualStart, ci.indexOf("\n# ", manualStart + 1));

  it("defines the daily and the manual job, and no schedule bootstrap", () => {
    expect(dailyStart).toBeGreaterThanOrEqual(0);
    expect(manualStart).toBeGreaterThan(dailyStart);
    expect(ci).not.toContain("kit:ensure-janitor-schedule:");
  });

  it("makes the daily job manual where KIT_DAILY_JOBS names the janitor", () => {
    expect(daily).toContain("$KIT_DAILY_JOBS =~ /\\bjanitor\\b/");
    expect(daily).toContain("when: manual");
    expect(daily).toContain("needs: []");
    expect(daily).toContain("allow_failure: true");
    expect(daily).not.toContain("when: always");
  });

  it("makes the manual survey optional so it cannot block main", () => {
    expect(manual).toContain(
      'if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"',
    );
    expect(manual).toContain("when: manual");
    expect(manual).toContain("allow_failure: true");
    expect(manual).not.toContain("when: always");
  });

  it("surveys again only from the manual job", () => {
    expect(manual).toContain('janitor-survey.ts" --again');
    expect(daily).not.toContain('janitor-survey.ts" --again');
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
});
