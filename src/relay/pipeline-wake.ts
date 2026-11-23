/**
 * Pipeline → agent wake rules.
 *
 * A pipeline event reaches the relay for every push, schedule and merge. Only
 * two of those need an agent:
 *
 * - a failure on an MR that is still being implemented (the role that owns
 *   green on its kind), and
 * - a success on an MR that is deploy-approved, because the merge cannot happen
 *   until the pipeline finishes and nothing else would wake the developer for
 *   it.
 *
 * Everything else is noise. The module is pure so the rules are testable
 * without a GitLab or a runtime.
 */
import { KIT, STATUS, parseMrStatus } from "../gitlab/labels.ts";
import { MAX_CONSECUTIVE_CI_FAILURES } from "../gitlab/mr-history.ts";

export type PipelineWakeRole = "developer" | "janitor" | "guardian";

export type PipelineWakeDecision =
  | { wake: false; reason: string }
  | {
      wake: true;
      role: PipelineWakeRole | "documenter";
      reason: "ci_green";
    }
  | {
      wake: true;
      role: PipelineWakeRole;
      reason: "ci_failed" | "ci_failed_cap";
    };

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

/** Statuses where a red pipeline is the kind's problem, not a closed MR's. */
export const WAITING_STATUSES: ReadonlySet<string> = new Set<string>([
  // `ready` is the state a work MR starts in, and the developer does its whole
  // implementation there. It is the case that made this list exist.
  STATUS.ready,
  STATUS.inProgress,
  STATUS.readyForReview,
  STATUS.changesRequested,
  STATUS.approved,
  STATUS.testing,
  STATUS.testingDone,
  STATUS.documented,
  STATUS.deployApproved,
  // Deliberately absent: `draft` is not work under review, and `blocked` is a
  // person's stop — nobody is woken for either.
]);

/**
 * Who owns a green pipeline on this kind of MR.
 *
 * Null for `kit::docs`: the documenter's green wake is the deploy-approved
 * branch below, not the failure lane. The refactor and the protector fix each
 * belong to the role that merges them, the same ownership the merge gate
 * enforces; every other kind is the developer's.
 */
export function greenOwner(labels: string[]): PipelineWakeRole | null {
  if (labels.includes(KIT.docs)) return null;
  if (labels.includes(KIT.refactor)) return "janitor";
  if (labels.includes(KIT.protector)) return "guardian";
  return "developer";
}

export type PipelineDecisionInput = {
  pipelineStatus: string;
  labels: string[];
  mrState: string;
  /** Leading failed pipelines for this MR, newest first. */
  consecutiveFailures: number;
  /** Whether the cap wake was already delivered for this MR. */
  capAlreadyNotified: boolean;
};

export function decidePipelineWake(
  input: PipelineDecisionInput,
): PipelineWakeDecision {
  if (input.mrState !== "opened") {
    return { wake: false, reason: `mr_${input.mrState || "unknown"}` };
  }
  const status = parseMrStatus(input.labels);
  const kind = input.labels.includes(KIT.docs) ? "docs" : "code";

  if (input.pipelineStatus === "failed") {
    const owner = greenOwner(input.labels);
    if (!owner) return { wake: false, reason: "docs_mr" };
    if (!status || !WAITING_STATUSES.has(status)) {
      return { wake: false, reason: "no_implementing_status" };
    }
    if (input.consecutiveFailures >= MAX_CONSECUTIVE_CI_FAILURES) {
      return input.capAlreadyNotified
        ? { wake: false, reason: "ci_failure_cap_notified" }
        : { wake: true, role: owner, reason: "ci_failed_cap" };
    }
    return { wake: true, role: owner, reason: "ci_failed" };
  }

  if (input.pipelineStatus === "success") {
    const deployApproved = input.labels.includes(STATUS.deployApproved);
    const docsApproved = kind === "docs" &&
      (status === STATUS.deployApproved ||
        (status === STATUS.approved && !input.labels.includes(KIT.preview)));
    if (!deployApproved && !docsApproved) {
      return { wake: false, reason: "not_deploy_approved" };
    }
    // The documenter owns kit::docs MRs and is the only role the merge gate
    // accepts for them; waking the developer leaves the MR stuck.
    return {
      wake: true,
      role: kind === "docs" ? "documenter" : "developer",
      reason: "ci_green",
    };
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
  if (decision.role === "guardian") {
    // The guardian's lane has no branch write (`src/tools/acl.ts`), so the
    // push advice below would hand it an instruction it cannot follow.
    return [
      `MR !${mrIid} pipeline failed.`,
      "Read the failing job and the `protector check` result, and say which it is:",
      "a flake, or a violation the fix still has.",
      "A violation that needs a change to this branch is not yours to make:",
      "call `mr_ask_human` with one note.",
    ].join(" ");
  }
  return [
    `MR !${mrIid} pipeline failed.`,
    "Fix it, push, and wait: you will be woken again on the next result.",
    "If the failure is not yours to fix, call `mr_ask_human` with one note.",
  ].join(" ");
}
