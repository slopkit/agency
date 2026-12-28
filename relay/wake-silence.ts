/**
 * The relay's silence rule: what a wake did after the runtime accepted it, and
 * what the MR is told when the answer is "nothing".
 *
 * Two questions, one gate behind both. *Watch this delivered wake and tell the
 * MR only if it stayed quiet through the window and one re-send*, and *report
 * this wake as undelivered, with the ❌*. The note's at-most-once registry is
 * shared by both, because a wake reaches this module from three seams — the
 * dispatcher's throw path, a create that never became ready, and the
 * create-recovery ladder — and one wake owes one note.
 *
 * Everything the rule reads arrives as data: the work item, the session name,
 * the session read, the transcripts reader, the clock, sleep, the retry
 * callback, the note sink and the ❌ cast. Nothing here imports the dispatcher,
 * so the rule can be read, tested and changed without session creation in view,
 * and a re-send stays the caller's business (*how*) while this module decides
 * *when*.
 */

import { Pool } from "pg";
import { errorMessage } from "../src/errors.ts";
import { flueConversationId } from "../src/agent-ci/conversation-id.ts";
import type { AgentWork } from "../src/relay/types.ts";
import {
  castWakeMarker,
  failureMarkerPlan,
  redactToken,
  relayRoleToken,
  wakeMarkerLine,
  type WakeMarkerOutcome,
  type WakeMarkerPlan,
} from "../src/relay/wake-markers.ts";
import {
  dispatchFailureNote,
  notesRefusedDispatch,
  shouldNotifyMissingReply,
} from "../src/relay/wake-delivery.ts";
import { streamPathForConversation } from "../src/tools/core/session-transcripts.ts";
import { isWorkingStatus } from "../src/runtime/session.ts";
import { sleep as defaultSleep } from "../src/util/timeout.ts";

/**
 * Read-only view of a conversation's durable Flue stream.
 *
 * The relay's `RuntimeApi` speaks Rig sessions only, so "the runtime took the
 * wake and produced nothing visible" is not answerable from it. This seam is
 * that answer: `streamEntriesSince` counts the entries a turn makes visible —
 * assistant text deltas and tool outcomes — at or after a given instant, and
 * returns `null` when the read itself failed (no DSN, query error) so a detector
 * outage never fabricates a silent-wake note.
 */
export type TranscriptReader = {
  streamEntriesSince: (
    streamPath: string,
    sinceIso: string,
  ) => Promise<number | null>;
};

/**
 * What an undelivered-wake report reads: the wake, and where to say it failed.
 * The dispatcher fills these from its own dependency object; a test fills only
 * the ones the case exercises.
 */
export type WakeFailureReport = {
  /** The wake being reported: project, MR, role, mode, note. */
  work: AgentWork;
  /** Best-effort MR note. Absent still allows the ❌. */
  notifyFailure?: (opts: {
    projectId: string;
    mrIid: number;
    role: string;
    message: string;
  }) => Promise<void>;
  /** Default: the relay's own ❌ caster. Tests inject a recorder. */
  castMarker?: (plan: WakeMarkerPlan) => Promise<WakeMarkerOutcome>;
  /** The dispatching handler's env, for the role token; process env when absent. */
  env?: NodeJS.ProcessEnv;
};

/** What one wake's watch reads: the report's inputs plus how to watch. */
export type WakeSilenceOptions = WakeFailureReport & {
  /**
   * The Rig session the wake created or triggered, as the caller named it. An
   * input rather than a derivation here: the name is the runtime module's rule,
   * and this module only has to look the session up.
   */
  sessionName: string;
  /** `client.getByName` — the one runtime read the deadline makes. */
  readSession: (name: string) => Promise<{ status: string } | null>;
  /**
   * The create-ready budget, so a `creating` session past it counts as stuck
   * rather than as work in flight. Owned by the lifecycle; passed in.
   */
  createReadyTimeoutMs: number;
  /** Durable stream read. Absent means the detector is off. */
  transcripts?: TranscriptReader;
  now?: () => number;
  sleep?: (ms: number) => Promise<void>;
  /** How long one attempt is watched. Defaults to `SILENT_WAKE_WINDOW_MS`. */
  windowMs?: number;
  /** Default: fire-and-forget. Tests can collect the promise. */
  schedule?: (task: () => Promise<void>) => void;
};

