import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The fast gate is asserted by behaviour rather than YAML shape: which pushes
 * it runs on, what tree it runs on, and what the jobs downstream assume about
 * it. Same prior art as the `stalled-merges` job test — a change that quietly
 * drops one of these is the bug, and a shape assertion cannot say why.
 */

const CI = readFileSync(".gitlab-ci.yml", "utf8");

/** One top-level job block: from its key to the next key at column 0. */
function job(name: string): string {
  const lines = CI.split("\n");
  const start = lines.findIndex((line) => line.startsWith(`${name}:`));
  if (start < 0) return "";
  const end = lines.findIndex((line, index) =>
    index > start && /^[A-Za-z_.][\w.:-]*:/.test(line)
  );
  return lines.slice(start, end < 0 ? undefined : end).join("\n");
}

const FAST = job("test-node");
const DEFAULT_BRANCH_RULE =
  '- if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"';

describe("the fast gate runs on the tree that landed", () => {
  it("is a job with rules", () => {
    expect(FAST).not.toBe("");
    expect(FAST).toContain("rules:");
  });

  it("runs on every non-schedule default-branch push, path list or not", () => {
    const index = FAST.indexOf(DEFAULT_BRANCH_RULE);
    expect(index).toBeGreaterThan(-1);
    // Everything the default-branch rule decides: to the end of the block.
    const rule = FAST.slice(index);
    // A `changes:` here is what let a markdown merge re-test nothing: on a
    // branch pipeline it compares the push with the previous commit on the
    // branch, so the tree that landed is never examined.
    expect(rule).not.toContain("changes:");
    expect(rule).not.toContain("code_changes");
  });

  it("keeps the path gate on merge requests", () => {
    const mergeRequest = FAST.slice(
      FAST.indexOf('$CI_PIPELINE_SOURCE == "merge_request_event"'),
      FAST.indexOf(DEFAULT_BRANCH_RULE),
    );
    expect(mergeRequest).toContain("changes: &code_changes");
    expect(mergeRequest).toContain("src/**/*");
  });

  it("merges its target before it installs anything", () => {
    const merge = FAST.indexOf("scripts/ci-merge-target.sh");
    const install = FAST.indexOf("npm ci");
    const typecheck = FAST.indexOf("npm run check:types");
    expect(merge).toBeGreaterThan(-1);
    expect(install).toBeGreaterThan(merge);
    expect(typecheck).toBeGreaterThan(install);
    // The script arrives from the commits API without the executable bit.
    expect(FAST).toContain("chmod +x scripts/ci-merge-target.sh");
  });
});

describe("the jobs downstream of the fast gate", () => {
  it("still need it optionally, so a skipped gate cannot red the pipeline", () => {
    for (const name of ["deploy", "publish-agents", "test-integration-main", "deploy_review"]) {
      const block = job(name);
      expect([name, block]).not.toEqual([name, ""]);
      expect([name, block]).toEqual([name, expect.stringContaining("job: test-node")]);
      expect([name, block]).toEqual([name, expect.stringContaining("optional: true")]);
    }
  });

  it("keeps the heavy jobs on their path gates", () => {
    // Only the cheap gate runs unconditionally; a layer or image build on a
    // docs merge has no new input and would publish the previous image again.
    for (const name of ["flake-checks", "publish-agents", "test-integration-main"]) {
      const block = job(name);
      expect([name, block]).toEqual([
        name,
        expect.stringContaining(DEFAULT_BRANCH_RULE),
      ]);
      expect([name, block.slice(block.indexOf(DEFAULT_BRANCH_RULE))]).toEqual([
        name,
        expect.stringContaining("changes: *"),
      ]);
    }
  });
});

describe("the nightly default-branch line", () => {
  const LINE = job("default-branch");

  it("exists and runs the report", () => {
    expect(LINE).not.toBe("");
    expect(LINE).toContain(
      "node --experimental-strip-types scripts/report-default-branch.ts",
    );
  });

  it("runs on the maintenance schedule and nowhere else", () => {
    expect(LINE).toContain(
      'if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_MAINTENANCE == "1"',
    );
    expect(LINE).toContain("when: always");
    expect(LINE).toContain("when: never");
    expect(LINE).toContain("needs: []");
  });

  it("reads as the group token, assigned where the assignment takes effect", () => {
    // A group `GITLAB_TOKEN` outranks a job's `variables:` block, so a line
    // there would say one thing and run another.
    expect(LINE).not.toContain("GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN");
    expect(LINE).toContain(
      'GITLAB_TOKEN="$GITLAB_GROUP_ACCESS_TOKEN" node --experimental-strip-types' +
        " scripts/report-default-branch.ts",
    );
    expect(LINE).not.toContain("KIT_TOKEN_");
    expect(LINE).not.toContain("allow_failure");
  });
});
