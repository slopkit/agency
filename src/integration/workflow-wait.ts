/**
 * Predicates and poll helper for the agency workflow integration test.
 * Keep this module free of GitLab I/O so unit tests stay local; the label
 * vocabulary comes from the one catalog rather than from literals here.
 */
import { agentUsernameForRole } from "../agents/role-username.ts";
import { HUMAN, KIT } from "../gitlab/labels.ts";
import { isStartNote } from "../gitlab/start-note.ts";
import { errorMessage } from "../errors.ts";
import { sleep as defaultSleep } from "../util/timeout.ts";

export type NoteLike = {
  /**
   * GitLab's note id. A wait snapshots it, so a note written before the wait
   * cannot answer it.
   */
  id?: number;
  system?: boolean;
  author?: { username?: string };
  /** The note's markdown. The suite reads an agent's answer back from it. */
  body?: string;
};

/** A note newer than a snapshot, or undefined when it is one we already saw. */
export function noteAfter<T extends NoteLike>(
  note: T | undefined,
  afterId: number,
): T | undefined {
  // `?? 0`, not `?? afterId`: a note with no id never counts as newer.
  return note && (note.id ?? 0) > afterId ? note : undefined;
}

export function isAgentNote(note: NoteLike, role: string): boolean {
  if (note.system) return false;
  return note.author?.username === agentUsernameForRole(role);
}

/**
 * A note from `bot-<role>` that is evidence the role did the work.
 *
 * A start note is not: it is posted before the read that takes minutes, so
 * counting it would satisfy the workflow suite before the role wrote anything,
 * and would answer a "newest note" read with an announcement instead of the
 * report behind it. `isAgentNote` stays the authorship predicate.
 */
export function isAgentReportNote(note: NoteLike, role: string): boolean {
  if (!isAgentNote(note, role)) return false;
  return !isStartNote(note.body ?? "");
}

export type CommitLike = {
  author_name?: string;
  author_email?: string;
  committer_name?: string;
  committer_email?: string;
};

export function commitFromAgentRole(commit: CommitLike, role: string): boolean {
  const user = agentUsernameForRole(role).toLowerCase();
  const fields = [
    commit.author_name,
    commit.author_email,
    commit.committer_name,
    commit.committer_email,
  ];
  return fields.some((value) => (value ?? "").toLowerCase().includes(user));
}

export type MrLike = {
  iid: number;
  labels: string[];
};

export function isSplitChildMr(mr: MrLike, specIid: number): boolean {
  if (mr.iid === specIid) return false;
  return mr.labels.includes(KIT.task) || mr.labels.includes(KIT.epic);
}

/** Prefer a task MR over an epic when the scaffolder opened both. */
export function pickSplitChildMr<T extends MrLike>(
  mrs: T[],
  specIid: number,
): T | null {
  const children = mrs.filter((mr) => isSplitChildMr(mr, specIid));
  return (
    children.find((mr) => mr.labels.includes(KIT.task)) ??
    children[0] ??
    null
  );
}

/**
 * The delivery path a handoff merge request's own labels name.
 *
 * A work-item kind wins over `kit::spec`: a retype can leave the spec label in
 * place for a moment, and taking the split path there approves and merges the
 * merge request the scaffolder just retyped. Only a merge request that still
 * carries `kit::spec` without a work-item kind is a spec to split.
 */
export type DeliveryShape =
  | { kind: "task" }
  | { kind: "epic" }
  | { kind: "split" };

export function deliveryShape(labels: readonly string[]): DeliveryShape | null {
  if (labels.includes(KIT.task)) return { kind: "task" };
  if (labels.includes(KIT.epic)) return { kind: "epic" };
  if (labels.includes(KIT.spec)) return { kind: "split" };
  return null;
}

/**
 * A settled delivery shape: a retyped work item continues on its own merge
 * request, while a split continues through its spec merge request and then the
 * child merge request opened after the merge.
 */
export type SettledDelivery =
  | { kind: "task" }
  | { kind: "epic" }
  | { kind: "split"; child: MrLike | null };

