/**
 * The merge request label-update event's handler: the ignored-check for an
 * update that touches no kit, status or human-question label, GitHub's
 * per-label settled-label read and coalescing through the shared label-wake
 * gate, the own-working-state skip for a machine actor, the answered-question
 * wake and the state-tailored messages.
 */
import { roleFromLabels } from "../../src/agents/identities.ts";
import { resolveDispatchRoles } from "../../src/dispatch/resolve-roles.ts";
import { errorMessage } from "../../src/errors.ts";
import type { ChangeEvent } from "../../src/forge/events.ts";
import {
  HUMAN,
  STATUS,
  type MrStatus,
  parseMrStatus,
} from "../../src/gitlab/labels.ts";
import { stateWakeMessage } from "../../src/relay/docs-step-message.ts";
import { touchesKitOrStatus } from "../../src/relay/gitlab-payload.ts";
import { isMachineActor } from "../../src/tenants/identities.ts";
import { sleep } from "../../src/util/timeout.ts";
import { defaultReadMr } from "../env-deps.ts";
import type { AgentHandleResult } from "../webhook.ts";
import { logChangeEntry, missingRuntime, type RunWork } from "./shared.ts";
import type { ReadMrFn } from "../../src/relay/types.ts";
import type { UpdateDispatchSlice } from "./types.ts";

export type UpdateHandlerInput = UpdateDispatchSlice & { run: RunWork };

export async function handleUpdateEvent(
  event: ChangeEvent,
  ctx: UpdateHandlerInput,
): Promise<AgentHandleResult> {
  const { change } = event;
  const mrIid = change.number;
  const mrId = change.id;
  let labels = change.labels;
  const action = event.action;
  logChangeEntry(ctx, action, mrIid, labels);

  const delta = event.labelDelta;
  const mrState = change.state;
  const answered = delta.removed.includes(HUMAN.question) &&
    mrState !== "merged" && mrState !== "closed";
  const actor = event.actor?.username;
  // The relay clears `human::question` itself when a person replies, so the
  // label-update event it causes must not wake the role a second time: the
  // note path already dispatched it. A person removing the label by hand is
  // a wake of its own — that is how "go ahead" is said without a note.
  const selfCleared = answered &&
    isMachineActor(ctx.connection, { username: actor });
  if (
    !touchesKitOrStatus(delta) && (!answered || selfCleared)
  ) {
    console.log(
      `relay: mr update ignored (no kit/status/human question change) ` +
        `project=${ctx.projectId} mr=!${mrIid}`,
    );
    return null;
  }
  if (!ctx.dispatchDeps) return missingRuntime();
  // GitHub sends one delivery per label. Read the state they settle on and
  // wake once for it; GitLab's one update already carries the whole set.
  if (isPerLabelDelivery(event.hostKind) && ctx.labelWakes) {
    const settled = await settledLabels(ctx, mrIid, labels);
    if (!ctx.labelWakes.admit(`${ctx.projectId}:${mrIid}`, settled)) {
      console.log(
        `relay: mr label update coalesced project=${ctx.projectId} mr=!${mrIid} ` +
          `labels=${settled.join(",") || "(none)"}`,
      );
      return { dispatched: 0 };
    }
    labels = settled;
  }
  // `in-progress` and `testing` are the working states a role writes as
  // its turn starts (the developer and the janitor; the tester). Waking on
  // one hands the role that wrote it a second prompt while it works. A
  // person who sets one still wakes the role.
  const status = parseMrStatus(labels);
  if (
    !answered &&
    status !== null && OWN_WORKING_STATES.has(status) &&
    isMachineActor(ctx.connection, { username: actor })
  ) {
    console.log(
      `relay: mr label update is the role's own ${status} project=${ctx.projectId} ` +
        `mr=!${mrIid} (actor=${actor})`,
    );
    return { dispatched: 0 };
  }
  const roles = resolveDispatchRoles({ labels });
  console.log(
    `relay: mr label update project=${ctx.projectId} mr=!${mrIid} ` +
      `roles=${roles.join(",") || "(none)"} answered=${answered}`,
  );
  if (roles.length === 0) return { dispatched: 0 };
  let n = 0;
  const stateRole = roleFromLabels(labels);
  for (const role of roles) {
    const tailored = role === stateRole
      ? stateWakeMessage(role, labels, mrIid)
      : null;
    await ctx.run({
      projectId: ctx.projectId,
      mrIid,
      mrId,
      role,
      mode: "agent",
      message: tailored ??
        (answered
          ? `MR !${mrIid} human::question cleared — a human answered. Read their reply and continue.`
          : `MR !${mrIid} kit/status labels updated`),
      reason: answered ? "human_question_answered" : "label_update",
    });
    n += 1;
  }
  return { dispatched: n };
}

/**
 * States a role sets on its own MR as its turn starts. A machine account
 * writing one is that role at work, never a reason to wake anyone.
 */
const OWN_WORKING_STATES: ReadonlySet<MrStatus> = new Set([
  STATUS.inProgress,
  STATUS.testing,
]);

/** GitHub's per-label deliveries; GitLab sends one update with every label. */
function isPerLabelDelivery(hostKind: string): boolean {
  return hostKind === "pull_request.labeled" ||
    hostKind === "pull_request.unlabeled";
}

/**
 * The change's labels once the deliveries of one write have landed. The
 * payload's own list is the fallback: a failed read still wakes on what the
 * delivery said.
 */
async function settledLabels(
  ctx: {
    projectId: string;
    apiToken: string;
    env?: NodeJS.ProcessEnv;
    labelSettleMs?: number;
    readMr?: ReadMrFn;
  },
  mrIid: number,
  fallback: string[],
): Promise<string[]> {
  const wait = ctx.labelSettleMs ?? 0;
  if (wait > 0) await sleep(wait);
  try {
    const read = ctx.readMr
      ? await ctx.readMr({ projectId: ctx.projectId, mrIid, token: ctx.apiToken })
      : await defaultReadMr({
        projectId: ctx.projectId,
        mrIid,
        token: ctx.apiToken,
        env: ctx.env,
      });
    return read?.labels ?? fallback;
  } catch (error) {
    console.error(
      `relay: label read failed project=${ctx.projectId} mr=!${mrIid}: ${errorMessage(error)}`,
    );
    return fallback;
  }
}
