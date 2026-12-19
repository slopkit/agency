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
import type { ForgeEvent } from "../forge/events.ts";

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

/**
 * Read a forge event into the subscription event + prompt facts, or null
 * when the kind is not one a subscription can match (push/note/issue/…).
 */
export function subscriptionFacts(
  event: ForgeEvent,
  projectId: string,
): SubscriptionEventFacts | null {
  if (event.kind === "ci") {
    // Payloads do not always carry a top-level actor; fall back to the
    // change's own author so the subscription's bot guard still has one.
    const actor = event.actor?.username ?? event.changeAuthor?.username;
    const ref = event.ref;
    const status = event.status.trim();
    const subscriptionEvent: SubscriptionEvent = {
      object_kind: "pipeline",
      projectId,
      ...(ref ? { ref } : {}),
    };
    return {
      subscriptionEvent,
      object: `pipeline #${event.runId}`,
      status: status || "(unknown)",
      url: event.url || "(unknown)",
      ...(ref ? { ref } : {}),
      ...(actor ? { actor } : {}),
    };
  }
  if (event.kind !== "change") return null;
  const { change } = event;
  const actor = event.actor?.username ?? change.author?.username;
  const mrIid = change.number;
  const action = event.action.trim();
  const ref = change.targetBranch ?? "";
  const subscriptionEvent: SubscriptionEvent = {
    object_kind: "merge_request",
    projectId,
    ...(Number.isFinite(mrIid) && mrIid > 0 ? { mrIid } : {}),
  };
  return {
    subscriptionEvent,
    object: `MR !${mrIid}`,
    status: action || "(unknown)",
    url: change.url || "(unknown)",
    ...(ref ? { ref } : {}),
    ...(actor ? { actor } : {}),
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
