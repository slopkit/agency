import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("refresh-webhooks CI rules", () => {
  const ci = readFileSync("templates/gitlab-ci/agentic.yml", "utf8");

  it("defines the refresh and schedule-bootstrap jobs", () => {
    expect(ci.indexOf("\nkit:refresh-webhooks:")).toBeGreaterThanOrEqual(0);
    expect(ci.indexOf("\nkit:ensure-webhook-daily:")).toBeGreaterThanOrEqual(0);
  });

  const job = ci.slice(
    ci.indexOf("\nkit:refresh-webhooks:"),
    ci.indexOf("\nkit:ensure-webhook-daily:"),
  );

  it("is schedule-only, gated by KIT_RUN_WEBHOOK_REFRESH, and runs on any Nix runner", () => {
    expect(job).toContain(
      'if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_WEBHOOK_REFRESH == "1"',
    );
    expect(job).toContain("- nix");
    expect(job).not.toContain("k8s");
    expect(job).toContain("when: always");
    expect(job).toContain("when: never");
  });

  it("fails the pipeline when the nightly refresh fails", () => {
    // A refresh that silently stops running is the failure this replaces.
    expect(job).toContain("allow_failure: false");
  });

  it("runs the reconcile script", () => {
    expect(job).toContain(
      'node --experimental-strip-types "$KIT_AGENCY_ROOT/scripts/reconcile-project-hooks.ts"',
    );
  });

  it("keeps kit:ensure-webhook as the manual one-project escape hatch", () => {
    const manual = ci.slice(
      ci.indexOf("\nkit:ensure-webhook:"),
      ci.indexOf("\nkit:ensure-agent-members:"),
    );
    expect(manual).toContain("when: manual");
    expect(manual).toContain("src/cli/ensure-webhook.ts");
  });
});
