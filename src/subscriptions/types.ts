/**
 * Subscription types. A subscription is a stored row: this task persists it and
 * exposes the two tools; the relay's routing on top of it is a sibling task.
 */

export type SubscriptionObject = "mr" | "pipeline" | "all";

export type Subscription = {
  ownerSession: string;
  conversationId: string;
  projectId: string;
  projectPath?: string;
  object: SubscriptionObject;
  mrIid?: number;
  ref?: string;
  createdAt: string;
};

/** The subset of a GitLab webhook this task needs. `object_kind` is a string. */
export type SubscriptionEvent = {
  /** "pipeline" | "merge_request" | "push" | "note" | "issue" | … */
  object_kind: string;
  /** Normalized to string by the caller. */
  projectId: string;
  /** Set for merge_request events. */
  mrIid?: number;
  /** Set for pipeline events. */
  ref?: string;
};

/**
 * The unique-key tuple. `mrIid`/`ref` collapse to 0/"" so the DB unique index is
 * flat (a single `UNIQUE (owner_session, project_id, object, mr_iid, ref)`).
 * `\u0000` cannot appear in a GitLab path or ref, so the join is unambiguous.
 */
export function subscriptionKey(
  s: Pick<Subscription, "ownerSession" | "projectId" | "object" | "mrIid" | "ref">,
): string {
  return `${s.ownerSession}\u0000${s.projectId}\u0000${s.object}\u0000${
    s.mrIid ?? 0
  }\u0000${s.ref ?? ""}`;
}
