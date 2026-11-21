/**
 * Pipeline → agent wake rules.
 *
 * A pipeline event reaches the relay for every push, schedule and merge. Only
 * two of those need an agent:
 *
 * - a failure on an MR whose merge owner is still working it (the developer
 *   owns a red code MR; a `kit::docs` MR nobody may merge yet wakes nobody),
 *   and
 * - a success on an MR the merge gate would accept, because the merge cannot
 *   happen until the pipeline finishes and nothing else would wake its owner.
 *
 * Everything else is noise. The module is pure so the rules are testable
 * without a GitLab or a runtime.
 */
import { KIT, STATUS, parseMrStatus } from "../gitlab/labels.ts";
import { MAX_CONSECUTIVE_CI_FAILURES } from "../gitlab/mr-history.ts";

export type PipelineWakeRole = "developer" | "documenter";

export type PipelineWakeDecision =
  | { wake: false; reason: string }
  | { wake: true; role: PipelineWakeRole; reason: "ci_green" }
  | { wake: true; role: PipelineWakeRole; reason: "ci_failed" }
  | { wake: true; role: PipelineWakeRole; reason: "ci_failed_cap" };

/**
 * MR iid named by a pipeline webhook, or null.
 *
 * MR pipelines carry `refs/merge-requests/<iid>/head`. Some GitLab versions
 * also send `merge_request` on the object; the ref is the reliable half, since
 * the API the merge gate reads is the same thing GitLab lists per MR.
 */
export function pipelineMrIid(event: unknown): number | null {
  if (!event || typeof event !== "object") return null;
  const body = event as Record<string, unknown>;
  if (body.object_kind !== "pipeline") return null;
  const fromRef = /^refs\/merge-requests\/(\d+)\/head$/.exec(
    String(body.ref ?? ""),
  );
  if (fromRef) return Number(fromRef[1]);
  const attrs = body.object_attributes as Record<string, unknown> | undefined;
  const mr = (attrs?.merge_request ?? body.merge_request) as
    | { iid?: unknown }
    | undefined;
  const iid = Number(mr?.iid ?? 0);
  return iid > 0 ? iid : null;
}

export function pipelineStatus(event: unknown): string {
  if (!event || typeof event !== "object") return "";
  const attrs = (event as Record<string, unknown>).object_attributes as
    | Record<string, unknown>
    | undefined;
  return String(attrs?.status ?? "");
}

/** Statuses where a red pipeline is the developer's problem, not a closed MR's. */
const IMPLEMENTING = new Set<string>([
  STATUS.inProgress,
  STATUS.readyForReview,
  STATUS.changesRequested,
  STATUS.approved,
  STATUS.testing,
  STATUS.deployApproved,
]);

export type PipelineDecisionInput = {
  pipelineStatus: string;
  labels: string[];
  mrState: string;
  /** Leading failed pipelines for this MR, newest first. */
  consecutiveFailures: number;
  /** Whether the cap wake was already delivered for this MR. */
  capAlreadyNotified: boolean;
};

/**
 * The role that owns this MR's merge once its pipeline settles, or null when
 * nobody may merge it yet.
 *
 * This is the merge gate's own lane: a `kit::docs` MR belongs to the documenter
 * at `status::approved` without `kit::preview`, or at `status::deploy-approved`,
 * and every other MR to the developer at deploy approval. Both pipeline
 * outcomes read this one rule, so a change to the docs merge lane moves the
 * green and the red wake together.
 */
export function mergeOwner(labels: string[]): PipelineWakeRole | null {
  const status = parseMrStatus(labels);
  const docsMerge = labels.includes(KIT.docs) &&
    (status === STATUS.deployApproved ||
      (status === STATUS.approved && !labels.includes(KIT.preview)));
  if (docsMerge) return "documenter";
  return status === STATUS.deployApproved ? "developer" : null;
}

export function decidePipelineWake(
  input: PipelineDecisionInput,
): PipelineWakeDecision {
  if (input.mrState !== "opened") {
    return { wake: false, reason: `mr_${input.mrState || "unknown"}` };
  }
  const status = parseMrStatus(input.labels);
  const kind = input.labels.includes(KIT.docs) ? "docs" : "code";
  const owner = mergeOwner(input.labels);

  if (input.pipelineStatus === "failed") {
    // A docs MR has nothing to implement: a red pipeline is the documenter's
    // errand only once the merge gate would accept the MR, and the note the
    // documenter left waiting on that pipeline is one a note wake cannot make
    // up for — no human has written since.
    if (kind === "docs" && owner !== "documenter") {
      return { wake: false, reason: "docs_not_merge_ready" };
    }
    if (kind === "code" && (!status || !IMPLEMENTING.has(status))) {
      return { wake: false, reason: "no_implementing_status" };
    }
    // A docs MR that got here may be merged by the documenter and nothing else.
    const role: PipelineWakeRole = kind === "docs" ? "documenter" : "developer";
    if (input.consecutiveFailures >= MAX_CONSECUTIVE_CI_FAILURES) {
      return input.capAlreadyNotified
        ? { wake: false, reason: "ci_failure_cap_notified" }
        : { wake: true, role, reason: "ci_failed_cap" };
    }
    return { wake: true, role, reason: "ci_failed" };
  }

  if (input.pipelineStatus === "success") {
    if (!owner) return { wake: false, reason: "not_deploy_approved" };
    return { wake: true, role: owner, reason: "ci_green" };
  }

  return { wake: false, reason: `pipeline_${input.pipelineStatus || "unknown"}` };
}

/** Leading run of failed pipelines, newest first, before any success. */
export function leadingFailures(pipelines: Array<{ status: string }>): number {
  let n = 0;
  for (const pipeline of pipelines) {
    if (pipeline.status !== "failed") break;
    n += 1;
  }
  return n;
}

export function ciWakeMessage(
  decision: PipelineWakeDecision,
  mrIid: number,
): string {
  if (!decision.wake) return "";
  if (decision.reason === "ci_green") {
    return [
      `MR !${mrIid} pipeline is green and the MR is deploy-approved.`,
      "Call `mr_merge` now. If it refuses, say why in one note and stop.",
    ].join(" ");
  }
  if (decision.reason === "ci_failed_cap") {
    return [
      `MR !${mrIid} has failed CI ${MAX_CONSECUTIVE_CI_FAILURES} times in a row without merging.`,
      "Do not attempt another fix. Call `mr_ask_human` with what keeps failing and stop;",
      "a human answer opens a fresh budget.",
    ].join(" ");
  }
  return [
    `MR !${mrIid} pipeline failed.`,
    "Fix it, push, and wait: you will be woken again on the next result.",
    "If the failure is not yours to fix, call `mr_ask_human` with one note.",
  ].join(" ");
}
