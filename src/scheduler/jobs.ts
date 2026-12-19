/**
 * The daily roles the relay schedules, and when.
 *
 * The times are the GitLab pipeline schedules' (`scripts/daily-lanes.ts`), in
 * UTC: the indexer first, so the guardian and janitor read a page written the
 * same morning, then the documentation sweep once the day's merges settled. A
 * connection may move a job or switch it off (`ForgeConnection.schedule`).
 */
export const DAILY_JOBS = ["indexer", "guardian", "janitor", "documenter-sweep"] as const;
export type DailyJob = (typeof DAILY_JOBS)[number];

export const DEFAULT_SLOTS: Readonly<Record<DailyJob, string>> = {
  indexer: "05:00",
  guardian: "06:00",
  janitor: "07:00",
  "documenter-sweep": "08:00",
};

/** `HH:MM` as minutes after midnight, or null when it is not a time. */
export function slotMinutes(slot: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(slot.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/** Each job's slot for a connection: its overrides over the defaults. */
export function slotsFor(
  overrides: Partial<Record<DailyJob, string | false>> | undefined,
): Partial<Record<DailyJob, number>> {
  const out: Partial<Record<DailyJob, number>> = {};
  for (const job of DAILY_JOBS) {
    const wanted = overrides?.[job];
    if (wanted === false) continue;
    const minutes = slotMinutes(wanted ?? DEFAULT_SLOTS[job]);
    if (minutes !== null) out[job] = minutes;
  }
  return out;
}

/** The UTC day of `nowMs`, `YYYY-MM-DD`. */
export function utcDayOf(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

/**
 * Jobs whose slot today has passed. A relay that was down at a slot runs the
 * job when it comes back, the same day; the claim keeps it to once a day.
 */
export function dueJobs(
  nowMs: number,
  slots: Partial<Record<DailyJob, number>>,
): DailyJob[] {
  const now = new Date(nowMs);
  const minutes = now.getUTCHours() * 60 + now.getUTCMinutes();
  return DAILY_JOBS.filter((job) => {
    const slot = slots[job];
    return slot !== undefined && slot <= minutes;
  });
}
