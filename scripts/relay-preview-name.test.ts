import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

const name = (slug: string) =>
  execFileSync("bash", ["scripts/relay-preview-name.sh", slug], {
    encoding: "utf8",
    env: { PATH: process.env.PATH ?? "" },
  }).trim();

describe("relay-preview-name.sh", () => {
  it("leaves a short slug alone", () => {
    expect(name("my-branch")).toBe("kit-relay-rev-my-branch");
  });

  it("cuts a long slug at 63 characters like push does", () => {
    const out = name("refactor-daily-dispatch-context-once-and-dead-exports");
    expect(out).toBe(
      "kit-relay-rev-refactor-daily-dispatch-context-once-and-dead-exp",
    );
    expect(out).toHaveLength(63);
  });

  it("drops a trailing '-' left by the cut", () => {
    // "kit-relay-rev-" is 14 characters; the 63rd of this name is a '-'.
    const out = name(`${"a".repeat(48)}-bcd`);
    expect(out).toBe(`kit-relay-rev-${"a".repeat(48)}`);
  });

  it("falls back to CI_COMMIT_REF_SLUG", () => {
    const out = execFileSync("bash", ["scripts/relay-preview-name.sh"], {
      encoding: "utf8",
      env: { PATH: process.env.PATH ?? "", CI_COMMIT_REF_SLUG: "from-env" },
    }).trim();
    expect(out).toBe("kit-relay-rev-from-env");
  });
});

describe("stop_review", () => {
  it("leaves the preview name to push, which applies the 63-character cut", () => {
    const ci = readFileSync(".gitlab-ci.yml", "utf8");
    const start = ci.indexOf("\nstop_review:");
    const job = ci.slice(start, ci.indexOf("\n# ", start + 1));
    expect(job).not.toMatch(/PUSH_APP_NAME[:=]/);
    expect(job).not.toContain("before_script");
  });
});
