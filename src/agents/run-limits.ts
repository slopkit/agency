// Limits on one agent run (one Flue submission: a wake and the work it does).
//
// Time: Flue ends a submission after `durability.timeoutMs`, one hour by
// default. Developer runs were cut off in the middle of long builds at that
// hour, with nothing pushed or posted, so every role sets three hours.
//
// Cost: Rig's Flue server stops a run once its model calls have cost
// `FLUE_RUN_COST_LIMIT_USD` (set to 1 for every role in `agents/role.nix`).
// It keeps the running total in the Rig runtime's database, so a run a restart
// interrupts carries on from what it had spent. At the limit it aborts the run
// and, alongside the abort, calls the role module's `onRunCostLimit` export
// (waiting at most 15 s). Each role module exports `runCostLimitNote(role)`
// under that name, which posts one note on the MR.
import { errorMessage } from "../errors.ts";
import { forgeTokenFromEnv } from "../forge/from-env.ts";
import type { ChangeNote, Forge } from "../forge/types.ts";
import { readSessionContext, redactToken } from "../relay/wake-markers.ts";
import { WAKE_EXPECTS_REPLY_KEY, wakeExpectsReply } from "../relay/wake-delivery.ts";
import type { KitRole } from "../roles.ts";
import { attachSessionFooter } from "../tools/core/gitlab-actions.ts";
import { toolContextFromEnv } from "../tools/context.ts";
import type { ToolContext } from "../tools/types.ts";
import { TIMED_OUT, raceTimeout } from "../util/timeout.ts";

export const RUN_TIMEOUT_MS = 3 * 60 * 60 * 1000;

/** The `durability` static every role agent sets. */
export const roleDurability = { timeoutMs: RUN_TIMEOUT_MS } as const;

/** What Rig's Flue server passes to `onRunCostLimit`. */
export type RunCostLimitHit = {
  submissionId: string;
  conversationId?: string;
  spentUsd: number;
  limitUsd: number;
};

export type CostStopOutcome = "posted" | "already-present" | "skipped" | "failed";

/**
 * Rig waits 15 s for the hook. Each try's read and write share 4 s, and a
 * failed try is retried after a pause, three tries in all: about 13 s.
 */
export const COST_STOP_NOTE_TIMEOUT_MS = 4_000;
export const COST_STOP_NOTE_TRIES = 3;
export const COST_STOP_NOTE_RETRY_MS = 500;

/** The hidden mark that makes the note once per run, across restarts. */
export function costStopMark(submissionId: string): string {
  return `<!-- kit:cost-limit submission=${submissionId} -->`;
}

export function costStopNoteBody(hit: RunCostLimitHit): string {
  return [
    `Stopped: this run's model calls reached the $${hit.limitUsd.toFixed(2)} cost limit ` +
      `($${hit.spentUsd.toFixed(2)} spent). What it already pushed or posted stays.`,
    "Reply here, or set the status again, to start a new run.",
    "",
    costStopMark(hit.submissionId),
  ].join("\n");
}

type NoteContext = Pick<ToolContext, "role" | "projectId" | "mrIid" | "identityMode"> & {
  forge: Pick<Forge, "listChangeNotes" | "addChangeNote">;
};

/**
 * Post the cost-limit note on the run's MR, once, bounded, never throwing.
 *
 * The MR comes from `~/context.json`, which the runtime rewrites before every
 * turn; the env copy is resolved when the session starts and can be stale.
 * Wakes that owe no MR a reply (the steward, the indexer, split runs) skip.
 * Read before write: a note that already carries this run's mark ends it, so a
 * restart that hits the limit again posts nothing new.
 */
export async function postCostStopNote(
  role: KitRole,
  hit: RunCostLimitHit,
  opts: {
    context?: Record<string, unknown>;
    env?: NodeJS.ProcessEnv;
    noteContext?: NoteContext;
    log?: (line: string) => void;
    timeoutMs?: number;
    tries?: number;
    retryMs?: number;
  } = {},
): Promise<CostStopOutcome> {
  const log = opts.log ?? ((line: string) => console.error(line));
  const env = opts.env ?? process.env;
  const data = opts.context ?? readSessionContext() ?? {};
  const say = (outcome: CostStopOutcome, mrIid: number, extra = "") => {
    log(
      `cost-limit-note role=${role} mr=!${mrIid} submission=${hit.submissionId} ` +
        `outcome=${outcome}${extra}`,
    );
    return outcome;
  };

  const contextMrIid = typeof data.mrIid === "number" ? data.mrIid : 0;
  const envMrIid = Number((env.CI_MERGE_REQUEST_IID || "").trim()) || 0;
  const mrIid = contextMrIid > 0 ? contextMrIid : envMrIid;
  const replyFlag = data[WAKE_EXPECTS_REPLY_KEY];
  const expectsReply = typeof replyFlag === "boolean"
    ? replyFlag
    : wakeExpectsReply({ role, ...(typeof data.mode === "string" ? { mode: data.mode } : {}) });
  if (!expectsReply) return say("skipped", mrIid, " reason=no-reply-owed");
  if (!(mrIid > 0)) return say("skipped", mrIid, " reason=no-mr");

  const contextProjectId = typeof data.projectId === "string" || typeof data.projectId === "number"
    ? String(data.projectId)
    : "";
  const projectId = (env.CI_PROJECT_ID || "").trim() || contextProjectId;
  const timeoutMs = opts.timeoutMs ?? COST_STOP_NOTE_TIMEOUT_MS;
  const tries = opts.tries ?? COST_STOP_NOTE_TRIES;
  const retryMs = opts.retryMs ?? COST_STOP_NOTE_RETRY_MS;
  const token = forgeTokenFromEnv(env);
  const mark = costStopMark(hit.submissionId);
  let lastError = "";

  for (let attempt = 1; attempt <= tries; attempt++) {
    if (attempt > 1) await new Promise((resolve) => setTimeout(resolve, retryMs));
    try {
      // Built inside the try: `forgeFromEnv` throws on a GitHub session with
      // no `owner/repo`, and this must never throw.
      const ctx: NoteContext = opts.noteContext ?? toolContextFromEnv(role, { projectId, mrIid });
      let writing = false;
      const outcome = await raceTimeout(async () => {
        // Read before every write: a note a failed try did post ends it.
        const notes: ChangeNote[] = await ctx.forge.listChangeNotes(mrIid);
        if (notes.some((note) => note.body.includes(mark))) return "already-present" as const;
        writing = true;
        await ctx.forge.addChangeNote(mrIid, attachSessionFooter(costStopNoteBody(hit), { ...ctx, mrIid }));
        return "posted" as const;
      }, timeoutMs);
      if (outcome !== TIMED_OUT) return say(outcome, mrIid, attempt > 1 ? ` tries=${attempt}` : "");
      // A write that timed out may still land; another try could post twice.
      if (writing) return say("failed", mrIid, ` tries=${attempt} error=write-timeout afterMs=${timeoutMs}`);
      lastError = `timeout afterMs=${timeoutMs}`;
    } catch (error) {
      lastError = redactToken(errorMessage(error), token);
    }
  }
  return say("failed", mrIid, ` tries=${tries} error=${lastError}`);
}

/** A role module's `onRunCostLimit` export. */
export function runCostLimitNote(role: KitRole): (hit: RunCostLimitHit) => Promise<CostStopOutcome> {
  return (hit) => postCostStopNote(role, hit);
}
