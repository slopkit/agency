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
