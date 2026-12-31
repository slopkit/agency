import { isMachineUsername, roleFromLabels } from "../agents/identities.ts";
import { agentUsernameForRole } from "../agents/role-username.ts";
import {
  isHumanLabel,
  isKitLabel,
  isStatusLabel,
  parseMrStatus,
} from "../gitlab/labels.ts";
import { byCreatedAt } from "../gitlab/mr-context-rows.ts";
import type {
  LabelEventWithUser,
  MrCommit,
  MrNote,
  MrSnapshot,
} from "../gitlab/mr-context-rows.ts";
import { isStartNote } from "../gitlab/start-note.ts";
import { markedRole } from "../forge/note-role.ts";
import { isDispatchFailureNote } from "../relay/wake-delivery.ts";

/**
 * Who is a machine and which role an account or a note speaks for.
 *
 * The default is SlopKit's own GitLab: `bot-<role>` users and the machine-name
 * rule. A relay serving another connection passes that connection's answers
 * (`preflightIdentities` in `src/tenants/identities.ts`), where one account
 * may act for every role and the note's role marker says which.
 */
export type PreflightIdentities = {
  isMachine(user?: { username?: string; bot?: boolean } | null): boolean;
  /** The role an account acts for, or null for a person or a shared account. */
  accountRole(username?: string | null): string | null;
  /** The role a note was written as, or null when no role wrote it. */
  noteRole(note: { author?: string | null; body?: string | null }): string | null;
};

export const DEFAULT_PREFLIGHT_IDENTITIES: PreflightIdentities = {
  isMachine: (user) => isBotUser(user),
  accountRole: (username) => {
    const match = /^bot-([a-z0-9-]+)$/i.exec(username ?? "");
    return match ? (match[1] as string).toLowerCase() : null;
  },
  noteRole(note) {
    const byAuthor = DEFAULT_PREFLIGHT_IDENTITIES.accountRole(note.author);
    if (byAuthor) return byAuthor;
    return isBotUser({ username: note.author ?? undefined })
      ? markedRole(note.body)
      : null;
  },
};

/**
 * Preflight for agent runs — skip re-entry loops and build MR context
 * for the agent prompt when a run (or re-run) proceeds.
 *
 * Latch on the latest `bot-{role}` MR note, not historical `kit:agent:*` CI jobs.
 *
 * This module decides and never reads: the four shapes arrive as arguments
 * (`LabelEventWithUser`, `MrSnapshot`, `MrNote`, `MrCommit`), the reader lives
 * in `../gitlab/mr-context.ts`, and the one place that knows the wake's
 * patience is `./wake-context.ts`. A change to the decision therefore never
 * sits beside a page size or a retry rule.
 */

export type PreflightInput = {
  role: string;
  labelEvents: LabelEventWithUser[];
  mr: MrSnapshot;
  notes: MrNote[];
  commits: MrCommit[];
  baseMessage: string;
  /**
   * The operator named this role on the MR, so the run is explicit.
   *
   * Every way the latch unlocks today is a human write or a peer handoff, and
   * the operator's writes are all bot writes. Without this flag an operator
   * mention that arrives after the role has already posted would resolve a
   * wake and then skip it — the exact case the mention exists for.
   */
  requestedByOperator?: boolean;
  /**
   * The wake carries a pipeline result, not a note or a label.
   *
   * A pipeline result is a new fact even when this role has posted since the
   * last label change — the role's own "merging once the pipeline is green" is
   * exactly what follows a pipeline wait, so the latch would swallow the very
   * result it promised to act on. The skip rule therefore does not apply. The
   * loop stays bounded by GitLab sending one webhook per status transition and
   * by the relay's consecutive-failure cap; the prompt is still the one built
   * here, with the MR snapshot, notes and commits.
   */
  pipelineResult?: boolean;
  /** Who is a machine and which role wrote what; SlopKit's rules by default. */
  identities?: PreflightIdentities;
  /**
   * The nightly re-drive asked for this run, for this waiting period.
   *
   * The third way the latch unlocks, beside a human write and the operator's
   * mention: the relay sends it after the job found the role's own last note and
   * no human write since, which is exactly the case the latch exists to skip. It
   * carries the status label and its clock, so the prompt can say what the wait
   * is instead of claiming a human changed something.
   */
  redrive?: RedrivePreflight;
  /**
   * A dependency wake: a listed blocker merged, or closed without merging.
   *
   * A latch unlock beside a human write, the operator's mention, a pipeline
   * result and the nightly re-drive: the waiting planner already
   * posted its waiting comment on the dependent task and the blocker's merge or
   * close writes nothing there, so the latch would swallow the wake it is for.
   * It carries which event sent it, because a close is not an unblock and must
   * not be worded as one.
   */
  dependencyWake?: DependencyWake;
  now?: Date;
};