export type SettleDeliveryOptions = {
  /** The split child already opened, if any. */
  splitChild: MrLike | null;
  /** Time since the first read that showed only `kit::spec`. */
  specWaitMs: number;
  /**
   * Grace given to a retype's kind label, which can trail the handoff note,
   * before the spec path is taken.
   */
  graceMs: number;
};

/**
 * Settle a delivery shape from the labels read after the handoff.
 *
 * A retype's kind label can trail the handoff note, so a merge request still
 * on `kit::spec` waits out a bounded grace for the kind label before it is
 * taken as the split path. A split cannot be settled by requiring its child to
 * be open first: the scaffolder opens split children only after the spec
 * merges, so the split path is approve, merge, then wait for the child as
 * before.
 */
export function settleDelivery(
  shape: DeliveryShape | null,
  options: SettleDeliveryOptions,
): SettledDelivery | null {
  if (shape === null) return null;
  if (shape.kind !== "split") return shape;
  if (options.splitChild) return { kind: "split", child: options.splitChild };
  return options.specWaitMs >= options.graceMs
    ? { kind: "split", child: null }
    : null;
}

/**
 * The one job-log line naming the shape taken and the merge request the suite
 * continues on: the retyped merge request itself, or the split child.
 */
export function deliveryShapeLogLine(
  shape: DeliveryShape,
  continuedOnIid: number,
): string {
  const taken = shape.kind === "split" ? "split" : `retyped kit::${shape.kind}`;
  return `delivery shape: ${taken}; continuing on !${continuedOnIid}`;
}

export type NamespaceLike = {
  id: number;
  path: string;
  full_path?: string;
};

/** Exact path or full_path only — never the first search hit. */
export function pickNamespace(
  org: string,
  namespaces: readonly NamespaceLike[],
): NamespaceLike | undefined {
  return namespaces.find((n) => n.full_path === org || n.path === org);
}

export function missingNamespaceMessage(org: string): string {
  return (
    `Namespace ${org} not found. GITLAB_GROUP_ACCESS_TOKEN cannot see group "${org}" ` +
    "(search returned no exact match). Use a group that token can access, or set CLEANUP_GROUP."
  );
}

export function labelsIncludeAny(
  labels: string[],
  wanted: readonly string[],
): boolean {
  const set = new Set(labels);
  return wanted.some((label) => set.has(label));
}

/** The label that makes a merge verdict impossible, not merely slow. */
export const HUMAN_QUESTION_LABEL = HUMAN.question;

export type LabelEventLike = {
  action?: string;
  created_at?: string;
  label?: { name?: string } | null;
  user?: { username?: string } | null;
};

/** A label event applied by a role's own `bot-*` identity. */
export function labelEventFromAgentRole(
  event: LabelEventLike,
  role: string,
): boolean {
  return event.user?.username === agentUsernameForRole(role);
}

/**
 * What was already on the merge request when the scaffolder wait began. A
 * handoff has to be newer than the snapshot, so an earlier turn's report note
 * or label change cannot end a later wait.
 */
export type HandoffSnapshot = {
  /** Highest note id already on the merge request, or 0 when there were none. */
  noteId: number;
  /** Number of label events already on the merge request. */
  labelEventCount: number;
};

/**
 * Did the scaffolder hand off a draft spec?
 *
 * It hands off with its report note (never the start note posted before the
 * read) or by changing a label under its own identity, both newer than the
 * snapshot taken when the wait began. A commit and a session with turns appear
 * before the role has decided the spec's shape, so neither is an input here.
 * The suite's re-kick rewrites status labels under another identity, so it
 * never matches; an unreadable label-event history yields no label evidence
 * and leaves the wait running.
 */
export function scaffolderHandedOff(
  notes: readonly NoteLike[],
  labelEvents: readonly LabelEventLike[] | null,
  snapshot: HandoffSnapshot,
): boolean {
  const report = notes.some((note) =>
    isAgentReportNote(note, "scaffolder") &&
    noteAfter(note, snapshot.noteId) !== undefined
  );
  if (report) return true;
  if (labelEvents === null) return false;
  return labelEvents.slice(snapshot.labelEventCount).some((event) =>
    labelEventFromAgentRole(event, "scaffolder")
  );
}

