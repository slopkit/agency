#!/usr/bin/env node
/**
 * Create (or reconcile) the daily relay webhook refresh pipeline schedule on the
 * current CI project. Idempotent: re-running it reuses the existing schedule and
 * deletes duplicate ones instead of stacking more.
 *
 * Mirrors `ensure-guardian-schedule.ts`; it runs one hour earlier so the two
 * daily crons do not collide.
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
const CRON = "0 5 * * *";
const DESCRIPTION = "Daily relay webhook refresh (kit:refresh-webhooks)";
const REFRESH_VARIABLE = { key: "KIT_RUN_WEBHOOK_REFRESH", value: "1" };
const dryRun = process.argv.includes("--dry-run");

export function webhookSchedulePayload(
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
    description: DESCRIPTION,
    ref,
    cron,
    cron_timezone: "UTC",
    active: true,
    variables: [REFRESH_VARIABLE],
  };
}

export type ScheduleRef = { id: number; description?: string | null };

/**
 * Reconcile an existing schedule list: keep the first refresh schedule and
 * report the rest as duplicates to delete.
 */
export function selectWebhookSchedules(
  schedules: ScheduleRef[],
  description = DESCRIPTION,
): { keep: ScheduleRef | null; extras: ScheduleRef[] } {
  const matching = schedules.filter((s) => s.description === description);
  return { keep: matching[0] ?? null, extras: matching.slice(1) };
}

async function main() {
  if (!TOKEN) throw new Error("GITLAB_TOKEN required");
  if (!PROJECT) throw new Error("CI_PROJECT_ID required");
  const payload = webhookSchedulePayload();
  const base = `${API}/projects/${encodeURIComponent(PROJECT)}/pipeline_schedules`;
  const auth = { "PRIVATE-TOKEN": TOKEN };

  if (dryRun) {
    console.log("would ensure schedule", payload);
    return;
  }

  const listRes = await fetch(`${base}?per_page=100`, { headers: auth });
  if (!listRes.ok) {
    throw new Error(`list schedules: ${listRes.status} ${await listRes.text()}`);
  }
  const schedules = await listRes.json() as ScheduleRef[];
  const { keep, extras } = selectWebhookSchedules(schedules);

  for (const extra of extras) {
    const res = await fetch(`${base}/${extra.id}`, {
      method: "DELETE",
      headers: auth,
    });
    if (!res.ok && res.status !== 404) {
      throw new Error(
        `delete duplicate schedule ${extra.id}: ${res.status} ${await res.text()}`,
      );
    }
    console.log(`deleted duplicate webhook schedule id=${extra.id}`);
  }

  if (!keep) {
    const res = await fetch(base, {
      method: "POST",
      headers: { ...auth, "Content-Type": "application/json" },
      body: JSON.stringify(payload),
    });
    if (res.status !== 201) {
      throw new Error(`create schedule: ${res.status} ${await res.text()}`);
    }
    const created = await res.json() as { id: number };
    console.log(`created webhook schedule id=${created.id}`);
    return;
  }

  // Existing schedule: make sure the gate variable is present (an older
  // bootstrap run could have created the cron without it, so the gated job
  // never fired).
  const varRes = await fetch(`${base}/${keep.id}/variables`, {
    method: "POST",
    headers: { ...auth, "Content-Type": "application/json" },
    body: JSON.stringify({ ...REFRESH_VARIABLE, variable_type: "env_var" }),
  });
  if (!varRes.ok && varRes.status !== 400) {
    throw new Error(
      `set ${REFRESH_VARIABLE.key}: ${varRes.status} ${await varRes.text()}`,
    );
  }
  console.log(`webhook schedule id=${keep.id} present (vars ensured)`);
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
