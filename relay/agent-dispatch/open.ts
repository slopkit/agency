/**
 * The merge request open event's handler: a bot-* agent that opens an already
 * labelled change wakes every role except the one that acted, and a person's
 * open wakes the state role — or, for a statusless kit change, writes
 * `status::draft` and lets that label delivery do the waking.
 *
 * On GitHub an open with labels also sends a `labeled` delivery per label, in
 * either order with this one; both admit through the one label-wake gate the
 * wiring builds, so whichever comes first wakes the role.
 */
import { roleFromLabels } from "../../src/agents/identities.ts";
import { resolveDispatchRoles } from "../../src/dispatch/resolve-roles.ts";
import type { ChangeEvent } from "../../src/forge/events.ts";
import { KIT, STATUS, parseMrStatus } from "../../src/gitlab/labels.ts";
import { roleOfAccount } from "../../src/tenants/identities.ts";
import type { DispatchDeps } from "../dispatch.ts";
import { defaultWriteMrLabels } from "../env-deps.ts";
import type { AgentHandleResult } from "../webhook.ts";
import { logChangeEntry, missingRuntime, type RunWork } from "./shared.ts";
import type { WriteMrLabelsFn } from "../../src/relay/types.ts";
import type { OpenDispatchSlice } from "./types.ts";

export type OpenHandlerInput = OpenDispatchSlice & { run: RunWork };

export async function handleOpenEvent(
  event: ChangeEvent,
  ctx: OpenHandlerInput,
): Promise<AgentHandleResult> {
  const { change } = event;
  const mrIid = change.number;
  const mrId = change.id;
  const labels = change.labels;
  const action = event.action;
  logChangeEntry(ctx, action, mrIid, labels);

  // A bot-* agent opens an MR already labelled, so no label-update event
  // follows and the lane role would never wake. Dispatch those.
  // The guardian is `bot-guardian`, so kit::protector self-advance flows
  // through this same path — no separate branch.
  const actor = event.actor?.username;
  // On GitHub a pull request opened with labels also sends a `labeled`
  // delivery per label, in either order with this one. Both go through
  // the label-wake gate, so whichever comes first wakes the role.
  if (
    ctx.connection.forge === "github" && ctx.labelWakes &&
    parseMrStatus(labels) &&
    !ctx.labelWakes.admit(`${ctx.projectId}:${mrIid}`, labels)
  ) {
    console.log(
      `relay: mr open coalesced project=${ctx.projectId} mr=!${mrIid} ` +
        `labels=${labels.join(",")}`,
    );
    return { dispatched: 0 };
  }
  // The role the opener acts for, if it is one of ours.
  const actingRole = roleOfAccount(ctx.connection, actor);
  if (!actingRole) {
    return await dispatchHumanOpenedMr(ctx, {
      projectId: ctx.projectId,
      mrIid,
      mrId,
      labels,
      actor,
      run: ctx.run,
    });
  }
  if (!ctx.dispatchDeps) return missingRuntime();
  // The opener already acted; without this a scaffolder-opened draft spec
  // would dispatch the scaffolder onto its own new MR.
  const roles = resolveDispatchRoles({ labels })
    .filter((role) => role !== actingRole);
  console.log(
    `relay: mr open project=${ctx.projectId} mr=!${mrIid} ` +
      `roles=${roles.join(",") || "(none)"} (actor=${actor})`,
  );
  if (roles.length === 0) return { dispatched: 0 };
  let n = 0;
  for (const role of roles) {
    await ctx.run({
      projectId: ctx.projectId,
      mrIid,
      mrId,
      role,
      mode: "agent",
      message: `MR !${mrIid} opened by ${actor}`,
      reason: "mr_opened",
    });
    n += 1;
  }
  return { dispatched: n };
}

/**
 * A human opened an MR that already carries a `kit::*` kind.
 *
 * "Open a task and the planner picks it up" was false: human-opened MRs were
 * deliberately silent, so the opener had to add and remove a label to kick the
 * lane. A human who files work under a kit:: kind has said what they want, so
 * the state role wakes — the same role a label flip would have chosen.
 *
 * When the MR carries no `status::*` label the relay adds `status::draft` and
 * stops: that write arrives as a label-update webhook, which dispatches once.
 * Dispatching here as well would prompt the same session twice.
 */
async function dispatchHumanOpenedMr(
  ctx: {
    apiToken: string;
    dispatchDeps: DispatchDeps | null;
    env?: NodeJS.ProcessEnv;
    writeMrLabels?: WriteMrLabelsFn;
  },
  args: {
    projectId: string;
    mrIid: number;
    mrId: number;
    labels: string[];
    actor: string | undefined;
    run: RunWork;
  },
): Promise<AgentHandleResult> {
  const kind = args.labels.find(
    (label) =>
      label === KIT.spec ||
      label === KIT.epic ||
      label === KIT.task ||
      label === KIT.docs,
  );
  if (!kind) return null;
  if (!ctx.dispatchDeps) return missingRuntime();
  const status = parseMrStatus(args.labels);
  if (!status) {
    if (!ctx.apiToken) return null;
    const next = [...args.labels, STATUS.draft];
    if (ctx.writeMrLabels) {
      await ctx.writeMrLabels({
        projectId: args.projectId,
        mrIid: args.mrIid,
        labels: next,
        token: ctx.apiToken,
      });
    } else {
      await defaultWriteMrLabels({
        projectId: args.projectId,
        mrIid: args.mrIid,
        labels: next,
        token: ctx.apiToken,
        env: ctx.env,
      });
    }
    console.log(
      `relay: mr open by ${args.actor ?? "?"} added ${STATUS.draft} ` +
        `project=${args.projectId} mr=!${args.mrIid}`,
    );
    return { dispatched: 0 };
  }
  const role = roleFromLabels(args.labels);
  if (!role) return { dispatched: 0 };
  await args.run({
    projectId: args.projectId,
    mrIid: args.mrIid,
    mrId: args.mrId,
    role,
    mode: "agent",
    message:
      `MR !${args.mrIid} opened by ${args.actor ?? "a human"} with ${kind} and ${status}`,
    reason: "mr_opened",
  });
  console.log(
    `relay: mr open by human project=${args.projectId} mr=!${args.mrIid} ` +
      `role=${role}`,
  );
  return { dispatched: 1 };
}