/**
 * Why a wait for a merge verdict cannot finish, or null when nothing blocks it.
 *
 * The label comes from the MR read the wait already makes. The asker and the
 * time come from the label events, which the caller fetches only when the
 * label is present — an extra request on every poll of every gated stage would
 * be its own defect.
 *
 * `events` is null when that read failed. The finding stands either way: the
 * label is what makes the verdict unreachable, and the asker is only the
 * context around it, so a failed read loses the detail and never the failure.
 *
 * The asker is carried separately as well as named in the message, because a
 * caller may have to decide *whose* question it is: an agent image published
 * before a prompt change can ask what the change removes.
 */
export type QuestionFinding = {
  /** A failing check's detail: the label, the asker, and the time. */
  message: string;
  /** The username that applied the label, when the events named one. */
  asker?: string;
};

export function humanQuestionFinding(
  labels: readonly string[],
  events: readonly LabelEventLike[] | null,
): QuestionFinding | null {
  if (!labels.includes(HUMAN_QUESTION_LABEL)) return null;
  const added = events === null
    ? undefined
    : [...events].reverse().find((event) =>
      event.action === "add" && event.label?.name === HUMAN_QUESTION_LABEL
    );
  if (!added) {
    return {
      message: `${HUMAN_QUESTION_LABEL} is open; the asker is unknown (${
        events === null ? "label events unreadable" : "no add event recorded"
      })`,
    };
  }
  const asker = added.user?.username;
  return {
    message: `${HUMAN_QUESTION_LABEL} was applied by ${
      asker ? `@${asker}` : "an unknown user"
    } at ${
      added.created_at ?? "an unknown time"
    }; a merge verdict cannot land while it is open`,
    ...(asker ? { asker } : {}),
  };
}

/**
 * One read-only branch lookup answer, already classified by its HTTP status:
 * `kind: "not-found"` is the `404` that GitLab's branch cache serves while it
 * lags behind a push; `kind: "error"` is every other failing answer, which
 * waiting cannot change.
 */
export type BranchLookupAnswer =
  | { kind: "present" }
  | { kind: "not-found"; detail: string }
  | { kind: "error"; detail: string };

export type BranchWaitContext = {
  branch: string;
  project: number | string;
};

export type BranchWaitDecision =
  | { verdict: "wait" }
  | { verdict: "present" }
  | { verdict: "fail"; message: string };

/**
 * The branch lookup path for one branch. A branch name with a slash is one
 * path segment of GitLab's route; leaving it unencoded looks up `spec` and
 * answers not-found for a branch that exists.
 */
export function branchLookupPath(
  projectId: number | string,
  branch: string,
): string {
  return `/projects/${projectId}/repository/branches/${
    encodeURIComponent(branch)
  }`;
}

/**
 * Decide what a wait for a pushed branch does with one lookup answer.
 *
 * Only not-found keeps waiting, until the deadline; any other error is the
 * answer itself and fails at once rather than spending the wait budget on
 * something a retry cannot fix. At the deadline the failure names the branch,
 * the project and what GitLab last answered, so a reader can tell a slow cache
 * from a branch that was never created.
 */
export function branchWaitDecision(
  answer: BranchLookupAnswer,
  elapsedMs: number,
  deadlineMs: number,
  context: BranchWaitContext,
): BranchWaitDecision {
  if (answer.kind === "present") return { verdict: "present" };
  if (answer.kind === "error") {
    return {
      verdict: "fail",
      message: `branch ${context.branch} lookup in project ${context.project} failed: ${answer.detail}`,
    };
  }
  if (elapsedMs >= deadlineMs) {
    return {
      verdict: "fail",
      message:
        `branch ${context.branch} not visible in project ${context.project} after ${
          Math.round(elapsedMs / 1000)
        }s: last answer ${answer.detail}`,
    };
  }
  return { verdict: "wait" };
}

