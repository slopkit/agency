/**
 * The sentence a nightly re-drive wakes a role with.
 *
 * A re-drive is not a person's request: there is no comment to answer and no
 * human waiting on the thread. The role is being asked again because its lane
 * stopped with work left on the branch, and it must be told how long the status
 * has been set, since the MR reads exactly as it did the night the work stopped.
 *
 * Kept here, pure and outside the route, so the wording a role acts on is a
 * unit test and not a string built inline in an HTTP handler.
 */

export type RedriveWakeContext = {
  /** `group/project`, so the wake names where it happens like a label wake. */
  projectPath?: string;
  mrIid: number;
  mrTitle?: string;
  mrUrl?: string;
  role: string;
  /** The status label the MR carries, and the night's own label rule's answer. */
  statusLabel: string;
  /** The newest `add` of that label, or null when the history could not be read. */
  clockAt: string | null;
  /** Whole hours between the clock and the run, when the clock is known. */
  waitedHours?: number;
};

function waitedSentence(context: RedriveWakeContext): string {
  if (!context.clockAt) {
    // The label is still named: a role must know what it is being woken for
    // even when the history behind the timestamp could not be read.
    return `\`${context.statusLabel}\` is set, but its label history could not be read this run, so when is unknown.`;
  }
  const hours = context.waitedHours;
  const since = `\`${context.statusLabel}\` has been set since ${context.clockAt}` +
    (hours === undefined ? "" : ` (${hours} h)`);
  return `${since}, and no note from @kit-${context.role} has appeared since.`;
}

/**
 * The prompt a re-driven role wakes with.
 *
 * Names the merge request, the status label, when it was set, and that this is
 * the nightly re-drive rather than a person — the four things the role needs to
 * decide what is left instead of repeating work already on the branch.
 */
export function redriveWakeMessage(context: RedriveWakeContext): string {
  const where = context.projectPath ? ` on ${context.projectPath}` : "";
  const head = context.mrTitle ? `MR !${context.mrIid}: ${context.mrTitle}` : "";
  return [
    `Nightly re-drive of MR !${context.mrIid} for the ${context.role}${where}.`,
    ...(head ? [head] : []),
    ...(context.mrUrl ? [context.mrUrl] : []),
    "",
    waitedSentence(context),
    "The nightly `stalled-merges` report found this lane stopped with no event left to wake it, so it asks once more. No person is waiting on this merge request and nothing in this wake is a human's request.",
    "",
    "Read the merge request, its description and its notes before acting, then finish the handoff: the branch may already carry the work. This wake writes no status label, merges nothing and undrafts nothing — do that yourself when the next step is yours, or ask a person with `mr_ask_human` when it is not.",
  ].join("\n");
}
