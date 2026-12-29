/**
 * The note event's handler: a comment, mention or issue summon wakes the
 * roles it names or the change's state names.
 *
 * It owns the write check, the bot drop versus operator request decided by
 * user id, question clearing on a human reply, the previous-note read and role
 * resolution, GitHub lane adoption through the shared label-wake gate, issue
 * summon without a change and the per-role dispatch loop.
 */
import { resolveDispatchRoles } from "../../src/dispatch/resolve-roles.ts";
import { errorMessage } from "../../src/errors.ts";
import type { NoteEvent } from "../../src/forge/events.ts";
import { HUMAN } from "../../src/gitlab/labels.ts";
import {
  ISSUE_LANE_ROLES,
  summonLaneLabels,
} from "../../src/relay/forge-lane.ts";
import {
  isMachineActor,
  noteRoleOf,
  summonedRoles,
} from "../../src/tenants/identities.ts";
import type { ForgeConnection } from "../../src/tenants/types.ts";
import type { DispatchDeps } from "../dispatch.ts";
import {
  defaultReadMr,
  defaultWriteMrLabels,
} from "../env-deps.ts";
import type { AgentHandleResult } from "../webhook.ts";
import { missingRuntime, type RunWork } from "./shared.ts";
import type {
  OpenIssueLaneFn,
  ReadMrFn,
} from "../../src/relay/types.ts";
import type { NoteDispatchSlice } from "./types.ts";

export type NoteHandlerInput = NoteDispatchSlice & {
  projectId: string;
  apiToken: string;
  readMr?: ReadMrFn;
  run: RunWork;
};

export async function handleNoteEvent(
  event: NoteEvent,
  ctx: NoteHandlerInput,
): Promise<AgentHandleResult> {
  const user = event.actor;
  const mr = event.change;
  if (!mr) return await summonOnIssue(event, ctx);
  if (event.note.system) return null;
  if (
    event.authorCanWrite === false &&
    !isMachineActor(ctx.connection, user)
  ) {
    console.log(
      `relay: note ignored project=${ctx.projectId} mr=!${mr.number} ` +
        `user=${user?.username ?? "?"} (no write access)`,
    );
    return null;
  }

  const noteBody = event.note.body.slice(0, 4000);
  // Parsed once: the bot-drop guard and the operator note's role list are the
  // same answer to "which roles does this note name".
  const mentions = summonedRoles(ctx.connection, noteBody);

  // The bot drop stays the default: a machine write never asks for an agent
  // run. One exception — the operator naming a role in a comment is how a
  // person restarts a stopped session without visiting the MR, and the
  // operator's credential is a bot's. The exception is decided by user id
  // (`isOperatorActor`), never by username, and only for a note that names a
  // role other than the operator itself.
  //
  // A bot note that names no role is dropped here, before the runtime check:
  // it dispatches nothing, so a relay with no Rig owes it no error either.
  // A bot note that *does* name a role is a possible operator request, so it
  // reaches the runtime check first — on a relay with no Rig that costs one
  // logged error instead of one `/user` read, which is the cheaper failure.
  const botActor = isMachineActor(ctx.connection, user);
  const operatorRequest = botActor &&
    mentions.some((role) => role !== "operator");
  if (botActor && !operatorRequest) return null;

  // Only a note that can dispatch reaches the runtime check and the identity
  // read, in that order: no Rig means no `/user` call.
  if (!ctx.dispatchDeps) return missingRuntime();

  const operator = operatorRequest
    ? await ctx.isOperatorActor(user)
    : false;
  if (operatorRequest) {
    console.log(
      `relay: note actor verdict project=${ctx.projectId} ` +
        `mr=!${mr.number} user=${user?.username ?? "?"} ` +
        `operator=${operator}`,
    );
  }
  if (botActor && !operator) return null;

  const mrIid = mr.number;
  const mrId = mr.id;
  const labels = mr.labels;
  // A human replying is the answer to an agent's question. Clear the marker
  // before dispatch so the reply that unblocks the agent also unblocks the
  // merge it was refusing; a failed write leaves the note wake intact. An
  // operator note is not an answer: the question stays open and the merge
  // stays refused.
  if (!operator && ctx.apiToken && labels.includes(HUMAN.question)) {
    await clearQuestionOnReply(ctx, mrIid);
  }
  const currentNoteId = event.note.id;
  let previousNoteAuthor: string | null = null;
  let previousNoteBody: string | undefined;
  // An operator request dispatches the roles it names and nothing else, so
  // the previous author is not read for it (it would add a role).
  if (!operator && ctx.apiToken) {
    const previous = await ctx.fetchPrevNote({
      gitlabUrl: ctx.gitlabUrl,
      projectId: ctx.projectId,
      token: ctx.apiToken,
      mrIid,
      currentNoteId,
    });
    previousNoteAuthor = typeof previous === "string"
      ? previous
      : previous?.author ?? null;
    previousNoteBody = typeof previous === "string" ? undefined : previous?.body;
  }
  const roles = operator
    ? resolveDispatchRoles({ labels, mentions, mentionsOnly: true }).filter(
      (role) => role !== "operator",
    )
    : resolveDispatchRoles({
      labels,
      mentions,
      previousRole: noteRoleOf(ctx.connection, {
        author: previousNoteAuthor,
        body: previousNoteBody ?? null,
      }),
      ignoreStateRole: mr.state === "merged" || mr.state === "closed",
    });
  console.log(
    `relay: note project=${ctx.projectId} mr=!${mrIid} ` +
      `user=${user?.username ?? "?"} actor=${operator ? "operator" : "human"} ` +
      `labels=${labels.join(",") || "(none)"} ` +
      `roles=${roles.join(",") || "(none)"} prevAuthor=${previousNoteAuthor ?? "none"}`,
  );
  if (roles.length === 0) {
    console.log(
      `relay: note no roles to dispatch project=${ctx.projectId} mr=!${mrIid}`,
    );
    return { dispatched: 0 };
  }
  // A person summoning a lane role on a change with no status has asked for
  // that step: put the change on the lane first, so the role's status moves
  // have a status to move from. The label deliveries this write causes are
  // the same state, so the gate keeps them from waking the role again.
  // GitHub only: GitLab projects reach the lane through their plan files and
  // CI sync, and a GitLab summon on a plain MR stays a one-off.
  const adopt = !operator && mr.state === "open" && mentions[0] &&
      ctx.connection.forge === "github"
    ? summonLaneLabels(mentions[0], labels)
    : null;
  if (adopt && ctx.apiToken) {
    ctx.labelWakes?.admit(`${ctx.projectId}:${mrIid}`, adopt);
    try {
      await (ctx.writeMrLabels ?? defaultWriteMrLabels)({
        projectId: ctx.projectId,
        mrIid,
        labels: adopt,
        token: ctx.apiToken,
      });
      console.log(
        `relay: note put mr on the lane project=${ctx.projectId} mr=!${mrIid} ` +
          `labels=${adopt.join(",")}`,
      );
    } catch (error) {
      console.error(
        `relay: lane labels failed project=${ctx.projectId} mr=!${mrIid}: ${errorMessage(error)}`,
      );
    }
  }
  const mrTitle = mr.title.trim() || undefined;
  const mrUrl = mr.url;
  const author = user?.username || undefined;
  let n = 0;
  for (const role of roles) {
    await ctx.run({
      projectId: ctx.projectId,
      mrIid,
      mrId,
      role,
      mode: "agent",
      message: noteBody,
      reason: operator ? "operator_note" : "human_note",
      ...(operator ? { requestedByOperator: true } : {}),
      ...(currentNoteId != null ? { noteId: currentNoteId } : {}),
      noteBody,
      ...(author ? { author } : {}),
      ...(mrTitle ? { mrTitle } : {}),
      ...(mrUrl ? { mrUrl } : {}),
    });
    n += 1;
  }
  return { dispatched: n };
}

