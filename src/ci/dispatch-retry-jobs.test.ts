import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";

/**
 * The three daily jobs that dispatch a session retry exit `75` — the handoff
 * saying the runtime was not there — and must not carry a `retry: when` list:
 * GitLab takes one or the other, and a job holding both silently loses the
 * exit-code retry.
 *
 * `kit:refresh-webhooks` is the reverse. It reconciles hooks over the GitLab
 * API and makes no runtime call, so `75` cannot occur there; its `when` list is
 * what covers a dropped runner.
 */
/** One top-level job block: from its key to the next column-0 key. */
function jobBlock(file: string, name: string): string {
  const lines = readFileSync(file, "utf8").split("\n");
  const start = lines.findIndex((line) => line === `${name}:`);
  if (start < 0) throw new Error(`job ${name} not found in ${file}`);
  const rest = lines.slice(start + 1);
  const end = rest.findIndex((line) => /^[A-Za-z_.][\w.:-]*:/.test(line));
  return (end < 0 ? rest : rest.slice(0, end)).join("\n");
}

/** The job's own `retry:` mapping, without the keys that follow it. */
function retryBlock(job: string): string {
  const lines = job.split("\n");
  const start = lines.findIndex((line) => line === "  retry:");
  if (start < 0) return "";
  const body = lines.slice(start + 1);
  const end = body.findIndex((line) => line.trim() !== "" && !/^ {4}/.test(line));
  return (end < 0 ? body : body.slice(0, end)).join("\n");
}

const HANDOFFS = [
  ["templates/gitlab-ci/agentic.yml", "kit:guardian-review"],
  ["templates/gitlab-ci/agentic.yml", "kit:janitor-review"],
  [".gitlab-ci.yml", "steward-review"],
] as const;

describe("the daily handoff jobs", () => {
  it.each(HANDOFFS)("%s %s retries exit 75 twice and has no when list", (file, job) => {
    const retry = retryBlock(jobBlock(file, job));
    expect(retry).toContain("max: 2");
    expect(retry).toContain("exit_codes:");
    expect(retry).toContain("- 75");
    expect(retry).not.toContain("when:");
  });
});

describe("the protector check", () => {
  it("disables the included job and runs nothing in it", () => {
    // The included job's `retry: when` list would merge into a local `retry`
    // here and silently drop the exit-code retry, so this block only turns the
    // component's job off.
    const block = jobBlock(".gitlab-ci.yml", "protector:check").trimEnd();
    expect(block).toBe("  rules:\n    - when: never");
  });

  it("runs the component's script with an exit-code retry for a 502/503 fetch", () => {
    const block = jobBlock(".gitlab-ci.yml", "protector-check");
    const retry = retryBlock(block);
    expect(retry).toContain("max: 2");
    expect(retry).toMatch(/exit_codes:\s*\[2,\s*128\]/);
    expect(retry).not.toContain("when:");
    for (const key of [
      "stage",
      "image",
      "interruptible",
      "coverage",
      "variables",
      "script",
      "artifacts",
    ]) {
      expect(block).toContain(`  ${key}: !reference [protector:check, ${key}]`);
    }
  });

  it("keeps the component's runner tag and every pipeline source it ran on", () => {
    // The rules are copied, not referenced: dropping one would leave that
    // pipeline source with no protector check and no failing test.
    const block = jobBlock(".gitlab-ci.yml", "protector-check");
    expect(block).toMatch(/\n {2}tags:\n {4}- nix\n/);
    for (const rule of [
      '$CI_PIPELINE_SOURCE == "merge_request_event"',
      "$CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH",
      '$CI_PIPELINE_SOURCE == "pipeline"',
      '$CI_PIPELINE_SOURCE == "trigger"',
      '$CI_PIPELINE_SOURCE == "api"',
    ]) {
      expect(block).toContain(`    - if: ${rule}\n`);
    }
  });
});

describe("kit:refresh-webhooks", () => {
  it("keeps its runner retry and gains no exit_codes", () => {
    // It runs `reconcile-project-hooks.ts` and never calls the runtime, so a
    // 75 cannot happen here; dropping the `when` list would be a regression.
    const retry = retryBlock(
      jobBlock("templates/gitlab-ci/agentic.yml", "kit:refresh-webhooks"),
    );
    expect(retry).toContain("max: 2");
    expect(retry).toContain("runner_system_failure");
    expect(retry).toContain("scheduler_failure");
    expect(retry).not.toContain("exit_codes");
  });
});