/** What the re-drive tells the preflight about the waiting period. */
export type RedrivePreflight = {
  statusLabel: string;
  /** Null when the label history could not be read this run. */
  clockAt: string | null;
};

/** A dependency wake's trigger: a blocker merge, or a close without merging. */
export type DependencyWake = {
  kind: "merged" | "closed";
  blockerIid: number;
};

export type PreflightDecision =
  | { skip: true; reason: string }
  | {
    skip: false;
    message: string;
    priorSuccessAt: string | null;
    /** The MR's source branch, so the clone need not read the MR again. */
    sourceBranch?: string;
  };

const MR_NOTES_PROMPT_MAX = 50;

export function isBotUser(
  user?: { username?: string; bot?: boolean } | null,
): boolean {
  if (!user) return false;
  return user.bot === true || isMachineUsername(user.username);
}

/**
 * Label changes that mean a human wants another agent pass.
 *
 * `human::*` is here because it records a human decision: the relay clears
 * `human::question` after a person replies (with its own bot token), and a
 * person may remove it by hand. Either one should unlock the agent.
 */
export function isAgentRelevantLabel(label: string): boolean {
  return isStatusLabel(label) || isKitLabel(label) || isHumanLabel(label);
}

/**
 * Latest non-system note from this role's bot-* identity that is neither a
 * start note nor the relay's own dispatch-failure note.
 *
 * This is the skip rule's anchor, and it has to be the newest *real* note: a
 * run that announced and then died leaves a start note behind, and anchoring on
 * it would put the anchor after the human request that run was serving — so the
 * retry a person is waiting for would be skipped. The announcement path writes
 * the marker, never the model, so this cannot be forgotten.
 *
 * The relay posts "Dispatch to <role> failed" as that very role. Counting it
 * would latch the role out of the next wake because the last one never arrived.
 */
export function lastSuccessfulAgentNote(
  notes: MrNote[],
  role: string,
  identities: PreflightIdentities = DEFAULT_PREFLIGHT_IDENTITIES,
): MrNote | null {
  const hits = notes.filter((n) =>
    !n.system &&
    (n.body || "").trim() &&
    !isStartNote(n.body) &&
    !isDispatchFailureNote(n.body) &&
    identities.noteRole(n) === role &&
    n.createdAt
  );
  return byCreatedAt(hits, "newest")[0] ?? null;
}

export function humanLabelChangeAfter(
  events: LabelEventWithUser[],
  afterIso: string,
  identities: PreflightIdentities = DEFAULT_PREFLIGHT_IDENTITIES,
): LabelEventWithUser | null {
  const sorted = byCreatedAt(events, "oldest");
  for (const event of sorted) {
    if (event.createdAt <= afterIso) continue;
    if (event.action !== "add" && event.action !== "remove") continue;
    if (!isAgentRelevantLabel(event.label)) continue;
    // `human::*` is the durable record of a human decision. The relay clears
    // `human::question` with its own bot token once a person replies, so the
    // actor here is `kit-relay` even though a human said yes. A bot
    // status/kit change still does not unlock.
    if (identities.isMachine(event.user) && !isHumanLabel(event.label)) continue;
    return event;
  }
  return null;
}

/** Non-system note from a human after a timestamp (unlocks agent re-run). */
export function humanNoteAfter(
  notes: MrNote[],
  afterIso: string,
  identities: PreflightIdentities = DEFAULT_PREFLIGHT_IDENTITIES,
): MrNote | null {
  const sorted = byCreatedAt(notes, "oldest");
  for (const note of sorted) {
    if (note.system) continue;
    if (note.createdAt <= afterIso) continue;
    if (identities.isMachine({ username: note.author })) continue;
    if (!(note.body || "").trim()) continue;
    return note;
  }
  return null;
}

