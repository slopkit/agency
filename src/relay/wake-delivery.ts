/**
 * Which dispatched wakes owe the MR a visible reply, and which do not.
 *
 * Origin and expectation are different axes. `AgentWork.mode` says *who* sent
 * the wake (`agent` for a note or label transition, `split` / `epic-split` for
 * the scaffolder's own fan-out) — it is the origin marker the delivered turn
 * carries. Whether the wake expects a reply is
 * a separate question: a human note expects one, a wipe does not, and a
 * merge-time dispatch does not reply on the merged MR at all (its consumer MRs
 * are opened by the same run).
 *
 * Both facts ride the delivered payload, so a presenter or projection can tell
 * a machine wake from a person's question without guessing from the prompt.
 */

/** Payload field marking who sent a wake. Mirrors `AgentWork.mode`. */
export const WAKE_ORIGIN_KEY = "wakeOrigin";

/** Payload field marking whether this wake owes the MR a visible reply. */
export const WAKE_EXPECTS_REPLY_KEY = "wakeExpectsReply";

/** Roles whose mention dispatches are conversation-scoped, not MR-scoped. */
const CONVERSATION_ROLES = new Set(["steward", "operator", "indexer"]);

/** Whether a role's mention dispatch reaches a conversation-scoped session. */
export function isConversationRole(role: string): boolean {
  return CONVERSATION_ROLES.has(role);
}

/** Every dispatched wake is machine-originated; `agent` is the default. */
export function wakeOrigin(work: { mode?: string }): string {
  return work.mode ?? "agent";
}

/**
 * Whether `work` should leave an MR note when its reply never arrives.
 *
 * Excluded: the scaffolder's split / epic-split fan-out (its consumer is
 * another MR), the wipe (it deletes sessions and never prompts), and the
 * steward / operator mentions (they reply through their own session, and the MR
 * context reaches them by `-R`). The documenter is no longer excluded: it now
 * works on the MR in front of it and owes that MR a reply.
 */
export function wakeExpectsReply(work: {
  role: string;
  mode?: string;
}): boolean {
  if (CONVERSATION_ROLES.has(work.role)) return false;
  if (work.mode === "wipe" || work.mode === "split" || work.mode === "epic-split") {
    return false;
  }
  return true;
}

/**
 * Whether a missing reply for this wake is worth an MR note. The note names the
 * role and the reason, so a wake with no MR to name (split, epic-split,
 * document) must never post one.
 */
export function shouldNotifyMissingReply(work: {
  role: string;
  mode?: string;
}): boolean {
  return wakeOrigin(work) === "agent" && wakeExpectsReply(work);
}

/** The scaffolder's merge-time fan-out: it reports on the MRs it opens, not this one. */
const FAN_OUT_MODES = new Set(["split", "epic-split"]);

/**
 * The MR-facing sentence for a wake that reached no run: one builder, so the
 * nightly report can recognise it instead of guessing.
 *
 * Recognition matches a prefix of this text (see `isDispatchFailureNote`),
 * because everything after the colon is runtime text.
 */
export function dispatchFailureNote(role: string, detail: string): string {
  return `Dispatch to ${role} failed: ${detail}`;
}

/**
 * The fixed head of `dispatchFailureNote`, with the role matched as a token.
 *
 * A role is letters and hyphens (`developer`, `janitor`); the detail that
 * follows the colon is the runtime's own words and may be redacted, truncated
 * or empty, so only the head and the role that names the wake are matched.
 */
const DISPATCH_FAILURE_HEAD = /^Dispatch to [a-z][a-z-]* failed: /;

/**
 * Whether a note body is the relay's dispatch-failure sentence rather than work
 * somebody did.
 *
 * The author of that note is not evidence: the poster falls back to the
 * documenter token and then the bot token when a role's PAT is absent, so the
 * same sentence can be authored as the very role whose wake it reports. A
 * reader asking "did this role run?" has to exclude the sentence by body, and
 * `role` narrows it to the wake that names that role when a caller wants that.
 */
export function isDispatchFailureNote(
  body: string | null | undefined,
  role?: string,
): boolean {
  const text = (body ?? "").trimStart();
  if (!DISPATCH_FAILURE_HEAD.test(text)) return false;
  if (role === undefined) return true;
  return text.startsWith(dispatchFailureNote(role, ""));
}

/**
 * Whether a dispatch that **reached no run** is worth a note on the MR.
 *
 * Delivery and "owes a reply" are two facts. A split / epic-split owes the
 * merged MR no answer — its consumers are the MRs it opens — but a split the
 * runtime refused leaves nothing behind at all, so the refusal belongs on the
 * MR the merge came from. Only the refused path asks this: the silent-wake
 * detector keeps using `shouldNotifyMissingReply`, so a split that was
 * delivered and then stayed quiet still writes nothing.
 *
 * A fan-out wake with no source MR has nowhere to write, so it is not a note.
 */
export function notesRefusedDispatch(work: {
  role: string;
  mode?: string;
  mrIid?: number;
}): boolean {
  if (work.mode !== undefined && FAN_OUT_MODES.has(work.mode)) {
    return (work.mrIid ?? 0) > 0;
  }
  return shouldNotifyMissingReply(work);
}

/** The two marker fields as they appear on a delivered trigger payload. */
export function wakeMarker(work: {
  role: string;
  mode?: string;
}): Record<string, unknown> {
  return {
    [WAKE_ORIGIN_KEY]: wakeOrigin(work),
    [WAKE_EXPECTS_REPLY_KEY]: wakeExpectsReply(work),
  };
}