function relayLog(message: string): void {
  console.log(`relay: ${message}`);
}

/**
 * Wake keys whose dispatch-failure note already went out.
 *
 * The throw path in `dispatchAgentWork` and the background create-timeout path
 * in `recoverIfCreateFails` can both run for one wake (the create is accepted,
 * then times out, then the caller's own path also fails). The plan requires at
 * most one note per wake, so the first poster wins and the second stays silent.
 * Module-lifetime is the right scope: the key is unique per wake
 * (`projectId:mrIid:role:mode:reason`), so a later wake on the same MR is a
 * different key and still gets its note.
 */
const notedFailureKeys = new Set<string>();

/**
 * The relay's shared Flue read pool, created on first use. `transcriptReaderFromEnv`
 * runs on every webhook, so building a pool per call would leak connections on
 * a busy hook; the reader closes over this instead.
 */
let relayPool: Pool | undefined;

/**
 * The pool `transcriptReaderFromEnv`'s reader queries through. The env-reading
 * adapter stays in the dispatcher; the connections it uses are the detector's.
 */
export function transcriptReadPool(dsn: string): Pool {
  relayPool ??= new Pool({ connectionString: dsn, max: 2 });
  return relayPool;
}

/** Test helper: forget which wakes already posted a failure note. */
export function resetFailureNotes(): void {
  notedFailureKeys.clear();
}

/**
 * A per-wake discriminator, so "at most once per wake" means the wake, not the
 * `(MR, role, mode, reason)` tuple it happens to share with its neighbours.
 *
 * `reason` is a small fixed set (`human_note`, `label_update`, …), so keying on
 * it alone would let the first silent wake on an MR suppress every later one —
 * the exact bug this note class exists to report.
 *
 * Candidates in order: the note id (a human note is one wake per note), the
 * dispatch timestamp the caller stamps, then the commit sha. Two wakes that
 * genuinely share all of those are the same wake as far as the relay can tell.
 */
function wakeDiscriminator(work: AgentWork, dispatchedAt?: string): string {
  if (work.noteId != null) return `note-${work.noteId}`;
  if (dispatchedAt) return `at-${dispatchedAt}`;
  return "wake";
}

/**
 * Failure-note key for one **wake**, not one `(MR, role, mode, reason)`.
 *
 * The throw path and the background silence check must agree for the same wake
 * (the plan's at-most-once), and must not collide across wakes. Both call sites
 * pass the same discriminator: the note id when there is one, else the dispatch
 * timestamp computed before the dispatch.
 */
function failureNoteKey(work: AgentWork, dispatchedAt?: string): string {
  return [
    work.projectId,
    work.mrIid,
    work.role,
    work.mode ?? "agent",
    work.reason,
    wakeDiscriminator(work, dispatchedAt),
  ].join(":");
}

/**
 * How long the relay watches a conversation for a visible reply before calling
 * the wake silent. Long enough that a normal turn has started streaming (the
 * Flue client flush is 1s, and a cold session's first model call dominates the
 * window), short enough that a silent wake still lands the note while the MR is
 * being worked. The plan requires the window be named on the MR.
 */
const SILENT_WAKE_WINDOW_MS = 120_000;
const SILENT_WAKE_POLL_MS = 5_000;

/**
 * The Flue conversation a dispatched wake writes into.
 *
 * The warm session service derives it from `context.conversationId`, falling
 * back to the Rig session id; the trigger payload in `relay/prompts.ts` and the
 * mention contexts always set it, so the fallback only matters for a payload
 * built elsewhere. The stream path
 * Flue uses is `agents/<agentName>/<conversationId>` — the agent's `agentName`
 * (`developer`), not its image name (`agency-developer`).
 */
function wakeConversationId(work: AgentWork): string {
  return flueConversationId({
    mrId: work.mrId,
    role: work.role,
    mode: work.mode,
  });
}

/** The durable stream path a wake's conversation writes to. */
function wakeStreamPath(work: AgentWork): string {
  return streamPathForConversation(work.role, wakeConversationId(work));
}