/** Replay status::* add/remove events up to `atIso` (inclusive). */
export function statusAt(
  events: LabelEventWithUser[],
  atIso: string,
): string | null {
  const sorted = byCreatedAt(events, "oldest");
  let status: string | null = null;
  for (const event of sorted) {
    if (event.createdAt > atIso) break;
    if (!isStatusLabel(event.label)) continue;
    if (event.action === "add") status = event.label;
    else if (event.action === "remove" && event.label === status) {
      status = null;
    }
  }
  return status;
}

/**
 * Another actor advanced status after this role posted, and the MR now
 * maps back to this role (tester → developer merge, reviewer changes-requested).
 * Same-status bot noise and this role's own transitions do not unlock.
 */
export function peerStatusHandoffAfter(
  events: LabelEventWithUser[],
  afterIso: string,
  role: string,
  currentLabels: string[],
  identities: PreflightIdentities = DEFAULT_PREFLIGHT_IDENTITIES,
): LabelEventWithUser | null {
  if (roleFromLabels(currentLabels) !== role) return null;
  const currentStatus = parseMrStatus(currentLabels);
  const previousStatus = statusAt(events, afterIso);
  if (!currentStatus || !previousStatus || currentStatus === previousStatus) {
    return null;
  }
  const sorted = byCreatedAt(events, "oldest");
  for (const event of sorted) {
    if (event.createdAt <= afterIso) continue;
    if (event.action !== "add") continue;
    if (event.label !== currentStatus) continue;
    if (identities.accountRole(event.user?.username) === role) continue;
    return event;
  }
  return null;
}

export function decidePreflight(input: PreflightInput): PreflightDecision {
  const identities = input.identities ?? DEFAULT_PREFLIGHT_IDENTITIES;
  const prior = lastSuccessfulAgentNote(input.notes, input.role, identities);

  if (prior?.createdAt) {
    const humanLabel = humanLabelChangeAfter(
      input.labelEvents,
      prior.createdAt,
      identities,
    );
    const humanNote = humanNoteAfter(input.notes, prior.createdAt, identities);
    const handoff = peerStatusHandoffAfter(
      input.labelEvents,
      prior.createdAt,
      input.role,
      input.mr.labels,
      identities,
    );
    if (
      !humanLabel && !humanNote && !handoff && !input.requestedByOperator &&
      !input.redrive && !input.pipelineResult && !input.dependencyWake
    ) {
      return {
        skip: true,
        reason:
          `bot-${input.role} already posted at ${prior.createdAt} (note #${prior.id}); no human status/kit/human label change, MR note, or peer status handoff since — skipping to avoid a loop`,
      };
    }
  }

  return {
    skip: false,
    priorSuccessAt: prior?.createdAt ?? null,
    ...(input.mr.sourceBranch ? { sourceBranch: input.mr.sourceBranch } : {}),
    message: buildAgentMessage({
      baseMessage: input.baseMessage,
      role: input.role,
      mr: input.mr,
      notes: input.notes,
      commits: input.commits,
      priorSuccessAt: prior?.createdAt ?? null,
      priorNoteId: prior?.id ?? null,
      labelEvents: input.labelEvents,
      requestedByOperator: input.requestedByOperator,
      pipelineResult: input.pipelineResult,
      ...(input.redrive ? { redrive: input.redrive } : {}),
      ...(input.dependencyWake ? { dependencyWake: input.dependencyWake } : {}),
    }),
  };
}

