/**
 * Flue-free bodies for `session_subscribe` / `session_unsubscribe`.
 *
 * The operator's OpenCode adapters call these with `noStep`; nothing here may
 * import `@flue/runtime` (the guard test walks the import graph).
 *
 * `ownerSession` comes from the session env (`KIT_SESSION_NAME`), never from a
 * tool argument, so a session cannot subscribe another session or clear
 * someone else's rows.
 */
import { errorMessage } from "../../errors.ts";
import {
  conversationIdFromSession,
} from "../../agent-ci/conversation-id.ts";
import {
  createSubscriptionStore,
  type SubscriptionStore,
} from "../../subscriptions/store.ts";
import type { Subscription, SubscriptionObject } from "../../subscriptions/types.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";
import { assertAllowed } from "./acl.ts";

let store: SubscriptionStore | undefined;

/** Test seam: inject a store (an in-memory fake, or one over a temp JSON path). */
export function setSubscriptionStore(next: SubscriptionStore): void {
  store = next;
}

/** Test seam: drop the injected store so the next call builds the real one. */
export function resetSubscriptionStore(): void {
  store = undefined;
}

function storeFor(): SubscriptionStore {
  if (!store) store = createSubscriptionStore();
  return store;
}

function ownerSession(): string | undefined {
  const name = process.env.KIT_SESSION_NAME?.trim();
  return name ? name : undefined;
}

const NO_SESSION =
  "error: no session name in env (KIT_SESSION_NAME): this session was not " +
  "started through an operator entry point";

/** The factual tail of the output: `slopkit/agency pipeline (id 12)`. */
function describeTarget(
  project: string,
  object: SubscriptionObject,
  mrIid?: number,
  ref?: string,
): string {
  let out = `${project} ${object}`;
  if (mrIid !== undefined) out += ` (id ${mrIid})`;
  if (ref !== undefined) out += ` (ref ${ref})`;
  return out;
}

export async function sessionSubscribeTool(
  ctx: ToolContext,
  data: {
    project: string;
    object: SubscriptionObject;
    mrIid?: number;
    ref?: string;
  },
  step: StepRunner,
): Promise<string> {
  assertAllowed(ctx, "session.subscribe");
  const owner = ownerSession();
  if (!owner) return NO_SESSION;
  if (data.object === "all" && (data.mrIid !== undefined || data.ref !== undefined)) {
    return "error: object \"all\" takes no mrIid or ref — it is every MR and pipeline on the project";
  }

  // The canonical conversation id comes from the repo's own mapping, not a
  // hand-rolled prefix strip: `agency-operator-c1` is the Rig session name and
  // `bot-operator-c1` is the conversation/thread id. Deriving one from the
  // other keeps the two spellings in sync for the relay that reads this column.
  let conversationId: string;
  try {
    conversationId = conversationIdFromSession(owner);
  } catch (err) {
    return `error: ${errorMessage(err)}`;
  }

  const target = describeTarget(data.project, data.object, data.mrIid, data.ref);
  const sub: Subscription = {
    ownerSession: owner,
    conversationId,
    projectId: data.project,
    object: data.object,
    createdAt: new Date().toISOString(),
  };
  if (data.mrIid !== undefined) sub.mrIid = data.mrIid;
  if (data.ref !== undefined) sub.ref = data.ref;

  const result = await step.do("session_subscribe", () => storeFor().add(sub));
  if (!result.ok) return `error: ${result.reason}`;
  return result.value.created
    ? `subscribed: ${target}`
    : `already subscribed: ${target}`;
}

export async function sessionUnsubscribeTool(
  ctx: ToolContext,
  data: {
    project?: string;
    object?: SubscriptionObject;
    mrIid?: number;
    ref?: string;
    all?: boolean;
  },
  step: StepRunner,
): Promise<string> {
  assertAllowed(ctx, "session.unsubscribe");
  const owner = ownerSession();
  if (!owner) return NO_SESSION;

  if (data.all) {
    const result = await step.do(
      "session_unsubscribe",
      () => storeFor().removeAll(owner),
    );
    if (!result.ok) return `error: ${result.reason}`;
    return `unsubscribed: ${result.value.removed}`;
  }

  if (!data.project || !data.object) {
    return "error: pass all: true, or a project and an object";
  }
  const key = {
    ownerSession: owner,
    projectId: data.project,
    object: data.object,
    ...(data.mrIid !== undefined ? { mrIid: data.mrIid } : {}),
    ...(data.ref !== undefined ? { ref: data.ref } : {}),
  };
  const result = await step.do("session_unsubscribe", () => storeFor().remove(key));
  if (!result.ok) return `error: ${result.reason}`;
  if (result.value.removed === 0) {
    return `not subscribed: ${
      describeTarget(data.project, data.object, data.mrIid, data.ref)
    }`;
  }
  return `unsubscribed: ${result.value.removed}`;
}
