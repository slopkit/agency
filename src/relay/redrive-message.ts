/**
 * The sentence a nightly re-drive wakes a role with.
 *
 * A re-drive is not a person's request: there is no comment to answer and no
 * human waiting on the thread. The role is being asked again because its lane
 * stopped with work left on the branch, and it must be told how long the status
 * has been set, since the MR reads exactly as it did the night the work stopped.
 *
 * There are two reasons a lane stops, and they are not the same sentence. A lane
 * nobody was ever asked to work on stopped *before* the role wrote, so "no note
 * from @bot-<role> has appeared since" is true of it. An approved merge that
 * stopped is usually one the role wrote on and then stopped, and that sentence
 * would be false — the documenter's own note is on `!246` while its merge step
 * sat. A stall says what actually stopped: the merge step, and the refusal the
 * relay's own read reports.
 *
 * Kept here, pure and outside the route, so the wording a role acts on is a
 * unit test and not a string built inline in an HTTP handler.
 */
import type { StalledReason } from "../integration/approved-merge-latency.ts";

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
  /**
   * The lane stopped at a merge step, not before the role was ever asked.
   *
   * Set from the labels the route already validated: an approval status is
   * present. It swaps the silence sentence, which is true only of an unasked
   * lane, for the stopped merge step.
   */
  stall?: boolean;
  /**
   * What the relay's own read says refuses the merge, or absent.
   *
   * Recomputed here from the MR read and its newest pipeline, never taken from
   * the request. Absent means this read could not tell — an unreadable field or
   * pipeline list, or a merge that reports nothing blocking — and the wake then
   * names no refusal rather than inventing one.
   */
  refusal?: StalledReason;
};

function since(context: RedriveWakeContext): string {
  if (!context.clockAt) {
    // The label is still named: a role must know what it is being woken for
    // even when the history behind the timestamp could not be read.
    return `\`${context.statusLabel}\` is set, but its label history could not be read this run, so when is unknown`;
  }
  const hours = context.waitedHours;
  const label = `\`${context.statusLabel}\` has been set since ${context.clockAt}`;
  return label + (hours === undefined ? "" : ` (${hours} h)`);
}

function waitedSentence(context: RedriveWakeContext): string {
  const label = since(context);
  if (context.stall) {
    const stopped = context.clockAt
      ? `${label}, and the merge step stopped there.`
      : `${label}. The merge step has stopped.`;
    return context.refusal
      ? `${stopped} The refusal that holds it is \`${context.refusal}\`.`
      : stopped;
  }
  if (!context.clockAt) return `${label}.`;
  return `${label}, and no note from @bot-${context.role} has appeared since.`;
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
