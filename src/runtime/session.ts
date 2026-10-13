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