export function buildAgentMessage(args: {
  baseMessage: string;
  role: string;
  mr: MrSnapshot;
  notes: MrNote[];
  commits: MrCommit[];
  priorSuccessAt: string | null;
  priorNoteId: number | null;
  labelEvents: LabelEventWithUser[];
  /** The operator asked for this run; the re-run line must say so. */
  requestedByOperator?: boolean;
  /** A pipeline result carried this run; the re-run line must say so. */
  pipelineResult?: boolean;
  /** The nightly re-drive asked for this run; the re-run line must say so. */
  redrive?: RedrivePreflight;
  /** A dependency wake carried this run; the re-run line must say which. */
  dependencyWake?: DependencyWake;
}): string {
  const lines: string[] = [args.baseMessage.trim(), "", "## MR context"];
  lines.push(`- Role: ${args.role}`);
  lines.push(`- Title: ${args.mr.title}`);
  if (args.mr.webUrl) lines.push(`- URL: ${args.mr.webUrl}`);
  const branchLine = mrBranchLine(args.mr);
  if (branchLine) lines.push(branchLine);
  lines.push(
    `- Labels: ${args.mr.labels.length ? args.mr.labels.join(", ") : "(none)"}`,
  );
  if (args.priorSuccessAt) {
    lines.push(
      `- Re-run: previous @${agentUsernameForRole(args.role)} note at ${args.priorSuccessAt}` +
        (args.priorNoteId ? ` (note #${args.priorNoteId})` : "") +
        `. ${rerunReason(args)} — continue from that; do not redo discovery already reflected below.`,
    );
  } else {
    lines.push("- First run for this role on this MR (no prior success).");
  }

  const desc = (args.mr.description || "").trim();
  if (desc) {
    lines.push("", "### Description (truncated)", truncate(desc, 1500));
  }

  const recentLabels = byCreatedAt(args.labelEvents, "newest").slice(0, 12);
  if (recentLabels.length) {
    lines.push("", "### Recent label events");
    for (const e of recentLabels) {
      const who = e.user?.username || (isBotUser(e.user) ? "bot" : "unknown");
      lines.push(
        `- ${e.createdAt} ${e.action} \`${e.label}\` by ${who}${
          isBotUser(e.user) ? " (bot)" : ""
        }`,
      );
    }
  }

  // A start note is the run talking about itself, not a request to anyone. It
  // is left out of every later prompt's notes; the report that closes the same
  // run still appears.
  const userNotes = args.notes
    .filter((n) => !n.system && (n.body || "").trim() && !isStartNote(n.body))
    .slice(0, MR_NOTES_PROMPT_MAX);
  if (userNotes.length) {
    lines.push("", "### Recent MR notes");
    for (const n of userNotes) {
      const loc = n.location ? ` ${n.location}` : "";
      lines.push(
        `- ${n.createdAt} @${n.author || "unknown"}${loc}: ${
          truncate(n.body.trim(), 400)
        }`,
      );
    }
  }

  if (args.commits.length) {
    lines.push("", "### Recent commits on MR");
    for (const c of args.commits.slice(0, 8)) {
      lines.push(
        `- ${c.shortId} ${c.title} (${c.authorName}, ${c.authoredDate})`,
      );
    }
  }

  lines.push(
    "",
    "Use this context first. Only call tools when you need something not covered here or to apply changes.",
  );
  return lines.join("\n");
}

/**
 * Why this role is running again.
 *
 * The reason is a claim the agent will act on, so it has to name the thing that
 * actually happened: the human-change sentence would be false when the operator
 * asked or a pipeline result carried the wake, and would send the agent looking
 * for a change that is not there. The notes and label events in the prompt still
 * carry any change that did happen.
 */
function rerunReason(args: {
  role: string;
  requestedByOperator?: boolean;
  pipelineResult?: boolean;
  redrive?: RedrivePreflight;
  dependencyWake?: DependencyWake;
}): string {
  if (args.requestedByOperator) {
    return "The operator asked for this run by mentioning " +
      `@${agentUsernameForRole(args.role)} on this MR`;
  }
  if (args.pipelineResult) return "A pipeline result arrived since then";
  if (args.dependencyWake) {
    return args.dependencyWake.kind === "merged"
      ? `Listed blocker !${args.dependencyWake.blockerIid} merged and the task is unblocked`
      : `Listed blocker !${args.dependencyWake.blockerIid} closed without merging, so the task's order may need re-evaluating`;
  }
  if (args.redrive) {
    const wait = args.redrive.clockAt
      ? `\`${args.redrive.statusLabel}\` has been set since ${args.redrive.clockAt}`
      : `\`${args.redrive.statusLabel}\` is set`;
    return `The nightly re-drive asked for this run: ${wait} and nothing moved ` +
      "since — no human change, no peer handoff";
  }
  return "A human changed status/kit labels or commented since then";
}

/**
 * The branch pair, so a review can name its fixed point (`origin/<target>`)
 * without asking the forge, and a re-run knows what to fetch.
 */
export function mrBranchLine(mr: MrSnapshot): string | undefined {
  if (!mr.sourceBranch || !mr.targetBranch) return undefined;
  return `- Branches: \`${mr.sourceBranch}\` into \`${mr.targetBranch}\``;
}

function truncate(text: string, max: number): string {
  if (text.length <= max) return text;
  return `${text.slice(0, max - 1)}…`;
}
