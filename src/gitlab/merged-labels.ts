/**
 * What a merge does to an MR's labels.
 *
 * `status::*` and an open `human::question` describe a state an MR can be in
 * only while it is open, so a merge takes them with it. Two doors reach a
 * merged MR — the `mr_merge` tool and the relay's console-merge webhook — and
 * both call this module, so the rule and its read-filter-write order are one
 * edit.
 *
 * Not exported from `package.json`: this is an internal rule, reachable by the
 * two callers in this repository, not a name a consumer should depend on.
 */
import { withoutLiveWorkLabels } from "./labels.ts";

/**
 * The two GitLab calls the rule needs, in the caller's own transport: the tool
 * talks to its client, the relay to the reads and writes it already injects.
 */
export type MergedMrLabels = {
  /** The MR's current labels, or `null` when it is not there to read. */
  read: () => Promise<readonly string[] | null>;
  write: (labels: string[]) => Promise<void>;
};

/** What a clear could not do. Empty when both the re-read and the write worked. */
export type LiveWorkLabelClear = {
  /**
   * The re-read failed. With a `fallback`, the caller's list was written
   * instead, so the labels were still cleared; without one, the MR keeps them.
   */
  readError?: unknown;
  /** Writing the filtered list failed; the MR keeps its labels. */
  writeError?: unknown;
};

/**
 * A merged MR carries no live-work label: strip `status::*` and an open
 * `human::question` from an MR whose merge this call just performed or
 * announced.
 *
 * Read, filter, write. The list read before the merge is stale — the merge
 * webhook lands mid-step and strips the same labels — so the re-read is the
 * live list, and writing back the list the merge gate judged could resurrect a
 * status the other door already removed.
 *
 * Neither failure throws. The merge this describes already happened, and a
 * label write must never turn it into a failed tool call or a lost delivery.
 * The caller reports what it could not do in its own words.
 *
 * A failed *read* is only quiet when the caller passes a `fallback` — the list
 * it saw a moment before the merge, which is written with the same markers
 * removed. Without one, the MR keeps its status and the nightly stall report
 * is the alarm.
 */
export async function clearLiveWorkLabelsAfterMerge(
  mr: MergedMrLabels,
  fallback: readonly string[] | null = null,
): Promise<LiveWorkLabelClear> {
  const clear: LiveWorkLabelClear = {};
  let current: readonly string[];
  try {
    const labels = await mr.read();
    if (!labels) return clear;
    current = labels;
  } catch (error) {
    clear.readError = error;
    if (!fallback) return clear;
    current = fallback;
  }
  const labels = withoutLiveWorkLabels(current);
  // Nothing removed means no write; on the fallback path that also means an
  // empty pre-merge list never blanks the merged MR's labels.
  if (labels.length === current.length) return clear;
  try {
    await mr.write(labels);
  } catch (writeError) {
    clear.writeError = writeError;
  }
  return clear;
}
