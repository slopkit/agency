/**
 * Subscription routing for the relay: a `pipeline` (or `merge_request`) event
 * whose project/object matches a stored operator subscription prompts the
 * operator's conversation session with one short factual line.
 *
 * The relay handlers own the HTTP and the ack; everything here is pure so it can
 * be asserted without a Rig runtime or Postgres (see `relay/server.test.ts`).
 */
import type { Subscription, SubscriptionEvent } from "../subscriptions/types.ts";
import { matchSubscription } from "../subscriptions/match.ts";

/** Facts the prompt block prints, already pulled off the webhook payload. */
export type SubscriptionEventFacts = {
  subscriptionEvent: SubscriptionEvent;
  /** `pipeline #1234` or `MR !12`. */
  object: string;
  /** `failed`, `success`, `opened`, `merged`, … */
  status: string;
  url: string;
  ref?: string;
  /** GitLab actor, used for the bot guard by the caller. */
  actor?: string;
};

function recordOf(value: unknown): Record<string, unknown> | undefined {
  return value && typeof value === "object"
    ? value as Record<string, unknown>
    : undefined;
}

/**
 * Read a webhook payload into the subscription event + prompt facts, or null
 * when the kind is not one a subscription can match (push/note/issue/…).
 */
export function subscriptionFacts(
  event: Record<string, unknown>,
  projectId: string,
): SubscriptionEventFacts | null {
  const kind = String(event.object_kind ?? "");
  if (kind !== "pipeline" && kind !== "merge_request") return null;
  const attrs = recordOf(event.object_attributes);
  if (!attrs) return null;
  // MR payloads do not always carry a top-level `user`; fall back to the MR's
  // own author so the subscription's bot guard still has an actor to check.
  const actor = recordOf(event.user)?.username ??
    recordOf(recordOf(event.merge_request)?.author)?.username;
  const actorName = typeof actor === "string" && actor ? actor : undefined;

  if (kind === "pipeline") {
    const pipelineId = Number(attrs.pipeline_id ?? attrs.id ?? 0);
    const ref = String(event.ref ?? attrs.ref ?? "").trim();
    const url = String(attrs.url ?? "").trim();
    const status = String(attrs.status ?? "").trim();
    const subscriptionEvent: SubscriptionEvent = {
      object_kind: "pipeline",
      projectId,
      ...(ref ? { ref } : {}),
    };
    return {
      subscriptionEvent,
      object: `pipeline #${pipelineId}`,
      status: status || "(unknown)",
      url: url || "(unknown)",
      ...(ref ? { ref } : {}),
      ...(actorName ? { actor: actorName } : {}),
    };
  }

  const mrIid = Number(attrs.iid ?? 0);
  const action = String(attrs.action ?? "").trim();
  const mr = recordOf(event.merge_request);
  // The URL lives on the top-level `merge_request` object; `target_branch` on
  // the attributes, exactly as the agent MR branch reads them.
  const url = String(
    attrs.url ?? mr?.web_url ?? mr?.url ?? attrs.web_url ?? "",
  ).trim();
  const ref = String(attrs.target_branch ?? "").trim();
  const subscriptionEvent: SubscriptionEvent = {
    object_kind: "merge_request",
    projectId,
    ...(Number.isFinite(mrIid) && mrIid > 0 ? { mrIid } : {}),
  };
  return {
    subscriptionEvent,
    object: `MR !${mrIid}`,
    status: action || "(unknown)",
    url: url || "(unknown)",
    ...(ref ? { ref } : {}),
    ...(actorName ? { actor: actorName } : {}),
  };
}

/** The subscriptions matching an event — one indexed read, filtered in memory. */
export function matchingSubscriptions(
  subscriptions: Subscription[],
  event: SubscriptionEvent,
): Subscription[] {
  return subscriptions.filter((sub) => matchSubscription(sub, event));
}

/**
 * The operator prompt block. Fixed shape: a missing value prints `(unknown)`
 * rather than dropping a line, so the operator never has to guess which of the
 * fields an event carried.
 */
export function buildSubscriptionPrompt(opts: {
  projectPath?: string;
  projectId: string;
  object: string;
  status: string;
  url: string;
  ref?: string;
}): string {
  const project = opts.projectPath
    ? `${opts.projectPath} (${opts.projectId})`
    : `(${opts.projectId || "unknown"})`;
  const lines = [
    "Subscribed event:",
    `Project: ${project}`,
    `Object: ${opts.object}`,
    `Status: ${opts.status}`,
    `URL: ${opts.url}`,
    `Ref: ${opts.ref || "(unknown)"}`,
    "You are subscribed to this object. Decide whether to act; you may ignore it.",
  ];
  return lines.join("\n");
}
