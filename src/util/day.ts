/**
 * The UTC day a run belongs to, as `YYYY-MM-DD`.
 *
 * This is a key, not display text. A daily lane's session name is built from it
 * (the cron and the relay's sweep must compute the same name for the same
 * morning, or one morning gets two sessions and two clones), and the knowledge
 * wiki files a run by it (two runs must not write two pages for one day). A
 * lane that formatted its own could pick a different instant or a different
 * zone and split either in two, so the format lives here.
 *
 * `when` accepts a `Date` or a millisecond timestamp because callers hold one
 * or the other; a clock a test injects goes in the same way.
 */
export function utcDay(when: Date | number = Date.now()): string {
  return new Date(when).toISOString().slice(0, 10);
}

/**
 * Whole hours from an ISO timestamp to `now`, never negative.
 *
 * The two nightly reports age the same label history against different
 * horizons (an approved merge waits longer than a lane that never started),
 * and their boundary must not disagree: floor to whole hours, an unreadable
 * timestamp is age zero, and a clock skew between GitLab and the runner must
 * not print "-1h".
 */
export function ageInHours(at: string | null | undefined, now: Date): number {
  if (!at) return 0;
  const time = Date.parse(at);
  if (!Number.isFinite(time)) return 0;
  const hours = Math.floor((now.getTime() - time) / 3_600_000);
  return hours > 0 ? hours : 0;
}
