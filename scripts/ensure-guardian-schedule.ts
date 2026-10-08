#!/usr/bin/env node
/**
 * Create the daily guardian review pipeline schedule on the current CI project.
 *
 * Env: GITLAB_TOKEN, CI_PROJECT_ID, CI_DEFAULT_BRANCH, GITLAB_HOST
 * Flags: --dry-run
 */
const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = process.env.CI_API_V4_URL || `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_TOKEN ||
  process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
const PROJECT = process.env.CI_PROJECT_ID || "";
const REF = process.env.CI_DEFAULT_BRANCH || "main";
const CRON = "0 6 * * *";
const dryRun = process.argv.includes("--dry-run");

export function guardianSchedulePayload(
  ref = REF,
  cron = CRON,
): {
  description: string;
  ref: string;
  cron: string;
  cron_timezone: string;
  active: boolean;
  variables: { key: string; value: string }[];
} {
  return {
    description: "Daily guardian review (kit:guardian-review)",
    ref,
    cron,
    cron_timezone: "UTC",
    active: true,
    variables: [{ key: "KIT_RUN_GUARDIAN", value: "1" }],
  };
}

async function main() {
  if (!TOKEN) throw new Error("GITLAB_TOKEN required");
  if (!PROJECT) throw new Error("CI_PROJECT_ID required");
  const payload = guardianSchedulePayload();
  if (dryRun) {
    console.log("would create schedule", payload);
    return;
  }
  const res = await fetch(
    `${API}/projects/${encodeURIComponent(PROJECT)}/pipeline_schedules`,
    {
      method: "POST",
      headers: { "PRIVATE-TOKEN": TOKEN, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    },
  );
  const text = await res.text();
  if (res.status !== 201) {
    throw new Error(`create schedule: ${res.status} ${text}`);
  }
  console.log("created guardian schedule");
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
