import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const CI = readFileSync(".gitlab-ci.yml", "utf8");

/** One top-level block: from its key to the next key at column 0. */
function block(name: string): string {
  const lines = CI.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`${name}:`));
  if (start < 0) return "";
  const end = lines.findIndex((line, index) =>
    index > start && /^[A-Za-z_.][\w.:-]*:/.test(line)
  );
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

/** The `workflow:` rules, split at each `- if:`. */
const RULES = block("workflow").split(/^ {4}- /m).slice(1);

describe("a merge does not drop the publish of the merge before it", () => {
  it("lets a running main pipeline finish when main moves on", () => {
    const main = RULES.find((rule) =>
      rule.startsWith("if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH")
    );
    expect(main).toMatch(/auto_cancel:\n\s+on_new_commit: none/);
  });

  it("still cancels an outdated merge request pipeline", () => {
    const mergeRequest = RULES.find((rule) =>
      rule.startsWith('if: $CI_PIPELINE_SOURCE == "merge_request_event"')
    );
    expect(mergeRequest).toBeDefined();
    expect(mergeRequest).not.toContain("auto_cancel:");
  });

  it("queues both publish jobs on one lock, so overlapping pipelines take turns", () => {
    for (const name of ["publish-agents", "publish-chromium"]) {
      expect(block(name)).toContain("resource_group: kit-publish\n");
    }
  });
});
