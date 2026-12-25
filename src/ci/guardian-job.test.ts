import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("guardian-review CI rules", () => {
  const ci = readFileSync("templates/gitlab-ci/agentic.yml", "utf8");
  const start = ci.indexOf("\nkit:guardian-review:");
  const job = ci.slice(start, ci.indexOf("\n# ", start + 1));

  it("defines the guardian-review job and no schedule bootstrap", () => {
    expect(start).toBeGreaterThanOrEqual(0);
    expect(ci).not.toContain("kit:ensure-guardian-schedule:");
  });

  it("is a manual default-branch job the project opts into, on any Nix runner", () => {
    expect(job).toContain(
      'if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule" && $KIT_DAILY_JOBS =~ /\\bguardian\\b/',
    );
    expect(job).toContain("when: manual");
    expect(job).toContain("needs: []");
    expect(job).toContain("allow_failure: true");
    expect(job).toContain("- nix");
    expect(job).not.toContain("k8s");
    expect(job).not.toContain('$CI_PIPELINE_SOURCE == "schedule" &&');
  });

  it("runs the guardian daily dispatcher", () => {
    expect(job).toContain(
      'node --experimental-strip-types "$KIT_AGENCY_ROOT/src/cli/guardian-daily.ts"',
    );
  });
});
