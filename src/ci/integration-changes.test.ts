import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("integration CI rules", () => {
  const ci = readFileSync(".gitlab-ci.yml", "utf8");

  it("gates test-node and both integration jobs on non-doc path changes", () => {
    expect(ci).toContain("changes: &code_changes");
    expect(ci).toContain("changes: *code_changes");
  });

  it("keeps heavy jobs off scheduled pipelines", () => {
    const matches =
      ci.match(
        /\$CI_COMMIT_BRANCH == \$CI_DEFAULT_BRANCH && \$CI_PIPELINE_SOURCE != "schedule"/g,
      ) ?? [];
    // test-node, publish-agents, test-integration-main, kit:ensure-identities.
    expect(matches.length).toBeGreaterThanOrEqual(4);
  });

  it("does not stand up a review env for docs-only MRs", () => {
    const deploy = ci.slice(ci.indexOf("deploy_review:"), ci.indexOf("stop_review:"));
    expect(deploy).toContain("changes: *code_changes");
    const stop = ci.slice(ci.indexOf("stop_review:"));
    expect(stop).toContain("changes: *code_changes");
  });

  it("lists code paths but not docs/spec paths", () => {
    const start = ci.indexOf("changes: &code_changes");
    // The anchor's own items: the list ends at the next rule in the same
    // job (`- if:` at four spaces), wherever that job's rules go next.
    const end = ci.indexOf("\n    - if: ", start);
    const list = ci.slice(start, end < 0 ? undefined : end);
    expect(list).toContain("src/**/*");
    expect(list).toContain("relay/**/*");
    expect(list).toContain(".gitlab-ci.yml");
    expect(list).not.toContain("docs/**/*");
    expect(list).not.toContain(".slopkit/**/*");
    expect(list).not.toContain("*.md");
  });
});
