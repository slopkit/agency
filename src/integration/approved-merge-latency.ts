/**
 * Which approved merge requests nobody is merging.
 *
 * The stranded-merge lanes (`.slopkit/specs/steward-stranded-merge-lanes`) end
 * with an MR sitting at `status::approved` or `status::deploy-approved` and no
 * step left to merge it: the owner cannot merge any more, the developer session
 * is gone, and nothing in the tree notices. This module is the notice. It is
 * pure — the caller supplies what GitLab said and the clock — so every rule
 * below is a unit test rather than a live query.
 */
import { roleFromLabels } from "../agents/identities.ts";
import { type AgentRole, KIT, STATUS } from "../gitlab/labels.ts";
import { waitsOnAPerson } from "./unstarted-lanes.ts";

export type ApprovedMr = {
  iid: number;
  labels: string[];
  /**
   * GitLab's `draft` flag from the same listing.
   *
   * A draft cannot be merged whoever writes next, so it is a merge the author
   * has not finished rather than a lane a wake can end. Omitted by callers that
   * do not read it: absent is "not a draft", the state before this existed.
   */
  draft?: boolean;
  detailedMergeStatus: string | null;
  /**
   * GitLab's `has_conflicts` from a *listing*. It lags: `!59` reports
   * `detailedMergeStatus: "conflict"` with `hasConflicts: false`, because the
   * listing does not recompute the merge ref. True here still forces
   * `conflict` (an MR that does say so is definitely conflicted); false proves
   * nothing, which is why `detailedMergeStatus` is consulted too.
   */
  hasConflicts: boolean;
  /**
   * Status of the MR's most recent pipeline, or null when it has none.
   *
   * `checking` is only a real, moving state while GitLab is recomputing; a
   * host that never did recompute (no push, no merge attempt) reports it
   * forever. The live instance has had an MR stuck on `checking` for eight
   * days with a failed pipeline, so the pipeline result outranks the string.
   * Omitted by callers that do not read pipelines — then nothing changes.
   */
  latestPipelineStatus?: string | null;
  /**
   * When the MR reached its current approval status; null when unknown.
   *
   * A host that exposes no label-event history reports null, and so does an
   * approval that arrived some other way (a human labelling by hand before the
   * event API existed). Such an MR is still counted, at age 0: a status label
   * with no recorded transition is the stranded case this report exists for,
   * not an exemption from it.
   */
  approvedAt: string | null;
};

/** `conflict` and `pipeline` are the two the merge endpoint refuses on. */
export type StalledReason = "conflict" | "checking" | "blocked" | "pipeline";

export type StalledMerge = {
  iid: number;
  statusLabel: string;
  reason: StalledReason;
  /** Whole hours since the approval status was set; 0 when unknown. */
  ageHours: number;
};

/**
 * A work label says what the MR is; a status label says who owes the next move.
 *
 * Every `kit::*` kind except `kit::preview`, which marks a docs MR's
 * environment rather than a work item. Exported because the report script
 * filters candidates with the same list before it asks for approval times or
 * pipelines, and a second copy would drift the first time somebody adds a
 * `kit::` label.
 */
export const WORK_LABELS: readonly string[] = [
  KIT.docs,
  KIT.task,
  KIT.epic,
  KIT.spec,
  KIT.protector,
  KIT.refactor,
];

/** Both states are post-deploy-approval, so both are waiting on a merge. */
export const APPROVAL_LABELS: readonly string[] = [
  STATUS.approved,
  STATUS.deployApproved,
];

/**
 * The merge statuses where an approved MR is *not* waiting on a merge.
 *
 * Everything else is skipped: `mergeable` (it can merge this second),
 * `not_approved`, `draft`, `ci_must_pass` (the pipeline is green and only the
 * merge is missing — that is a merge button nobody pressed, not a stall), and
 * null (the host did not say). Listing the stalls instead of the negatives
 * keeps a new GitLab status string from silently widening the report.
 */
const STALLED_STATUSES: readonly StalledReason[] = [
  "conflict",
  "checking",
  "blocked",
  "pipeline",
];

function approvalLabel(labels: readonly string[]): string | null {
  return APPROVAL_LABELS.find((label) => labels.includes(label)) ?? null;
}