/**
 * What the retry did, for the note and the next window.
 *
 * `outcome` is the phrase the note carries. `replacedAt` is stamped when a
 * replacement landed (delete and fresh trigger finished), so the second
 * silence window starts there rather than at the retry's start. `refused` ends
 * the wait at once: a provider refusal that a fresh session cannot fix.
 * `stopped` ends it without a note: nothing was sent, because the MR merged or
 * closed after the wake and nobody is waiting for the reply.
 */
export type WakeRetryResult = {
  outcome: string;
  replacedAt?: string;
  refused?: boolean;
  stopped?: boolean;
};

/** What one attempt at a wake looks like from outside the runtime. */
type WakeVerdict =
  /** A visible entry arrived inside the window. */
  | "visible"
  /** The window closed empty, but the session is still producing a turn. */
  | "working"
  /** The window closed empty and nothing is running: the wake is silent. */
  | "silent"
  /** A read failed, so the relay stands down rather than guessing. */
  | "unknown";

/** Everything one attempt's watch needs, so the attempt is a single call. */
type WakeWatch = {
  transcripts: TranscriptReader;
  readSession: (name: string) => Promise<{ status: string } | null>;
  sessionName: string;
  path: string;
  windowMs: number;
  createReadyTimeoutMs: number;
  sleep: (ms: number) => Promise<void>;
  now: () => number;
};

/**
 * Watch one dispatch attempt from `sinceIso` and decide what it did.
 *
 * Two reads, in this order, because they cover different blind spots. The
 * stream is what the turn made visible; it is polled, so an entry arriving
 * early ends the attempt as `visible`. When the window closes empty, the
 * session is what separates "no output yet" from "nothing is running": a long
 * tool call writes nothing until it returns, and a `running` / `creating`
 * session means the work is alive, so the attempt is `working` and owes the MR
 * nothing. Only a deadline with no entry and no working session is `silent`.
 *
 * Both reads are best-effort. A failed stream read or a failed status read is
 * `unknown` — never silence — because a detector outage must not manufacture a
 * note, and a status read that throws is a runtime blip, not proof the session
 * died. A `creating` session that has outlived the create-ready budget is the
 * exception to "creating means working": its create is not going to land, and
 * reading it as work in flight would leave the MR told nothing at all.
 */
async function awaitWakeVerdict(
  watch: WakeWatch,
  sinceIso: string,
): Promise<WakeVerdict> {
  const deadline = watch.now() + watch.windowMs;
  for (;;) {
    const entries = await watch.transcripts.streamEntriesSince(
      watch.path,
      sinceIso,
    );
    if (entries === null) {
      relayLog(
        `silent-wake check skipped (stream read failed) path=${watch.path}`,
      );
      return "unknown";
    }
    if (entries > 0) {
      relayLog(`wake visible path=${watch.path} entries=${entries}`);
      return "visible";
    }
    if (watch.now() >= deadline) break;
    await watch.sleep(
      Math.min(SILENT_WAKE_POLL_MS, Math.max(0, deadline - watch.now())),
    );
  }
  let session: { status: string } | null;
  try {
    session = await watch.readSession(watch.sessionName);
  } catch (error) {
    const message = errorMessage(error);
    relayLog(
      `silent-wake check stood down (session read failed) ` +
        `name=${watch.sessionName} path=${watch.path}: ${message}`,
    );
    return "unknown";
  }
  if (session && isWorkingStatus(session.status)) {
    // A `creating` session that has outlived the create-ready budget is not
    // working, it is stuck: the same window `recoverIfCreateFails` gives a
    // create, so a retry whose session never comes up is reported instead of
    // being read as work in flight forever.
    const creatingFor = watch.now() - Date.parse(sinceIso);
    if (
      session.status === "creating" &&
      creatingFor >= watch.createReadyTimeoutMs
    ) {
      relayLog(
        `wake create stuck path=${watch.path} name=${watch.sessionName} ` +
          `creatingMs=${creatingFor}`,
      );
      return "silent";
    }
    relayLog(
      `wake in progress path=${watch.path} name=${watch.sessionName} ` +
        `status=${session.status}`,
    );
    return "working";
  }
  return "silent";
}

