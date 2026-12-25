/**
 * The daily roles the relay starts, and when.
 *
 * Each job has a window in UTC, and each project gets its own minute inside it,
 * so a connection with sixty projects does not start sixty sessions in the same
 * tick. The windows sit in DeepSeek's off-peak hours (peak is 01:00–04:00 and
 * 06:00–10:00 UTC on weekdays, when every token costs twice as much): the
 * indexer first, so the guardian and the janitor read a page written the same
 * day, then the documentation sweep once the day's merges settled. A connection
 * may move a job or switch it off (`ForgeConnection.schedule`).
 */
export const DAILY_JOBS = [
  "steward",
  "indexer",
  "guardian",
  "janitor",
  "documenter-sweep",
] as const;
export type DailyJob = (typeof DAILY_JOBS)[number];

export const DEFAULT_WINDOWS: Readonly<Record<DailyJob, string>> = {
  steward: "10:00-10:30",
  indexer: "10:00-11:00",
  guardian: "11:00-13:00",
  janitor: "13:00-15:00",
  "documenter-sweep": "15:00-17:00",
};

/**
 * The manual CI jobs the relay plays for a job on a project whose pipelines
 * carry them (`templates/gitlab-ci/agentic.yml`, and the steward in this
 * repo's own `.gitlab-ci.yml`). A project has them only when its
 * `KIT_DAILY_JOBS` CI/CD variable names the job.
 */
export const CI_JOBS: Readonly<Record<DailyJob, readonly string[]>> = {
  steward: ["steward-review", "steward-page"],
  indexer: ["kit:indexer-review"],
  guardian: ["kit:guardian-review"],
  janitor: ["kit:janitor-review"],
  "documenter-sweep": ["kit:documenter-sweep"],
};

/** A job's window, in minutes after midnight UTC; `end` is exclusive. */
export type SlotWindow = { start: number; end: number };

/** `HH:MM` as minutes after midnight, or null when it is not a time. */
export function slotMinutes(slot: string): number | null {
  const match = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(slot.trim());
  return match ? Number(match[1]) * 60 + Number(match[2]) : null;
}

/**
 * `HH:MM` (one minute, every project at once) or `HH:MM-HH:MM` (spread over
 * the range), or null when it is neither.
 */
export function slotWindow(slot: string): SlotWindow | null {
  const [from, to, ...rest] = slot.split("-");
  if (rest.length) return null;
  const start = slotMinutes(from ?? "");
  if (start === null) return null;
  if (to === undefined) return { start, end: start + 1 };
  const end = slotMinutes(to);
  return end !== null && end > start ? { start, end } : null;
}

/** Each job's window for a connection: its overrides over the defaults. */
export function slotsFor(
  overrides: Partial<Record<DailyJob, string | false>> | undefined,
): Partial<Record<DailyJob, SlotWindow>> {
  const out: Partial<Record<DailyJob, SlotWindow>> = {};
  for (const job of DAILY_JOBS) {
    const wanted = overrides?.[job];
    if (wanted === false) continue;
    const window = slotWindow(wanted ?? DEFAULT_WINDOWS[job]);
    if (window) out[job] = window;
  }
  return out;
}

/** FNV-1a over the key: stable across pods and restarts, no dependency. */
function spread(key: string, size: number): number {
  let hash = 0x811c9dc5;
  for (let i = 0; i < key.length; i += 1) {
    hash ^= key.charCodeAt(i);
    hash = Math.imul(hash, 0x01000193) >>> 0;
  }
  return hash % size;
}

/** The minute of the day a job starts on one project: same every day. */
export function projectSlot(window: SlotWindow, projectId: string, job: DailyJob): number {
  return window.start + spread(`${projectId}:${job}`, window.end - window.start);
}

/** The UTC day of `nowMs`, `YYYY-MM-DD`. */
export function utcDayOf(nowMs: number): string {
  return new Date(nowMs).toISOString().slice(0, 10);
}

function minutesOf(nowMs: number): number {
  const now = new Date(nowMs);
  return now.getUTCHours() * 60 + now.getUTCMinutes();
}

/** Whether any job's window has opened today: a cheap test before listing projects. */
export function anyWindowOpen(
  nowMs: number,
  slots: Partial<Record<DailyJob, SlotWindow>>,
): boolean {
  const minutes = minutesOf(nowMs);
  return DAILY_JOBS.some((job) => {
    const window = slots[job];
    return window !== undefined && window.start <= minutes;
  });
}

/**
 * Jobs whose slot on this project has passed today. A relay that was down at a
 * slot runs the job when it comes back, the same day; the claim keeps it to
 * once a day.
 */
export function dueJobs(
  nowMs: number,
  slots: Partial<Record<DailyJob, SlotWindow>>,
  projectId: string,
): DailyJob[] {
  const minutes = minutesOf(nowMs);
  return DAILY_JOBS.filter((job) => {
    const window = slots[job];
    return window !== undefined && projectSlot(window, projectId, job) <= minutes;
  });
}