function isStalledStatus(
  value: string | null,
): value is StalledReason {
  return value !== null &&
    (STALLED_STATUSES as readonly string[]).includes(value);
}

/**
 * Pipeline states that mean the merge is blocked on CI.
 *
 * `failed` and `canceled` are unambiguous. `manual` is deliberate: a manual
 * job under a blocking pipeline is a button nobody has been told to press, and
 * an approved MR waiting on an unplayed manual job is the same stranded lane as
 * a conflict. A human noticing it is the point. `skipped` counts too, because a
 * pipeline that skipped its own jobs left the merge on a dead status.
 *
 * A *successful* pipeline is not a stall: the merge can run, so the MR waits on
 * nobody but its owner, and `detailedMergeStatus` decides that as before.
 */
const FAILED_PIPELINE_STATUSES = new Set([
  "failed",
  "canceled",
  "manual",
  "skipped",
]);

/**
 * The one refusal word a merge reports, from the signals a read produced.
 *
 * The nightly report prints this word in its line and the relay composes it into
 * a wake, from two reads minutes apart, so it is one function rather than two
 * copies that can disagree about precedence.
 *
 * A conflict outranks everything: it is what the merge endpoint reports first,
 * and repairing CI leaves a reader still unable to merge. Either conflict signal
 * counts — the listing's `has_conflicts` flag is documented to lag, so a false
 * proves nothing, while `detailed_merge_status` is authoritative when it says
 * `conflict`. Only then does a failed pipeline outrank the status string, because
 * `checking` freezes when nothing touches the MR and a frozen `checking` hides a
 * dead lane. The answer is one of the four known words or nothing: a host string
 * this module does not know is never returned, so it can never reach a prompt.
 */
export function mergeRefusal(input: {
  hasConflicts?: boolean | null;
  detailedMergeStatus?: string | null;
  latestPipelineStatus?: string | null;
}): StalledReason | null {
  if (input.hasConflicts === true) return "conflict";
  const status = input.detailedMergeStatus ?? null;
  if (status === "conflict") return "conflict";
  if (
    input.latestPipelineStatus &&
    FAILED_PIPELINE_STATUSES.has(input.latestPipelineStatus)
  ) {
    return "pipeline";
  }
  return isStalledStatus(status) ? status : null;
}

/**
 * The status of the MR's newest pipeline, from a list a host may not have sorted.
 *
 * `!246` has an older failed pipeline and a newer one; naming the failure from
 * whatever order the list arrived in would be the same falsehood as hiding the
 * conflict. Pipelines are picked by id, not by position. A list whose entries
 * carry no id cannot be ordered: one entry is unambiguous and answers, several
 * are answered with nothing rather than with a guess.
 */
export function newestPipelineStatus(
  pipelines: readonly { id?: number; status: string }[],
): string | null {
  if (pipelines.length === 0) return null;
  if (pipelines.some((pipeline) => typeof pipeline.id !== "number")) {
    return pipelines.length === 1 ? pipelines[0]!.status : null;
  }
  let newest = pipelines[0]!;
  for (const pipeline of pipelines) {
    if (pipeline.id! > newest.id!) newest = pipeline;
  }
  return newest.status;
}


function stalledReason(mr: ApprovedMr): StalledReason | null {
  return mergeRefusal({
    hasConflicts: mr.hasConflicts,
    detailedMergeStatus: mr.detailedMergeStatus,
    latestPipelineStatus: mr.latestPipelineStatus ?? null,
  });
}

function ageInHours(approvedAt: string | null, now: Date): number {
  if (!approvedAt) return 0;
  const at = Date.parse(approvedAt);
  if (Number.isNaN(at)) return 0;
  const hours = Math.floor((now.getTime() - at) / 3_600_000);
  // A clock skew between GitLab and the runner must not print "-1h".
  return hours > 0 ? hours : 0;
}