/** The MR-facing half of the verdict: the window, the conversation, the retry. */
function silentWakeDetail(
  work: AgentWork,
  windowMs: number,
  retryOutcome: string,
): string {
  return `no visible reply within ${Math.round(windowMs / 1000)}s ` +
    `(conversation ${wakeConversationId(work)}); ${retryOutcome}`;
}

/**
 * Post the note when the runtime accepted a wake and the conversation stayed
 * silent past the window (SPEC Item 1, option (a)).
 *
 * A silence verdict earns one retry. When the retry sent a prompt or trigger,
 * the note is written only if the second window is silent too; that window
 * starts when the retry started, or when a replacement completed
 * (`replacedAt`), so late work from the first attempt cannot read as the
 * replacement's reply. A provider refusal ends the wait at once and posts the
 * note with the provider's answer; a stopped retry ends it with no note. The
 * note keeps the original stamp, so one wake still has one note key.
 *
 * The reader returns `null` on a failed read, and `null` is deliberately *not*
 * silence: a detector outage must never produce a note. The check shares
 * `notedFailureKeys`, so a wake that already posted (its dispatch threw) cannot
 * also post here.
 */
async function notifyIfWakeStaysSilent(
  silence: WakeSilenceOptions,
  dispatchedAt: string,
  retry: () => Promise<WakeRetryResult>,
  sentAt: string,
): Promise<void> {
  const work = silence.work;
  const transcripts = silence.transcripts;
  const notify = silence.notifyFailure;
  if (!transcripts || !notify) return;
  if (!shouldNotifyMissingReply(work)) return;
  const key = failureNoteKey(work, dispatchedAt);
  if (notedFailureKeys.has(key)) return;
  const path = wakeStreamPath(work);
  const windowMs = silence.windowMs ?? SILENT_WAKE_WINDOW_MS;
  const sleep = silence.sleep ?? defaultSleep;
  const now = silence.now ?? Date.now;
  const watch: WakeWatch = {
    transcripts,
    readSession: silence.readSession,
    sessionName: silence.sessionName,
    path,
    windowMs,
    createReadyTimeoutMs: silence.createReadyTimeoutMs,
    sleep,
    now,
  };

  if (await awaitWakeVerdict(watch, sentAt) !== "silent") return;

  const retriedAt = new Date(now()).toISOString();
  let result: WakeRetryResult;
  try {
    result = await retry();
  } catch (error) {
    const message = errorMessage(error);
    relayLog(
      `wake silent path=${path} windowMs=${windowMs} → retry failed: ${message}`,
    );
    await notifyDispatchFailure(
      silence,
      silentWakeDetail(
        work,
        windowMs,
        `retried once and could not be re-sent: ${message}`,
      ),
      dispatchedAt,
    );
    return;
  }
  relayLog(`wake silent path=${path} windowMs=${windowMs} → ${result.outcome}`);
  if (result.stopped) return;
  if (result.refused) {
    relayLog(`wake provider refused path=${path} → note`);
    await notifyDispatchFailure(
      silence,
      silentWakeDetail(work, windowMs, result.outcome),
      dispatchedAt,
    );
    return;
  }
  const secondSince = result.replacedAt ?? retriedAt;
  if (await awaitWakeVerdict(watch, secondSince) !== "silent") return;
  relayLog(`wake silent twice path=${path} → note`);
  await notifyDispatchFailure(
    silence,
    silentWakeDetail(
      work,
      windowMs,
      `retried once (${result.outcome}) and stayed silent`,
    ),
    dispatchedAt,
  );
}

/**
 * Run the silence check in the background. Failures are logged, never thrown:
 * a detector problem must not fail a dispatch that succeeded.
 *
 * `dispatchedAt` names the wake in its note key; `sentAt` starts the window. The
 * two are minutes apart when the relay waited for the runtime, and output of an
 * earlier turn from that wait must not count as this wake's reply.
 */