/**
 * A summon on an issue: open the lane change it asks for (see
 * `openLaneFromIssue`). The change's own open or label deliveries wake the
 * role, so this dispatches nothing itself.
 */
async function summonOnIssue(
  event: NoteEvent,
  ctx: {
    connection: ForgeConnection;
    projectId: string;
    dispatchDeps: DispatchDeps | null;
    defaultBranch?: string;
    openIssueLane?: OpenIssueLaneFn;
  },
): Promise<AgentHandleResult> {
  const issueNumber = event.issueNumber;
  if (!issueNumber || !ctx.openIssueLane || event.note.system) return null;
  if (isMachineActor(ctx.connection, event.actor)) return null;
  const roles = summonedRoles(ctx.connection, event.note.body.slice(0, 4000));
  if (roles.length === 0) return null;
  const who = event.actor?.username ?? "?";
  if (event.authorCanWrite === false) {
    console.log(
      `relay: issue summon ignored project=${ctx.projectId} issue=#${issueNumber} ` +
        `user=${who} (no write access)`,
    );
    return null;
  }
  // A change nobody can work would sit open with a status that promises work.
  if (!ctx.dispatchDeps) return missingRuntime();
  const role = roles.find((r) => ISSUE_LANE_ROLES.includes(r)) ?? roles[0]!;
  const outcome = await ctx.openIssueLane({
    projectId: ctx.projectId,
    issueNumber,
    role,
    defaultBranch: ctx.defaultBranch || "main",
    ...(event.actor?.username ? { actor: event.actor.username } : {}),
  });
  console.log(
    `relay: issue summon project=${ctx.projectId} issue=#${issueNumber} ` +
      `role=${role} user=${who} outcome=${outcome.action}` +
      ("number" in outcome ? ` mr=!${outcome.number}` : ""),
  );
  return { dispatched: 0 };
}

/**
 * Clear `human::question` when a person replies on the MR.
 *
 * The label is the workflow's one "needs a human" marker: `mr_ask_human` adds
 * it and `mr_merge` refuses while it is present. A human reply is the answer, so
 * it goes before the note wake — the agent must be able to continue and merge.
 * Best-effort: the note still dispatches if the write fails, and the agent reads
 * the reply either way.
 */
async function clearQuestionOnReply(
  ctx: {
    projectId: string;
    apiToken: string;
    readMr?: ReadMrFn;
    writeMrLabels?: NoteHandlerInput["writeMrLabels"];
  },
  mrIid: number,
): Promise<void> {
  try {
    const readMr = ctx.readMr ?? defaultReadMr;
    const writeMrLabels = ctx.writeMrLabels ?? defaultWriteMrLabels;
    const mr = await readMr({
      projectId: ctx.projectId,
      mrIid,
      token: ctx.apiToken,
    });
    if (!mr || !mr.labels.includes(HUMAN.question)) return;
    await writeMrLabels({
      projectId: ctx.projectId,
      mrIid,
      labels: mr.labels.filter((label) => label !== HUMAN.question),
      token: ctx.apiToken,
    });
    console.log(
      `relay: human question answered project=${ctx.projectId} mr=!${mrIid}`,
    );
  } catch (error) {
    console.error(
      `relay: human question label not cleared ` +
        `project=${ctx.projectId} mr=!${mrIid} (${errorMessage(error)})`,
    );
  }
}
