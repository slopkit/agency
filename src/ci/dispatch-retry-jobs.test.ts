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

describe("kit:refresh-webhooks", () => {
  it("keeps its runner retry and gains no exit_codes", () => {
    // It runs `reconcile-project-hooks.ts` and never calls the runtime, so a
    // 75 cannot happen here; dropping the `when` list would be a regression.
    const retry = retryBlock(
      jobBlock("templates/gitlab-ci/agentic.yml", "kit:refresh-webhooks"),
    );
    expect(retry).toContain("max: 2");
    expect(retry).toContain("runner_system_failure");
    expect(retry).toContain("stuck_or_timeout_failure");
    expect(retry).not.toContain("exit_codes");
  });
});