export function scheduleSilenceCheck(
  silence: WakeSilenceOptions,
  dispatchedAt: string,
  retry: () => Promise<WakeRetryResult>,
  sentAt: string = dispatchedAt,
): void {
  if (!silence.transcripts || !silence.notifyFailure) return;
  const work = silence.work;
  const schedule = silence.schedule ?? ((task) => {
    void task();
  });
  schedule(() =>
    notifyIfWakeStaysSilent(silence, dispatchedAt, retry, sentAt).catch((error) => {
      const message = errorMessage(error);
      console.error(
        `relay: silent-wake check failed role=${work.role} mr=!${work.mrIid}: ${message}`,
      );
    })
  );
}

/**
 * Note on the MR when a dispatch cannot be delivered. Best-effort: a note
 * failure must not replace the real error. At most once per **wake** (see
 * `failureNoteKey`), and never for a wake that owes the MR nothing at all
 * (document / wipe / the mentions) — `notesRefusedDispatch` decides, and it
 * admits the split fan-out, whose refusal is a fact about the merged MR even
 * though the wake itself replies elsewhere.
 *
 * The sentence is built by `dispatchFailureNote` so the nightly report can
 * recognise it, and the detail passes the same token redaction the ❌ marker
 * applies: this path now writes runtime text on two more wake kinds, and a
 * trigger error must not carry a credential onto an MR. Recognition is by the
 * sentence's head, so redaction cannot break the report's read.
 *
 * `undelivered` asks for ❌ beside the note, and only the call sites where the
 * wake reached no run may pass it: a dispatch that threw, a create that never
 * became ready, a prompt the runtime refused. The silent-wake and still-working
 * paths are reached after delivery, so they keep the note and leave the
 * markers alone — per wake a reader sees ❌ or the 👀/✅ pair, never both.
 */
export async function notifyDispatchFailure(
  report: WakeFailureReport,
  detail: string,
  dispatchedAt?: string,
  opts?: { undelivered?: boolean },
): Promise<void> {
  const work = report.work;
  const notify = report.notifyFailure;
  if (!notesRefusedDispatch(work)) {
    relayLog(
      `dispatch failure note skipped role=${work.role} mode=${work.mode ?? "agent"} ` +
        `mr=!${work.mrIid} reason=${
          work.mrIid > 0
            ? "this wake owes the MR no note"
            : "no source MR to write to"
        }`,
    );
    return;
  }
  const key = failureNoteKey(work, dispatchedAt);
  if (notedFailureKeys.has(key)) {
    relayLog(`dispatch failure note skipped (already sent) key=${key}`);
    return;
  }
  notedFailureKeys.add(key);
  // Before the note: a failing award must leave the note untouched, and a
  // failing note must not swallow the marker. Both share this once-per-wake
  // gate, so one wake still makes one ❌ attempt; the marker does not share the
  // note sink's availability, so a relay with no note configured still reports
  // the wake it could not deliver.
  if (opts?.undelivered) await castFailureMarker(report);
  if (!notify) return;
  try {
    await notify({
      projectId: work.projectId,
      mrIid: work.mrIid,
      role: work.role,
      message: dispatchFailureNote(
        work.role,
        redactToken(detail, await relayRoleToken(work.role, report.env)),
      ),
    });
  } catch (error) {
    const message = errorMessage(error);
    console.error(
      `relay: dispatch failure note failed role=${work.role} mr=!${work.mrIid}: ${message}`,
    );
  }
}

/**
 * Cast ❌ on a wake the relay could not deliver. Bounded and swallowing by
 * design (`castWakeMarker` owns both), so a GitLab outage cannot change what
 * the dispatch reports or whether the note lands. The caster logs through the
 * relay's own log, so the decision lands in the same stream as every other
 * `relay:` line (and the dashboard's tee) instead of on bare stdout.
 */
async function castFailureMarker(report: WakeFailureReport): Promise<void> {
  const cast = report.castMarker ??
    ((plan: WakeMarkerPlan) => castWakeMarker(plan, { log: relayLog }));
  const plan = await failureMarkerPlan({
    work: report.work,
    ...(report.env ? { env: report.env } : {}),
  });
  try {
    await cast(plan);
  } catch (error) {
    relayLog(
      wakeMarkerLine(
        plan,
        "failed",
        ` error=${redactToken(errorMessage(error), plan.token)}`,
      ),
    );
  }
}
