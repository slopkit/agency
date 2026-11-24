const DEFAULT_RUNTIME_URL = "https://rig-runtime.slopkit.dev";
const FOOTER_MARKER = "<!-- kit-session -->";

export function agencySessionName(
  projectId: string,
  mrIid: number,
  role: string,
): string {
  if (!Number.isFinite(mrIid) || mrIid <= 0) {
    return `agency-${projectId}-push-${role}`;
  }
  return `agency-${projectId}-${mrIid}-${role}`;
}

export function agencySessionPrefix(projectId: string, mrIid: number): string {
  if (!Number.isFinite(mrIid) || mrIid <= 0) {
    return `agency-${projectId}-push-`;
  }
  return `agency-${projectId}-${mrIid}-`;
}

/**
 * A session name the runtime built, taken apart again.
 *
 * The console groups sessions by MR, so it reads the name this module writes.
 * One parser beside the builders keeps the two directions of that shape in
 * step: a name that `agencySessionName` can produce is one this understands,
 * and a change to the shape cannot land in the writer alone.
 *
 * `"push"` is the direct default-branch slot, not an MR iid.
 */
export type AgencySessionRef = {
  projectId: string;
  mrIid: number | "push";
  role: string;
};

const AGENCY_SESSION_NAME =
  /^agency-(?<project>[^-]+)-(?<iid>\d+|push)-(?<role>[a-z]+)$/;

/** `agency-<projectId>-<iid|push>-<role>`, or null for any other name. */
export function parseAgencySessionName(name: string): AgencySessionRef | null {
  const groups = AGENCY_SESSION_NAME.exec(name)?.groups;
  if (!groups?.project || !groups.iid || !groups.role) return null;
  return {
    projectId: groups.project,
    mrIid: groups.iid === "push" ? "push" : Number(groups.iid),
    role: groups.role,
  };
}

export function agencyStewardSessionName(date: string): string {
  return `agency-steward-${date}`;
}

export function agencyStewardSessionPrefix(): string {
  return "agency-steward-";
}

/**
 * The operator session is conversation-scoped, not MR-scoped (M1 helper only;
 * the session itself is M2). The relay's generic path would build
 * `agency-<projectId>-<iid>-operator` and `flueConversationId` would build
 * `kit-mr-<id>-operator` — neither can be reached, because the operator is not
 * an `AgentRole` and is never label-dispatched.
 */
export function agencyOperatorSessionName(conversationId: string): string {
  return `agency-operator-${conversationId}`;
}

export function agencyOperatorSessionPrefix(): string {
  return "agency-operator-";
}

export function agencyGuardianSessionName(
  projectId: string,
  date: string,
): string {
  return `agency-guardian-${projectId}-${date}`;
}

export function agencyGuardianSessionPrefix(projectId: string): string {
  return `agency-guardian-${projectId}-`;
}

/**
 * One survey session per project per UTC day. The manual trigger and the daily
 * schedule both target it, so a second click prompts the live session instead
 * of paying for another checkout.
 */
export function agencyJanitorSessionName(
  projectId: string,
  date: string,
): string {
  return `agency-janitor-${projectId}-${date}`;
}

export function agencyJanitorSessionPrefix(projectId: string): string {
  return `agency-janitor-${projectId}-`;
}

/**
 * One documentation-sweep session per project per UTC day.
 *
 * The sweep has no MR, so it takes the `push` slot the console parser already
 * understands (`agency-<project>-push-<role>`) rather than inventing a fourth
 * shape. A second run the same day prompts the live session.
 */
export function agencyDocumenterSweepSessionName(
  projectId: string,
  date: string,
): string {
  return `agency-documenter-${projectId}-${date}`;
}

export function agencyDocumenterSweepSessionPrefix(projectId: string): string {
  return `agency-documenter-${projectId}-`;
}

/**
 * A mention reaches the indexer as a conversation, not as an MR session: the
 * work is the page, and the merge request that carried the mention is only its
 * context. Keyed like the operator's, so a second mention on the same MR joins
 * the conversation instead of paying for another checkout.
 */
export function agencyIndexerMentionSessionName(conversationId: string): string {
  return `agency-indexer-${conversationId}`;
}

export function agencyIndexerMentionSessionPrefix(): string {
  return "agency-indexer-";
}

/**
 * One indexer session per project per UTC day. The manual job and the daily
 * schedule target it, so a second run prompts the live session instead of
 * paying for another checkout.
 */
export function agencyIndexerSessionName(
  projectId: string,
  date: string,
): string {
  return `agency-indexer-${projectId}-${date}`;
}

export function agencyIndexerSessionPrefix(projectId: string): string {
  return `agency-indexer-${projectId}-`;
}

export function agencySessionUrl(opts: {
  projectId: string;
  mrIid: number;
  role: string;
  runtimeUrl?: string;
}): string {
  const raw = opts.runtimeUrl ?? process.env.RIG_RUNTIME_URL ??
    DEFAULT_RUNTIME_URL;
  const base = raw.replace(/\/$/, "");
  const name = agencySessionName(opts.projectId, opts.mrIid, opts.role);
  return `${base}/sessions/${encodeURIComponent(name)}`;
}

/** Append a ruled-off Rig session link. Idempotent. */
export function withSessionFooter(body: string, sessionUrl: string): string {
  if (
    body.includes(FOOTER_MARKER) ||
    body.includes(`[Runtime session](${sessionUrl})`)
  ) {
    return body;
  }
  return (
    `${body.trimEnd()}\n\n---\n\n${FOOTER_MARKER}\n` +
    `[Runtime session](${sessionUrl})\n`
  );
}

/**
 * Statuses whose session can take another prompt where it stands. The CLI start
 * (`dispatchOperatorStart`) and the relay start (`startOperatorSession`) share
 * this one set: a second copy would let one path delete a live session the
 * other was about to prompt.
 */
const LIVE_STATUSES: ReadonlySet<string> = new Set([
  "running",
  "idle",
  "creating",
]);

export function isLiveStatus(status: string): boolean {
  return LIVE_STATUSES.has(status);
}

/**
 * Statuses where a dispatched turn may still be producing work: live, minus
 * `idle`.
 *
 * The distinction is the silent-wake detector's (`relay/wake-silence.ts`). A
 * session that goes `idle` after a dispatch ended its turn, so a stream with no
 * entry is a silent wake rather than a slow one; `running` and `creating` mean
 * the turn is in flight, and a long tool call legitimately writes nothing until
 * it returns. Derived from `LIVE_STATUSES` instead of declared again so the two
 * sets cannot drift.
 */
export function isWorkingStatus(status: string): boolean {
  return status !== "idle" && isLiveStatus(status);
}

/**
 * Statuses whose home survives and that the runtime can wake in place: the
 * harness transcript is kept and the next turn continues the same conversation.
 * `failed` is excluded — there is nothing to wake.
 *
 * The operator start (`dispatchOperatorStart`) and the relay's wake path
 * (`resumeIfParked`) share this one rule: one of them treating a parked session
 * as dead while the other resumes it would delete the transcript the other just
 * continued.
 */
export function isResumableStatus(status: string): boolean {
  return status === "stopped" || status === "suspended" ||
    status === "archived";
}