/**
 * Filter an open-MR listing down to the approved ones with no merge step left,
 * oldest first so a month-old MR is the first line of the trace.
 *
 * A conflict outranks `detailedMergeStatus`: when GitLab reports the conflict
 * it is why the merge cannot run, and a stale status string must not hide it.
 * A failed pipeline then outranks it too, because `checking` freezes when
 * nothing touches the MR and a frozen `checking` hides a dead merge lane.
 *
 * **`minAgeHours` does not filter an MR with no recorded approval.** Its age is
 * 0 because the evidence is missing, not because it is young — and missing
 * history is what an old, hand-labelled, stranded MR looks like. Treating that
 * 0 as "too young" is how a nightly `--min-age-hours 24` run reports nothing
 * while a conflicted MR sits there. The floor exists to skip MRs approved
 * minutes ago, and those always have an event.
 */
export function stalledApprovedMerges(
  mrs: readonly ApprovedMr[],
  now: Date,
  minAgeHours: number,
): StalledMerge[] {
  const stalled: StalledMerge[] = [];
  for (const mr of mrs) {
    const statusLabel = approvalLabel(mr.labels);
    if (!statusLabel) continue;
    if (!WORK_LABELS.some((label) => mr.labels.includes(label))) continue;
    const reason = stalledReason(mr);
    if (!reason) continue;
    const ageHours = ageInHours(mr.approvedAt, now);
    // Only an MR with a real approval event can be "too young"; see above.
    if (mr.approvedAt && ageHours < minAgeHours) continue;
    stalled.push({ iid: mr.iid, statusLabel, reason, ageHours });
  }
  stalled.sort((a, b) => b.ageHours - a.ageHours || a.iid - b.iid);
  return stalled;
}

/**
 * One waiting period an approved stall hands to the nightly drive.
 *
 * The same four fields the lane question produces — merge request, role, status
 * label, the label's newest `add` — plus the age the night orders by. Both
 * questions feed one list so the plan, the cap and the ledger cannot tell them
 * apart.
 */
export type StalledDrive = {
  iid: number;
  role: AgentRole;
  statusLabel: string;
  clockAt: string;
  ageHours: number;
};

/**
 * The stalls a wake could end: the ones a role owns and a clock can key.
 *
 * A stall is still named in the issue when it fails any of these; it is the
 * drive it loses, because a key built from a guess would be woken every night
 * and never escalated:
 *
 * - a draft cannot be merged whoever writes next;
 * - `human::question` and `status::blocked` are a person holding it on purpose;
 * - the labels must name a role. Today's rule names one for every approval, so
 *   this is the same check the relay makes before it dispatches, kept in one
 *   place: a rule that stopped naming one would not turn this into a nightly
 *   wake the relay refuses;
 * - the clock is the approval label's newest `add`; a history nobody could read
 *   (or no recorded add at all) has no key.
 */
export function stalledDrives(
  mrs: readonly ApprovedMr[],
  stalled: readonly StalledMerge[],
): StalledDrive[] {
  const byIid = new Map(mrs.map((mr) => [mr.iid, mr] as const));
  const drives: StalledDrive[] = [];
  for (const merge of stalled) {
    const mr = byIid.get(merge.iid);
    if (!mr) continue;
    if (mr.draft === true) continue;
    if (waitsOnAPerson(mr.labels)) continue;
    const clockAt = mr.approvedAt;
    if (!clockAt || !Number.isFinite(Date.parse(clockAt))) continue;
    const role = roleFromLabels([...mr.labels]);
    if (role === null) continue;
    drives.push({
      iid: merge.iid,
      role,
      statusLabel: merge.statusLabel,
      clockAt,
      ageHours: merge.ageHours,
    });
  }
  return drives;
}

/**
 * Print one line per stall and a total, and return how many lines were
 * written (the total included). It never exits: the caller decides whether a
 * non-zero count is fatal, so the job's `allow_failure` stays one edit away.
 *
 * The last line is the shape a human greps for, including the clean case —
 * `0 approved merge request(s) with no merge step` is the report saying so.
 */
export function reportStalledMerges(
  stalled: readonly StalledMerge[],
  out: (line: string) => void,
): number {
  let lines = 0;
  for (const merge of stalled) {
    out(
      `stalled !${merge.iid} ${merge.statusLabel} ${merge.reason} ${merge.ageHours}h`,
    );
    lines++;
  }
  out(`${stalled.length} approved merge request(s) with no merge step`);
  return lines + 1;
}
