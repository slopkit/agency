import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

describe("integration CI rules", () => {
  const ci = readFileSync(".gitlab-ci.yml", "utf8");

  it("gates both integration jobs on non-doc path changes", () => {
    expect(ci).toContain("changes: &integration_changes");
    expect(ci).toContain("changes: *integration_changes");
  });

  it("keeps heavy jobs off scheduled pipelines", () => {
    const matches =
      ci.match(
        /\$CI_COMMIT_BRANCH == \$CI_DEFAULT_BRANCH && \$CI_PIPELINE_SOURCE != "schedule"/g,
      ) ?? [];
    // test-node, publish-agents, test-integration-main, kit:ensure-identities.
    expect(matches.length).toBeGreaterThanOrEqual(4);
  });

  it("lists code paths but not docs/spec paths", () => {
    const start = ci.indexOf("changes: &integration_changes");
    const end = ci.indexOf("changes: *integration_changes");
    const list = ci.slice(start, end);
    expect(list).toContain("src/**/*");
    expect(list).toContain("relay/**/*");
    expect(list).toContain(".gitlab-ci.yml");
    expect(list).not.toContain("docs/**/*");
    expect(list).not.toContain(".slopkit/**/*");
    expect(list).not.toContain("*.md");
  });
});
