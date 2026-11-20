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
const CONVERSATION_ROLES = new Set(["steward", "operator"]);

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