export type PollUntilOpts = {
  timeoutMs: number;
  intervalMs: number;
  label: string;
  /**
   * Errors for which wall time does not count toward the timeout. A GitLab
   * outage should not eat the agent's work budget.
   */
  isTransient?: (error: unknown) => boolean;
  /** Cap on excluded outage time; beyond this the timeout applies again. */
  maxTransientMs?: number;
  onTick?: (elapsedMs: number) => Promise<void> | void;
  onError?: (error: unknown, elapsedMs: number) => void;
  /** Called once, just before the deadline throw. Keep it I/O-free here. */
  onTimeout?: (elapsedMs: number) => Promise<void> | void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
};

const DEFAULT_MAX_TRANSIENT_MS = 30 * 60 * 1000;

/**
 * A probe's answer the poll must not retry.
 *
 * Every other throw is a hiccup `pollUntil` retries until the deadline, because
 * a GitLab 500 or a not-yet-visible resource is worth waiting out. A finding is
 * the opposite: waiting cannot change it, and the caller must report it. It
 * ends the poll on the read that saw it — no sleep, no deadline spent — so a
 * guard cannot degrade into the timeout it was added to replace.
 */
export class PollFinding extends Error {
  constructor(message: string) {
    super(message);
    this.name = "PollFinding";
  }
}

export async function pollUntil<T>(
  probe: () => Promise<T | null | undefined>,
  opts: PollUntilOpts,
): Promise<T> {
  const sleep = opts.sleep ?? defaultSleep;
  const now = opts.now ?? Date.now;
  const maxTransientMs = opts.maxTransientMs ?? DEFAULT_MAX_TRANSIENT_MS;
  const start = now();
  let lastError: unknown;
  let outageStart: number | null = null;
  let ignoredMs = 0;

  const effectiveElapsed = (): number => {
    const currentOutage = outageStart == null ? 0 : now() - outageStart;
    if (ignoredMs + currentOutage > maxTransientMs) {
      return now() - start;
    }
    return Math.max(0, now() - start - ignoredMs - currentOutage);
  };

  for (;;) {
    try {
      const value = await probe();
      if (outageStart != null) {
        ignoredMs += now() - outageStart;
        outageStart = null;
      }
      if (value != null) return value;
      lastError = undefined;
    } catch (error) {
      // A finding is the poll's answer, not a hiccup: retrying would only
      // spend the deadline on a question the caller has to report.
      if (error instanceof PollFinding) throw error;
      lastError = error;
      if (opts.isTransient?.(error)) {
        outageStart ??= now();
      } else {
        outageStart = null;
      }
      opts.onError?.(error, effectiveElapsed());
    }
    const elapsed = effectiveElapsed();
    if (elapsed >= opts.timeoutMs) {
      const extra = lastError instanceof Error ? `: ${lastError.message}` : "";
      await opts.onTimeout?.(elapsed);
      throw new Error(`${opts.label} timed out after ${opts.timeoutMs}ms${extra}`);
    }
    await opts.onTick?.(elapsed);
    await sleep(opts.intervalMs);
  }
}

/** GitLab's one refusal that says only that it has not seen the push yet. */
const BRANCH_NOT_SEEN =
  /→ 400: \{"message":\{"source_branch":\["does not exist"\]\}\}$/;

/**
 * Create a merge request from a branch that was just pushed.
 *
 * The create can refuse the branch after the branch lookup reported it, so that
 * lookup is not enough. Only that refusal is tried again; it creates nothing,
 * so there is never a second merge request. Every other error fails at once.
 */
export async function createOnceBranchIsSeen<T>(
  create: () => Promise<T>,
  opts: Pick<
    PollUntilOpts,
    "timeoutMs" | "intervalMs" | "label" | "onError" | "sleep" | "now"
  >,
): Promise<T> {
  return pollUntil(async () => {
    try {
      return await create();
    } catch (error) {
      const message = errorMessage(error);
      if (BRANCH_NOT_SEEN.test(message)) throw error;
      throw new PollFinding(message);
    }
  }, opts);
}
