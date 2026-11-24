import { errorMessage } from "../src/errors.ts";
import {
  assertConversationId,
  flueConversationId,
  operatorConversationId,
  stewardConversationId,
} from "../src/agent-ci/conversation-id.ts";
import { Pool } from "pg";
import {
  streamEntriesSince,
  streamPathForConversation,
  type QueryFn,
} from "../src/tools/core/session-transcripts.ts";
import type { PreflightDecision } from "../src/agent-ci/preflight.ts";
import { consumeColdStartHint } from "../src/relay/cold-start.ts";
import { gitlabEnvConfig } from "../src/gitlab/env.ts";
import { cloneDepthForRole, resolveJobClone } from "../src/relay/clone.ts";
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
  isConversationRole,
  notesRefusedDispatch,
  shouldNotifyMissingReply,
  wakeMarker,
} from "../src/relay/wake-delivery.ts";
import type { RuntimeSession } from "@slopkit/runtime-client";
import { memoryGroupFromEnv } from "../src/memory/gitlab-api.ts";
import {
  OPERATOR_AGENT,
  OPERATOR_REPO_URL_DEFAULT,
  operatorCreateEnv,
} from "../src/runtime/operator-env.ts";
import { stewardCreateEnv } from "../src/runtime/steward-env.ts";
import { indexerCreateEnv } from "../src/runtime/indexer-env.ts";
import {
  buildStartPrompt,
  dispatchOperatorStart,
} from "../src/cli/operator-start.ts";
import {
  getRelayObservability,
  type RelayEvent,
  type RelayObservability,
} from "./observability.ts";

export type DispatchAction = "create" | "prompt" | "trigger" | "wipe" | "skip";

/** Create input for the (steward-only) API path, matching the runtime contract. */
export type CreateSessionInputWithEnv = {
  name?: string;
  agent: string;
  backend?: "nix" | "firecracker";
  work?: { prompt?: string; context?: unknown };
  workdir?: {
    kind: "clone";
    url: string;
    ref?: string;
  } | { kind: "host"; path: string } | { kind: "persistent"; name: string };
  env?: Record<string, string>;
};

/** One trigger POST to the runtime webhook endpoint. */
export type TriggerInput = {
  /** Leaf agent image name (e.g. `agency-planner`), the `:agent` path segment. */
  agent: string;
  sessionName: string;
  payload: Record<string, unknown>;
  workdirClone?: string;
  workdirRef?: string;
  /**
   * Clone depth for `workdirClone`, as the runtime's `workdirDepth` query
   * param: `"0"` is the full history. Absent keeps the runtime default (1).
   */
  workdirDepth?: string;
  /** Session env applied when the runtime creates the session (e.g. role PAT). */
  env?: Record<string, string>;
};

export type TriggerResult = {
  ok: boolean;
  status: number;
  session?: string;
};

/** Structural supervisor API — mocks do not need the RuntimeClient class. */
export type RuntimeApi = {
  getByName: (name: string) => Promise<RuntimeSession | null>;
  list: () => Promise<RuntimeSession[]>;
  create: (input: CreateSessionInputWithEnv) => Promise<RuntimeSession>;
  prompt: (session: RuntimeSession, prompt: string) => Promise<unknown>;
  /** Wake a parked session (`idle` / `archived` / `stopped`) on its home. */
  resume: (id: string) => Promise<RuntimeSession>;
  delete: (id: string) => Promise<void>;
  trigger: (input: TriggerInput) => Promise<TriggerResult>;
};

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

const FAILED_STATUSES = new Set(["failed", "stopped", "suspended"]);

import {
  agencyIndexerMentionSessionName,
  agencyOperatorSessionName,
  agencySessionName,
  agencySessionPrefix,
  agencyStewardSessionName,
  isLiveStatus,
  isResumableStatus,
  isWorkingStatus,
  parseAgencySessionName,
} from "../src/runtime/session.ts";

export { agencyOperatorSessionName, agencySessionName, agencySessionPrefix, agencyStewardSessionName };

/**
 * The operator's chat-stack clone URL. The default literal lives once, in
 * `src/runtime/operator-env.ts`; `KIT_OPERATOR_REPO_URL` overrides it at the
 * entry points, in the house per-role style (`KIT_GUARDIAN_REPO_URL`,
 * `KIT_AGENCY_REPO_URL`).
 */
export function operatorChatStackUrl(
  env: NodeJS.ProcessEnv = process.env,
): string {
  return (env.KIT_OPERATOR_REPO_URL || "").trim() || OPERATOR_REPO_URL_DEFAULT;
}

/**
 * The conversation id a relay start uses when the human did not type one.
 *
 * With an MR it is `<mrIid>-<projectId>` — the same key `mentionConversationKey`
 * derives, so a start on an MR that was already mentioned joins that
 * conversation instead of starting a second one for the same work. Intended.
 * Without an MR there is nothing stable to key on, so the UTC start timestamp
 * fills in. Both halves are URL-safe (no colons), because the id becomes a Rig
 * session name.
 */
export function defaultConversationId(
  opts: { projectId: string; mrIid?: number; now?: Date },
): string {
  const projectId = (opts.projectId || "").trim();
  const mrIid = opts.mrIid ?? 0;
  if (!Number.isFinite(mrIid) || mrIid <= 0) {
    // 2026-10-24T15:12:00.000Z → 2026-10-24T15-12-00.
    const stamp = (opts.now ?? new Date())
      .toISOString()
      .slice(0, 19)
      .replaceAll(":", "-");
    return assertConversationId(`${stamp}-${projectId}`);
  }
  return assertConversationId(`${mrIid}-${projectId}`);
}

function todayUtc(): string {
  return new Date().toISOString().slice(0, 10);
}

function stewardSessionParts(work: AgentWork, env: NodeJS.ProcessEnv) {
  const date = env.KIT_STEWARD_DATE || todayUtc();
  return {
    date,
    name: agencyStewardSessionName(date),
    repoUrl: env.KIT_AGENCY_REPO_URL ||
      "https://gitlab.techtailors.net/slopkit/agency.git",
    projectId: env.KIT_AGENCY_PROJECT_ID || "",
    projectPath: env.KIT_AGENCY_PROJECT_PATH || "slopkit/agency",
    defaultBranch: work.defaultBranch || "main",
  };
}

/**
 * Conversation key for a mention-driven operator session.
 *
 * The operator has no project scope, and a webhook has no human to pick a
 * conversation id, so derive it from the mentioning MR: two mentions on the same
 * MR reach the same long-lived session, a mention on another MR gets another.
 * Both halves are digits, so the key is URL-safe in a Rig session name.
 */
export function mentionConversationKey(
  work: Pick<AgentWork, "mrIid" | "projectId">,
): string {
  return assertConversationId(`${work.mrIid}-${work.projectId}`);
}

function sessionNameFor(work: AgentWork, env: NodeJS.ProcessEnv): string {
  if (work.role === "steward") {
    return stewardSessionParts(work, env).name;
  }
  if (work.role === "operator") {
    return agencyOperatorSessionName(mentionConversationKey(work));
  }
  if (work.role === "indexer") {
    return agencyIndexerMentionSessionName(mentionConversationKey(work));
  }
  return agencySessionName(work.projectId, work.mrIid, work.role);
}

/**
 * Shared MR/note lines for a long-lived session prompt. These sessions keep the
 * `initialData` of their create, so a later mention must carry its MR context in
 * the prompt itself.
 */
function mentionContextLines(work: AgentWork): string[] {
  return [...mrHeadLines(work), ...noteContextLines(work)];
}

/**
 * The four MR lines every long-lived session's prompt carries.
 *
 * One home, because the steward/operator mention prompts and an MR role's
 * mention prompt both show a person the same block; a second copy is how the
 * two vocabularies drift.
 */
function mrHeadLines(mr: {
  projectPath?: string;
  mrTitle?: string;
  mrUrl?: string;
  author?: string;
}): string[] {
  return [
    "Project: " + (mr.projectPath ?? "(unknown)"),
    "MR title: " + (mr.mrTitle ?? "(unknown)"),
    "MR URL: " + (mr.mrUrl ?? "(unknown)"),
    "Author: " + (mr.author ?? "unknown"),
  ];
}

/** The note half: who said what, and the message when the wake came from one. */
function noteContextLines(work: AgentWork): string[] {
  return [
    "Note id: " + (work.noteId ?? "unknown"),
    "Note: " + (work.noteBody ?? work.message),
  ];
}

/**
 * The MR block an operator prompt carries: a mention on a live conversation,
 * and a relay start that picked an MR. It lives once so the two cannot drift.
 */
export function operatorMrContextLines(input: {
  projectPath?: string;
  mrIid: number;
  mrId?: number;
  mrTitle?: string;
  mrUrl?: string;
  author?: string;
}): string[] {
  const project = input.projectPath ?? "(unknown)";
  const id = input.mrId != null ? ` (id ${input.mrId})` : "";
  return [
    ...mrHeadLines(input),
    `Reply on MR !${input.mrIid}${id} via ` +
    `\`glab mr note -R ${project} ${input.mrIid}\` (the checkout is not this ` +
    "project, so -R is required).",
  ];
}

/**
 * Flue only applies `initialData` at create time. A reused day session keeps
 * the daily event, so a mention prompt must carry the MR context itself.
 */
function stewardMentionPrompt(work: AgentWork, prompt: string): string {
  const mentionProject = work.projectPath ?? "(unknown)";
  const context = [
    "Steward mention override: ignore the daily review mode and act on this MR mention.",
    `Reply on MR !${work.mrIid} (id ${work.mrId}) via \`glab mr note -R ${mentionProject} ${work.mrIid}\` (the checkout is slopkit/agency, so -R is required).`,
    ...mentionContextLines(work),
  ];
  return `${context.join("\n")}\n\n${prompt}`;
}

/**
 * The indexer's mention is a correction to a page, and the session is scoped to
 * the conversation rather than the merge request: the MR is context, the page is
 * the work. The reply goes through `glab` because the role has no `mr_comment`.
 */
function indexerMentionPrompt(work: AgentWork, prompt: string): string {
  const projectPath = work.projectPath ?? "(unknown)";
  const context = [
    "Indexer mention: a human corrected this project's knowledge base.",
    "Check the claim against this project's code, then fix the page or defend what it says with evidence. Do not change this MR's status and do not merge it.",
    `Reply on MR !${work.mrIid} (id ${work.mrId}) via \`glab mr note -R ${projectPath} ${work.mrIid}\`.`,
    ...mentionContextLines(work),
  ];
  return `${context.join("\n")}\n\n${prompt}`;
}

/**
 * The operator session is long-lived and conversation-scoped, so a mention
 * cannot rely on its original `initialData`: the prompt carries this MR's
 * context. The checkout is one chat-stack scratch clone, not this MR's project.
 */
function operatorMentionPrompt(work: AgentWork, prompt: string): string {
  const context = [
    "Operator mention: a human mentioned @kit-operator on this MR.",
    "You are one conversation-scoped session with a single slopkit/chat-stack checkout — the MR below is not your clone, and this conversation may already be mid-work on another project. Do not treat it as the current directory.",
    ...operatorMrContextLines({
      projectPath: work.projectPath,
      mrIid: work.mrIid,
      mrId: work.mrId,
      mrTitle: work.mrTitle,
      mrUrl: work.mrUrl,
      author: work.author,
    }),
    // Named, not sliced: the note lines follow the MR block, in the order the
    // mention carried before that block was shared with the start prompt.
    ...noteContextLines(work),
  ];
  return `${context.join("\n")}\n\n${prompt}`;
}

export { operatorMentionPrompt, stewardMentionPrompt };

export function agencyImageRef(role: string, host = "repo.slopkit.dev"): string {
  return `${host}/agency-${role}:latest`;
}

/** Leaf agent name for the trigger route (`:agent` path segment). */
export function agencyLeaf(role: string): string {
  return `agency-${role}`;
}

/**
 * Session env for a role. The relay holds the group `KIT_TOKEN_<ROLE>` and
 * forwards it as the session's `GITLAB_TOKEN`, so the credential lives on the
 * session rather than the shared Rig runtime.
 *
 * `GITLAB_HOST` is always forwarded (defaulting to the agency-owned instance)
 * so the resolvers pick this instance even when the session inherits a
 * `CI_API_V4_URL` from gitlab.com; `KIT_MEMORY_GROUP` is forwarded when it can
 * be resolved, so `memory_*` tools target the wiki without depending on the
 * layer's env mapping.
 */
export function roleSessionEnv(
  role: string,
  env: NodeJS.ProcessEnv = process.env,
): Record<string, string> | undefined {
  const token = (env[`KIT_TOKEN_${role.toUpperCase()}`] || "").trim();
  if (!token) return undefined;
  const out: Record<string, string> = {
    GITLAB_TOKEN: token,
    GITLAB_HOST: (env.GITLAB_HOST || "gitlab.techtailors.net").trim(),
  };
  const memoryGroup = memoryGroupFromEnv(env);
  if (memoryGroup) out.KIT_MEMORY_GROUP = memoryGroup;
  return out;
}

/** Structured context for a non-steward role — becomes the session `context`. */
function mrEvent(work: AgentWork): Record<string, unknown> {
  const namespace = work.projectPath?.includes("/")
    ? work.projectPath.slice(0, work.projectPath.lastIndexOf("/"))
    : undefined;
  return {
    conversationId: flueConversationId({
      mrId: work.mrId,
      role: work.role,
      mode: work.mode,
    }),
    projectId: work.projectId,
    mrIid: work.mrIid,
    mrId: work.mrId,
    role: work.role,
    mode: work.mode ?? "agent",
    ...(work.projectPath ? { projectPath: work.projectPath } : {}),
    ...(namespace ? { namespace } : {}),
  };
}

/** Trigger payload: structured context plus the human-facing message bits. */
function mrPayload(work: AgentWork, prompt: string): Record<string, unknown> {
  return {
    ...mrEvent(work),
    ...wakeMarker(work),
    message: prompt,
    // Always present, `null` when no comment carried this wake. The runtime
    // deep-merges the payload into the session context, so an omitted key would
    // leave a previous wake's note id in place — and a label wake would mark
    // the last mention's comment instead of the MR.
    noteId: work.noteId ?? null,
    ...(work.noteBody ? { noteBody: work.noteBody } : {}),
    ...(work.author ? { author: work.author } : {}),
    ...(work.mrTitle ? { mrTitle: work.mrTitle } : {}),
    ...(work.mrUrl ? { mrUrl: work.mrUrl } : {}),
  };
}

export type DispatchDeps = {
  client: RuntimeApi;
  preflight?: (work: AgentWork) => Promise<PreflightDecision>;
  resolveClone?: (work: AgentWork) => Promise<{ cloneUrl: string; branch: string }>;
  consumeColdStart?: (projectId: string, mrIid: number) => boolean;
  imageHost?: string;
  /**
   * Best-effort MR note when a dispatch cannot be delivered. `projectId` and
   * `mrIid` come off the work item, so the body can name the role and reason.
   */
  notifyFailure?: (opts: {
    projectId: string;
    mrIid: number;
    role: string;
    message: string;
  }) => Promise<void>;
  /** Default: fire-and-forget. Tests can collect the promise. */
  scheduleRecover?: (task: () => Promise<void>) => void;
  sleep?: (ms: number) => Promise<void>;
  now?: () => number;
  createReadyTimeoutMs?: number;
  createReadyIntervalMs?: number;
  /**
   * Durable stream read, so a wake the runtime accepted but left silent is
   * checked against its session and re-sent once before the MR is told anything
   * (SPEC Item 1, option (a)). Absent means the detector is off: only a failed
   * dispatch or an unready session posts.
   */
  transcripts?: TranscriptReader;
  /**
   * How long to watch the conversation for a visible reply before calling the
   * wake silent. Defaults to `SILENT_WAKE_WINDOW_MS`.
   */
  silentWakeWindowMs?: number;
  /**
   * Write this wake's session into the MR description's session index. Called
   * once per wake that resolved an MR-named session — created, prompted or
   * triggered — and never for a skip or a wipe. Best effort: its failure is
   * logged and leaves the dispatch's reported outcome alone.
   */
  recordSession?: (opts: {
    projectId: string;
    mrIid: number;
    role: string;
    sessionName: string;
  }) => Promise<void>;
  /**
   * Cast one wake marker. The relay's only marker is ❌ on a wake it could not
   * deliver; tests inject a recorder, and a plan that skips (no role PAT, no
   * MR) casts nothing through it either.
   */
  castMarker?: (plan: WakeMarkerPlan) => Promise<WakeMarkerOutcome>;
};

const CREATE_READY_TIMEOUT_MS = 90_000;
const CREATE_READY_INTERVAL_MS = 2_000;

// Rig creates sessions inline. A heavy agent image (tester's agent-browser)
// can exceed Cloudflare's 100s origin timeout (524); retry so the warmed store
// closure lets a later attempt land.
const TRIGGER_RETRY_ATTEMPTS = 3;
const TRIGGER_RETRY_BACKOFF_MS = [5_000, 20_000];

function isTransientTriggerStatus(status: number): boolean {
  // 0 = network/aborted request; 429 = rate limited; 5xx includes CF 524.
  return status === 0 || status === 429 || status >= 500;
}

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
 * back to the Rig session id; `mrEvent` and the mention contexts always set it,
 * so the fallback only matters for a payload built elsewhere. The stream path
 * Flue uses is `agents/<agentName>/<conversationId>` — the agent's `agentName`
 * (`developer`), not its image name (`agency-developer`).
 */
export function wakeConversationId(work: AgentWork): string {
  return flueConversationId({
    mrId: work.mrId,
    role: work.role,
    mode: work.mode,
  });
}

/** The durable stream path a wake's conversation writes to. */
export function wakeStreamPath(work: AgentWork): string {
  return streamPathForConversation(work.role, wakeConversationId(work));
}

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
  client: RuntimeApi;
  sessionName: string;
  path: string;
  windowMs: number;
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
 * died. A `creating` session that has outlived `CREATE_READY_TIMEOUT_MS` is the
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
  let session: RuntimeSession | null;
  try {
    session = await watch.client.getByName(watch.sessionName);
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
      session.status === "creating" && creatingFor >= CREATE_READY_TIMEOUT_MS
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
 * Re-send one wake on the transport that carried it. Returns what it did, for
 * the note.
 *
 * The prompt, session name and conversation id are the originals: a retry is
 * the same wake tried again, not a new one, so the stream path and the
 * failure-note key do not move. An existing session is woken **in place** —
 * resumed when parked, prompted when it is idle — because `triggerWork` answers
 * a duplicate session name with a 409 and its fallback deletes then recreates,
 * which would throw away the transcript of the very session the deadline just
 * found. Only an absent (or unrecoverable) session is triggered again.
 *
 * The one `creating` session that reaches here is a create that already outlived
 * its ready budget (`awaitWakeVerdict` only calls it silent in that case). It is
 * prompted anyway, which is the only re-send available: the create is presumed
 * dead, so the prompt is either queued for a session that lands (the wake then
 * runs twice, once for the create's own prompt and once for this one) or
 * rejected, and the retry reports "could not be re-sent". Both are accepted over
 * telling the MR nothing. `createStewardSession` deliberately does the opposite
 * for a create still inside its budget — it skips the prompt rather than risk a
 * double delivery — so this branch is not a template for the create paths.
 */
async function retryTriggeredWake(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
): Promise<string> {
  const name = sessionNameFor(work, process.env);
  const existing = await deps.client.getByName(name);
  // Live means a turn can take another prompt where it stands: `idle` (the turn
  // ended), or `creating` when the create has already blown its ready budget —
  // the only reason the verdict lets that status through to here.
  if (existing && isLiveStatus(existing.status)) {
    await deps.client.prompt(existing, prompt);
    return `prompted the ${existing.status} session`;
  }
  if (existing && isResumableStatus(existing.status)) {
    const resumed = await resumeIfParked(work, existing, deps);
    await deps.client.prompt(resumed, prompt);
    return "prompted the resumed session";
  }
  await triggerWork(work, prompt, deps);
  return "triggered the session again";
}

/**
 * Post the note when the runtime accepted a wake and the conversation stayed
 * silent past the window (SPEC Item 1, option (a)).
 *
 * A silence verdict earns one retry, and the note is written only if the retry
 * is silent too. The retry's window is stamped when the retry starts, so late
 * work from the first attempt cannot read as the second attempt's reply; the
 * note keeps the original stamp, so one wake still has one note key.
 *
 * The reader returns `null` on a failed read, and `null` is deliberately *not*
 * silence: a detector outage must never produce a note. The check shares
 * `notedFailureKeys`, so a wake that already posted (its dispatch threw) cannot
 * also post here.
 */
async function notifyIfWakeStaysSilent(
  work: AgentWork,
  deps: DispatchDeps,
  dispatchedAt: string,
  retry: () => Promise<string>,
): Promise<void> {
  const transcripts = deps.transcripts;
  const notify = deps.notifyFailure;
  if (!transcripts || !notify) return;
  if (!shouldNotifyMissingReply(work)) return;
  const key = failureNoteKey(work, dispatchedAt);
  if (notedFailureKeys.has(key)) return;
  const path = wakeStreamPath(work);
  const windowMs = deps.silentWakeWindowMs ?? SILENT_WAKE_WINDOW_MS;
  const sleep = deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const watch: WakeWatch = {
    transcripts,
    client: deps.client,
    sessionName: sessionNameFor(work, process.env),
    path,
    windowMs,
    sleep,
    now,
  };

  if (await awaitWakeVerdict(watch, dispatchedAt) !== "silent") return;

  const retriedAt = new Date(now()).toISOString();
  let retryOutcome: string;
  try {
    retryOutcome = await retry();
  } catch (error) {
    const message = errorMessage(error);
    relayLog(
      `wake silent path=${path} windowMs=${windowMs} → retry failed: ${message}`,
    );
    await notifyDispatchFailure(
      work,
      deps,
      silentWakeDetail(
        work,
        windowMs,
        `retried once and could not be re-sent: ${message}`,
      ),
      dispatchedAt,
    );
    return;
  }
  relayLog(`wake silent path=${path} windowMs=${windowMs} → ${retryOutcome}`);
  if (await awaitWakeVerdict(watch, retriedAt) !== "silent") return;
  relayLog(`wake silent twice path=${path} → note`);
  await notifyDispatchFailure(
    work,
    deps,
    silentWakeDetail(
      work,
      windowMs,
      `retried once (${retryOutcome}) and stayed silent`,
    ),
    dispatchedAt,
  );
}

/**
 * Run the silence check in the background. Failures are logged, never thrown:
 * a detector problem must not fail a dispatch that succeeded.
 */
function scheduleSilenceCheck(
  work: AgentWork,
  deps: DispatchDeps,
  dispatchedAt: string,
  retry: () => Promise<string>,
): void {
  if (!deps.transcripts || !deps.notifyFailure) return;
  const schedule = deps.scheduleRecover ?? ((task) => {
    void task();
  });
  schedule(() =>
    notifyIfWakeStaysSilent(work, deps, dispatchedAt, retry).catch((error) => {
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
async function notifyDispatchFailure(
  work: AgentWork,
  deps: DispatchDeps,
  detail: string,
  dispatchedAt?: string,
  opts?: { undelivered?: boolean },
): Promise<void> {
  const notify = deps.notifyFailure;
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
  if (opts?.undelivered) await castFailureMarker(work, deps);
  if (!notify) return;
  try {
    await notify({
      projectId: work.projectId,
      mrIid: work.mrIid,
      role: work.role,
      message: dispatchFailureNote(
        work.role,
        redactToken(detail, relayRoleToken(work.role)),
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
async function castFailureMarker(
  work: AgentWork,
  deps: DispatchDeps,
): Promise<void> {
  const cast = deps.castMarker ??
    ((plan: WakeMarkerPlan) => castWakeMarker(plan, { log: relayLog }));
  const plan = failureMarkerPlan({ work });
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

function promptMeta(prompt: string): string {
  const first = prompt.replace(/\s+/g, " ").trim().slice(0, 80);
  const ellipsis = prompt.trim().length > 80 ? "…" : "";
  return `promptBytes=${Buffer.byteLength(prompt, "utf8")} preview=${JSON.stringify(first + ellipsis)}`;
}

/**
 * Create this role's session, folding the runtime's duplicate-name race in.
 *
 * Two wakes for one conversation can reach create together. Rig rejects the
 * second name, so whichever session won is prompted instead — unless it is
 * still creating, where a prompt would race the create itself. `acceptedSuffix`
 * names the role on the accepted line; the rest of the handling is the same for
 * every conversation-scoped role.
 */
async function createOrJoinSession(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
  name: string,
  create: () => Promise<RuntimeSession>,
  acceptedSuffix: string,
): Promise<RuntimeSession> {
  try {
    const created = await create();
    relayLog(
      `create accepted name=${name} id=${created.id} status=${created.status}${acceptedSuffix}`,
    );
    return created;
  } catch (error) {
    const message = errorMessage(error);
    if (/session name already exists/i.test(message)) {
      const existing = await deps.client.getByName(name);
      if (existing) {
        if (existing.status === "creating") {
          relayLog(
            `create raced name=${name} → skip prompt id=${existing.id} (still creating)`,
          );
          return existing;
        }
        relayLog(
          `create raced name=${name} → prompt id=${existing.id} status=${existing.status}`,
        );
        const session = await resumeIfParked(work, existing, deps);
        await deps.client.prompt(session, prompt);
        return session;
      }
    }
    console.error(`relay: create failed name=${name}: ${message}`);
    throw error;
  }
}

async function createStewardSession(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
): Promise<RuntimeSession> {
  const steward = stewardSessionParts(work, process.env);
  const name = steward.name;
  const host = deps.imageHost ?? "repo.slopkit.dev";
  const agent = agencyImageRef(work.role, host);
  relayLog(
    `create begin name=${name} agent=${agent} mode=${work.mode ?? "agent"} ` +
      `reason=${work.reason} ${promptMeta(prompt)}`,
  );
  const clone = { cloneUrl: steward.repoUrl, branch: steward.defaultBranch };
  relayLog(
    `create clone ok name=${name} url=${clone.cloneUrl} ref=${clone.branch} ` +
      `(steward)`,
  );
  const context = {
    conversationId: stewardConversationId(steward.date),
    projectId: steward.projectId,
    projectPath: steward.projectPath,
    role: "steward",
    date: steward.date,
    mode: "mention",
    ...wakeMarker(work),
    mentionProjectId: work.projectId,
    ...(work.projectPath ? { mentionProjectPath: work.projectPath } : {}),
    mrIid: work.mrIid,
    mrId: work.mrId,
    noteId: work.noteId,
    noteBody: work.noteBody,
    author: work.author,
    mrTitle: work.mrTitle,
    mrUrl: work.mrUrl,
  };
  const createEnv = stewardCreateEnv(process.env);
  return await createOrJoinSession(
    work,
    prompt,
    deps,
    name,
    () =>
      deps.client.create({
        name,
        agent,
        backend: "nix",
        work: { prompt, context },
        workdir: { kind: "clone", url: clone.cloneUrl, ref: clone.branch },
        ...(createEnv ? { env: createEnv } : {}),
      }),
    "",
  );
}

/**
 * The operator joins the steward on the explicit create/prompt API path: Rig's
 * trigger carries no create-time `env` (only `x-kit-session-env`), and the
 * operator must carry its PAT plus the memory group and the transcripts DSN. It
 * has no MR clone, so `resolveClone` is not applied here.
 *
 * The conversation key comes off the mentioning MR (`mentionConversationKey`),
 * so this never produces `agency-<projectId>-<iid>-operator`.
 */
async function createOperatorSession(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
): Promise<RuntimeSession> {
  const key = mentionConversationKey(work);
  const name = agencyOperatorSessionName(key);
  const agent = OPERATOR_AGENT;
  const repoUrl = operatorChatStackUrl();
  const branch = work.defaultBranch || "main";
  relayLog(
    `create begin name=${name} agent=${agent} mode=${work.mode ?? "agent"} ` +
      `reason=${work.reason} (operator) ${promptMeta(prompt)}`,
  );
  const context = {
    conversationId: operatorConversationId(key),
    role: "operator",
    mode: "mention",
    ...wakeMarker(work),
    mentionProjectId: work.projectId,
    ...(work.projectPath ? { mentionProjectPath: work.projectPath } : {}),
    mrIid: work.mrIid,
    mrId: work.mrId,
    noteId: work.noteId,
    noteBody: work.noteBody,
    author: work.author,
    mrTitle: work.mrTitle,
    mrUrl: work.mrUrl,
  };
  const createEnv = operatorCreateEnv(process.env, { ownerSession: name });
  return await createOrJoinSession(
    work,
    prompt,
    deps,
    name,
    () =>
      deps.client.create({
        name,
        agent,
        backend: "nix",
        work: { prompt, context },
        workdir: { kind: "clone", url: repoUrl, ref: branch },
        ...(createEnv ? { env: createEnv } : {}),
      }),
    " (operator)",
  );
}

/**
 * Create the indexer's conversation for a mention.
 *
 * The workdir is the mentioned project at its default branch, because the claim
 * being corrected is about that project's current tree. A source-branch clone
 * would let the session "verify" a claim against the change rather than against
 * the code the page describes.
 */
async function createIndexerSession(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
): Promise<RuntimeSession> {
  const name = sessionNameFor(work, process.env);
  const host = deps.imageHost ?? "repo.slopkit.dev";
  const agent = agencyImageRef(work.role, host);
  relayLog(
    `create begin name=${name} agent=${agent} mode=mention ` +
      `reason=${work.reason} ${promptMeta(prompt)}`,
  );
  const resolved = deps.resolveClone
    ? await deps.resolveClone(work)
    : await resolveCloneFromEnv(work);
  const branch = work.defaultBranch ?? "main";
  const clone = { cloneUrl: resolved.cloneUrl, branch };
  relayLog(
    `create clone ok name=${name} url=${clone.cloneUrl} ref=${clone.branch} ` +
      `(indexer)`,
  );
  const today = new Date(deps.now?.() ?? Date.now()).toISOString().slice(0, 10);
  const context = {
    conversationId: mentionConversationKey(work),
    projectId: work.projectId,
    ...(work.projectPath ? { projectPath: work.projectPath } : {}),
    role: "indexer",
    date: today,
    mode: "mention",
    ...wakeMarker(work),
    mentionProjectId: work.projectId,
    ...(work.projectPath ? { mentionProjectPath: work.projectPath } : {}),
    mrIid: work.mrIid,
    mrId: work.mrId,
    noteId: work.noteId,
    noteBody: work.noteBody,
    author: work.author,
    mrTitle: work.mrTitle,
    mrUrl: work.mrUrl,
  };
  const createEnv = indexerCreateEnv(process.env);
  return await createOrJoinSession(
    work,
    prompt,
    deps,
    name,
    () =>
      deps.client.create({
        name,
        agent,
        backend: "nix",
        work: { prompt, context },
        workdir: { kind: "clone", url: clone.cloneUrl, ref: clone.branch },
        ...(createEnv ? { env: createEnv } : {}),
      }),
    " (indexer)",
  );
}

/** What a conversation-scoped role adds to the shared create-or-prompt flow. */
type ConversationRoleSpec = {
  /** Create this role's session: name, agent, workdir, and create-time env. */
  createSession: (
    work: AgentWork,
    prompt: string,
    deps: DispatchDeps,
  ) => Promise<RuntimeSession>;
  /** The prompt that joins an existing session for this role. */
  mentionPrompt: (work: AgentWork, prompt: string) => string;
  /** The log suffix that names the role, `""` for the steward. */
  logSuffix: string;
};

const STEWARD_CONVERSATION: ConversationRoleSpec = {
  createSession: createStewardSession,
  mentionPrompt: stewardMentionPrompt,
  logSuffix: "",
};

const OPERATOR_CONVERSATION: ConversationRoleSpec = {
  createSession: createOperatorSession,
  mentionPrompt: operatorMentionPrompt,
  logSuffix: " (operator)",
};

const INDEXER_CONVERSATION: ConversationRoleSpec = {
  createSession: createIndexerSession,
  mentionPrompt: indexerMentionPrompt,
  logSuffix: " (indexer)",
};

/**
 * The create-or-prompt flow both conversation-scoped roles share.
 *
 * Neither role can use the trigger path: a create carries create-time env, and
 * there is no MR session to clone for. The relay looks the session up, creates
 * it when missing (scheduling the stuck-create recovery), and otherwise wakes
 * the parked session on its home first — a re-mention continues the same
 * conversation instead of failing the prompt and recreating. A prompt that
 * fails on a dead session is the one case that deletes and recreates.
 *
 * Only the session's own shape and its mention prompt differ, so they arrive as
 * `role`; the order and the failure handling are written once.
 */
async function dispatchConversationSession(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
  role: ConversationRoleSpec,
  obs: RelayObservability,
  event: Omit<RelayEvent, "at">,
): Promise<{ id: string; action: DispatchAction }> {
  const name = sessionNameFor(work, process.env);
  const existing = await deps.client.getByName(name);
  relayLog(
    `dispatch lookup name=${name} existing=${
      existing ? `id=${existing.id} status=${existing.status}` : "none"
    }${role.logSuffix}`,
  );
  if (!existing) {
    const created = await role.createSession(work, prompt, deps);
    relayLog(
      `dispatch done action=create name=${name} id=${created.id} ` +
        `status=${created.status}${role.logSuffix}`,
    );
    obs.recordEvent({
      ...event,
      action: "create",
      sessionName: name,
      sessionId: created.id,
      detail: `status=${created.status}`,
      ok: true,
    });
    if (created.status === "creating" || FAILED_STATUSES.has(created.status)) {
      const schedule = deps.scheduleRecover ?? ((task) => {
        void task();
      });
      schedule(() =>
        recoverIfCreateFails(work, prompt, deps, created).catch((error) => {
          const message = errorMessage(error);
          console.error(
            `relay: create recover failed name=${name} id=${created.id}: ${message}`,
          );
        })
      );
    }
    return { id: created.id, action: "create" };
  }
  const session = await resumeIfParked(work, existing, deps);
  const mentionPrompt = role.mentionPrompt(work, prompt);
  relayLog(
    `dispatch ${work.role} mention prompt name=${name} id=${session.id} ` +
      `mr=!${work.mrIid} ${promptMeta(mentionPrompt)}`,
  );
  try {
    await deps.client.prompt(session, mentionPrompt);
  } catch (error) {
    const message = errorMessage(error);
    if (FAILED_STATUSES.has(session.status)) {
      relayLog(
        `dispatch recreate name=${name} prompt failed on ${session.status} ` +
          `id=${session.id}: ${message}`,
      );
      await deps.client.delete(session.id);
      const created = await role.createSession(work, prompt, deps);
      relayLog(
        `dispatch done action=create name=${name} id=${created.id} ` +
          `status=${created.status} (recreated)`,
      );
      obs.recordEvent({
        ...event,
        action: "create",
        sessionName: name,
        sessionId: created.id,
        detail: `recreated after prompt fail status=${created.status}`,
        ok: true,
      });
      return { id: created.id, action: "create" };
    }
    console.error(
      `relay: prompt failed name=${name} id=${session.id}: ${message}`,
    );
    obs.recordEvent({
      ...event,
      action: "prompt",
      sessionName: name,
      sessionId: session.id,
      detail: message,
      ok: false,
    });
    throw error;
  }
  relayLog(
    `dispatch done action=prompt name=${name} id=${session.id}${role.logSuffix}`,
  );
  obs.recordEvent({
    ...event,
    action: "prompt",
    sessionName: name,
    sessionId: session.id,
    ok: true,
  });
  return { id: session.id, action: "prompt" };
}

/** What a human picked in the relay's start panel. */
export type OperatorStartInput = {
  projectId: string;
  /** Project path with namespace, when the panel knows it (the reply hint). */
  mrProjectPath?: string;
  /** MR iid when the start is about one MR; absent for a project-only start. */
  mrIid?: number;
  /** The picked MR as the panel already fetched it, so no second read is needed. */
  mr?: {
    title?: string;
    url?: string;
    author?: string;
    branch?: string;
    labels?: string[];
  };
  conversationId: string;
  /** The human's opening message; the start prompt is prepended to it. */
  prompt?: string;
};

export type OperatorStartResult = {
  action: "create" | "prompt";
  id: string;
  name: string;
};

/**
 * The prompt a relay start sends. `buildStartPrompt` is the CLI's text, taken
 * from its one home rather than re-declared here; this adds what the panel
 * knows and the CLI does not — the picked project, the picked MR, and the one
 * thing a project-only start cannot do.
 */
export function operatorStartPrompt(
  input: OperatorStartInput,
  conversationId: string,
): string {
  const lines = [
    buildStartPrompt(conversationId),
    `The human picked project id ${input.projectId} in the relay dashboard.`,
  ];
  if (input.mrIid && input.mrIid > 0) {
    lines.push(
      "The start picked one of its MRs; work on that MR and reply on it.",
      ...operatorMrContextLines({
        projectPath: input.mrProjectPath ?? input.projectId,
        mrIid: input.mrIid,
        mrTitle: input.mr?.title,
        mrUrl: input.mr?.url,
        author: input.mr?.author,
      }),
    );
    if (input.mr?.labels?.length) {
      lines.push(`Labels: ${input.mr.labels.join(", ")}`);
    }
    if (input.mr?.branch) lines.push(`Branch: ${input.mr.branch}`);
  } else {
    // `toolContextFromEnv` needs an MR iid, so this is the UI warning in words:
    // the session is live, but it has no MR to reply on until a mention or a
    // later start with an MR picks one.
    lines.push(
      "No MR was picked, so this session cannot reply on an MR: mr_comment has " +
        "no merge-request iid. Pick an MR the next time you start it, or wait " +
        "for an @kit-operator mention on one.",
    );
  }
  const opening = (input.prompt ?? "").trim();
  if (opening) lines.push("", opening);
  return lines.join("\n");
}

/**
 * Start (or continue) the conversation session from the relay dashboard.
 *
 * Shares `createOperatorSession`'s env, clone URL and MR context lines, and the
 * CLI's live-session rule (`isLiveStatus`): a live session is prompted, a parked
 * one is resumed on its home first so its transcript survives, and a dead one is
 * deleted before the recreate. Unlike the mention path it adds `CI_PROJECT_ID`
 * (and `CI_MERGE_REQUEST_IID` with an MR), because a relay-started session has
 * no webhook to inherit them from and `mr_comment` would otherwise address
 * whatever project the runtime defaulted to.
 */
export async function startOperatorSession(
  input: OperatorStartInput,
  deps: { client: RuntimeApi },
): Promise<OperatorStartResult> {
  const id = assertConversationId(input.conversationId);
  const name = agencyOperatorSessionName(id);
  const prompt = operatorStartPrompt(input, id);
  // The env is the mention path's helper output plus the two CI vars, applied
  // after it: the helper sets no `CI_*` var today, so this overrides nothing,
  // and staying second means a future forward there cannot silently redirect
  // `mr_comment`.
  const env: Record<string, string> = {
    ...operatorCreateEnv(process.env, { ownerSession: name }),
    CI_PROJECT_ID: input.projectId,
  };
  if (input.mrIid && input.mrIid > 0) {
    env.CI_MERGE_REQUEST_IID = String(input.mrIid);
  }
  relayLog(
    `start name=${name} project=${input.projectId} mr=${input.mrIid ?? "none"} ` +
      `${promptMeta(prompt)}`,
  );
  // The live / parked / dead rule is the CLI's, shared rather than copied: a
  // live session is prompted, a parked one resumed on its home (transcript
  // survives), a dead one deleted before the recreate.
  const result = await dispatchOperatorStart({
    client: deps.client as unknown as Parameters<
      typeof dispatchOperatorStart
    >[0]["client"],
    conversationId: id,
    repoUrl: operatorChatStackUrl(),
    defaultBranch: "main",
    prompt,
    env,
    context: {
      conversationId: operatorConversationId(id),
      role: "operator",
      mode: "start",
      projectId: input.projectId,
      ...(input.mrIid && input.mrIid > 0 ? { mrIid: input.mrIid } : {}),
    },
  });
  relayLog(
    `start accepted action=${result.action} name=${name} id=${result.id}`,
  );
  return { action: result.action, id: result.id, name };
}

/** The two roles on the create/prompt path share their recreate step. */
function createRoleSession(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
): Promise<RuntimeSession> {
  return work.role === "operator"
    ? createOperatorSession(work, prompt, deps)
    : createStewardSession(work, prompt, deps);
}

/**
 * Wake a parked session (`stopped` / `suspended` / `archived`) on its existing
 * home before a mention prompt. The harness transcript lives in that home, so
 * resuming continues the same conversation; recreating the session would drop
 * it. A resume failure is logged and the caller prompts the parked session
 * anyway, so the original error is what surfaces.
 */
async function resumeIfParked(
  work: AgentWork,
  session: RuntimeSession,
  deps: DispatchDeps,
): Promise<RuntimeSession> {
  if (!isResumableStatus(session.status)) return session;
  relayLog(
    `dispatch resume name=${session.name ?? session.id} id=${session.id} ` +
      `status=${session.status} role=${work.role}`,
  );
  try {
    return await deps.client.resume(session.id);
  } catch (error) {
    const message = errorMessage(error);
    console.error(
      `relay: resume failed name=${session.name ?? session.id} id=${session.id}: ${message}`,
    );
    return session;
  }
}

async function recoverIfCreateFails(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
  created: RuntimeSession,
): Promise<void> {
  const name = created.name ?? sessionNameFor(work, process.env);
  const sleep = deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  const now = deps.now ?? Date.now;
  const timeoutMs = deps.createReadyTimeoutMs ?? CREATE_READY_TIMEOUT_MS;
  const intervalMs = deps.createReadyIntervalMs ?? CREATE_READY_INTERVAL_MS;
  const start = now();
  let session = created;
  for (;;) {
    const latest = await deps.client.getByName(name);
    if (latest) session = latest;
    if (session.status !== "creating") break;
    if (now() - start >= timeoutMs) {
      relayLog(
        `create recover timeout name=${name} id=${session.id} still=creating`,
      );
      // ❌ belongs here: the session never came up, so no run could cast 👀.
      // Today only the conversation roles take the create path and their
      // predicate refuses the note (and this marker with it) first, so the
      // flag is the invariant written down for whoever needs it next.
      await notifyDispatchFailure(
        work,
        deps,
        "Flue service ready timeout",
        undefined,
        { undelivered: true },
      );
      return;
    }
    await sleep(intervalMs);
  }
  if (!FAILED_STATUSES.has(session.status)) return;
  const extra = "error" in session && typeof session.error === "string"
    ? ` error=${session.error}`
    : "";
  // A parked session keeps its home: resume it rather than delete and recreate.
  if (isResumableStatus(session.status)) {
    relayLog(
      `create recover resume name=${name} id=${session.id} ` +
        `status=${session.status}${extra}`,
    );
    try {
      const resumed = await deps.client.resume(session.id);
      await deps.client.prompt(resumed, prompt);
      return;
    } catch (error) {
      const message = errorMessage(error);
      relayLog(
        `create recover resume failed name=${name} id=${session.id}: ${message}`,
      );
      // Fall through to recreate.
    }
  }
  relayLog(
    `create recover recreate name=${name} id=${session.id} ` +
      `status=${session.status}${extra}`,
  );
  try {
    await deps.client.delete(session.id);
    await createRoleSession(work, prompt, deps);
  } catch (error) {
    const message = errorMessage(error);
    await notifyDispatchFailure(work, deps, message, undefined, {
      undelivered: true,
    });
    throw error;
  }
}

export async function wipeMrSessions(
  client: RuntimeApi,
  projectId: string,
  mrIid: number,
  opts?: { exceptRole?: string },
): Promise<number> {
  const prefix = agencySessionPrefix(projectId, mrIid);
  const keep = opts?.exceptRole ? `${prefix}${opts.exceptRole}` : null;
  const sessions = await client.list();
  const matches = sessions.filter((s) => {
    const name = s.name ?? "";
    return name.startsWith(prefix) && (keep === null || !name.startsWith(keep));
  });
  relayLog(
    `wipe begin project=${projectId} mr=!${mrIid} prefix=${prefix} ` +
      `matches=${matches.map((s) => s.name ?? s.id).join(",") || "(none)"}`,
  );
  for (const session of matches) {
    await client.delete(session.id);
    relayLog(`wipe deleted id=${session.id} name=${session.name ?? ""}`);
  }
  return matches.length;
}

/** Trigger a session upsert; on a pinned-dead 409, delete and retry once. */
async function triggerWork(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
): Promise<{ id: string; action: "trigger" }> {
  const name = sessionNameFor(work, process.env);
  const payload = mrPayload(work, prompt);
  const env = roleSessionEnv(work.role);
  const input: TriggerInput = {
    agent: agencyLeaf(work.role),
    sessionName: name,
    payload,
    ...(env ? { env } : {}),
  };
  if (deps.resolveClone) {
    try {
      const clone = await deps.resolveClone(work);
      input.workdirClone = clone.cloneUrl;
      input.workdirRef = clone.branch;
      const depth = cloneDepthForRole(work.role);
      if (depth !== undefined) input.workdirDepth = String(depth);
      relayLog(
        `trigger clone ok name=${name} url=${clone.cloneUrl} ref=${clone.branch}` +
          ` depth=${depth ?? "default"}`,
      );
    } catch (error) {
      const message = errorMessage(error);
      console.error(`relay: trigger clone failed name=${name}: ${message}`);
      throw error;
    }
  }
  relayLog(
    `trigger begin name=${name} agent=${input.agent} ${promptMeta(prompt)}`,
  );
  // Rig creates the session inline, so a heavy agent image (tester) can exceed
  // Cloudflare's 100s origin timeout (524). Retry transient failures: the first
  // attempt warms the store closure, so a later attempt lands.
  const sleep = deps.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let result = await deps.client.trigger(input);
  for (
    let attempt = 2;
    !result.ok && isTransientTriggerStatus(result.status) &&
    attempt <= TRIGGER_RETRY_ATTEMPTS;
    attempt++
  ) {
    const delay = TRIGGER_RETRY_BACKOFF_MS[attempt - 2] ??
      TRIGGER_RETRY_BACKOFF_MS.at(-1)!;
    relayLog(
      `trigger transient name=${name} status=${result.status} → ` +
        `retry ${attempt}/${TRIGGER_RETRY_ATTEMPTS} in ${delay}ms`,
    );
    await sleep(delay);
    result = await deps.client.trigger(input);
  }
  if (result.ok) {
    relayLog(
      `trigger accepted name=${name} status=${result.status} session=${result.session ?? "(none)"}`,
    );
    return { id: result.session ?? name, action: "trigger" };
  }
  if (result.status === 409) {
    relayLog(
      `trigger rejected 409 name=${name} → delete and retry once`,
    );
    const existing = await deps.client.getByName(name);
    if (existing) await deps.client.delete(existing.id);
    const retry = await deps.client.trigger(input);
    if (retry.ok) {
      relayLog(`trigger retry ok name=${name} session=${retry.session ?? "(none)"}`);
      return { id: retry.session ?? name, action: "trigger" };
    }
    throw new Error(`trigger retry failed name=${name} status=${retry.status}`);
  }
  throw new Error(`trigger failed name=${name} status=${result.status}`);
}

export async function dispatchAgentWork(
  work: AgentWork,
  deps: DispatchDeps,
): Promise<{ id: string; action: DispatchAction }> {
  const result = await dispatchWork(work, deps);
  await recordSessionIndex(work, result.action, deps);
  return result;
}

/** Actions that resolved a session for this MR; a skip or a wipe resolved none. */
const INDEXED_ACTIONS: ReadonlySet<DispatchAction> = new Set([
  "create",
  "prompt",
  "trigger",
]);

/**
 * Add this wake's line to the MR description's session index.
 *
 * Runs after the dispatch outcome is known, so a failed dispatch gains no line
 * and a delivered wake reports as delivered whatever the description write
 * does. Only MR-named sessions are indexed: `parseAgencySessionName` is the one
 * definition of that shape, and it rejects the conversation- and day-scoped
 * names (operator, steward) the index deliberately leaves out.
 */
async function recordSessionIndex(
  work: AgentWork,
  action: DispatchAction,
  deps: DispatchDeps,
): Promise<void> {
  const record = deps.recordSession;
  if (!record || !INDEXED_ACTIONS.has(action) || !(work.mrIid > 0)) return;
  const sessionName = sessionNameFor(work, process.env);
  const ref = parseAgencySessionName(sessionName);
  if (!ref || ref.mrIid !== work.mrIid || ref.projectId !== work.projectId) {
    return;
  }
  try {
    await record({
      projectId: work.projectId,
      mrIid: work.mrIid,
      role: work.role,
      sessionName,
    });
  } catch (error) {
    relayLog(
      `session index skipped name=${sessionName} reason=${errorMessage(error)}`,
    );
  }
}

async function dispatchWork(
  work: AgentWork,
  deps: DispatchDeps,
): Promise<{ id: string; action: DispatchAction }> {
  const obs = getRelayObservability();
  const baseEvent = {
    kind: "dispatch",
    projectId: work.projectId,
    mrIid: work.mrIid,
    role: work.role,
    // The wake's reason travels with every event it records, so an
    // operator-requested run (`operator_note`) is distinguishable from a
    // person's comment (`human_note`) after the fact, not only in the log.
    reason: work.reason,
  };
  relayLog(
    `dispatch begin project=${work.projectId} mr=!${work.mrIid} ` +
      `role=${work.role} mode=${work.mode ?? "agent"} reason=${work.reason}`,
  );
  if (work.mode === "wipe" || work.role === "wipe") {
    const n = await wipeMrSessions(
      deps.client,
      work.projectId,
      work.mrIid,
    );
    relayLog(
      `dispatch done action=wipe project=${work.projectId} mr=!${work.mrIid} deleted=${n}`,
    );
    obs.recordEvent({
      ...baseEvent,
      action: "wipe",
      detail: `deleted=${n}`,
      ok: true,
    });
    return { id: `wipe-${n}`, action: "wipe" };
  }

  let prompt = work.message;
  const preflight = deps.preflight;
  // The steward and the operator are not MR-scoped: a re-mention is the normal
  // way to hand them more work, so the `kit-<role>`-note latch must not skip it.
  // (That latch is about dispatch loops; `resolve-roles.ts`'s "never
  // label-driven" is a separate rule about how the role is resolved.)
  if (
    preflight && !isConversationRole(work.role) &&
    work.mode !== "split" &&
    work.mode !== "epic-split"
  ) {
    const decision = await preflight(work);
    if (decision.skip) {
      relayLog(
        `dispatch skip project=${work.projectId} mr=!${work.mrIid} ` +
          `role=${work.role} reason=${decision.reason}`,
      );
      obs.recordEvent({
        ...baseEvent,
        action: "skip",
        sessionName: sessionNameFor(work, process.env),
        detail: decision.reason,
        ok: true,
      });
      return { id: "skip", action: "skip" };
    }
    prompt = decision.message;
    // Which explicit request unlocked the latch, when one did: a pipeline
    // result, the re-drive and the operator's mention all pass it, and a reader
    // has to be able to tell a nightly wake from a person's.
    const unlockedBy = work.pipelineResult
      ? "pipeline_result"
      : work.redrive
      ? "nightly_redrive"
      : work.requestedByOperator
      ? "operator_mention"
      : "none";
    relayLog(
      `dispatch preflight ok project=${work.projectId} mr=!${work.mrIid} ` +
        `role=${work.role} priorSuccessAt=${decision.priorSuccessAt ?? "none"} ` +
        `unlockedBy=${unlockedBy} ${promptMeta(prompt)}`,
    );
  } else if (work.mode === "split" || work.mode === "epic-split") {
    relayLog(
      `dispatch preflight bypassed mode=${work.mode} role=${work.role}`,
    );
  } else if (isConversationRole(work.role)) {
    relayLog(
      `dispatch preflight bypassed role=${work.role} ` +
        `(conversation-scoped; a re-mention must not latch)`,
    );
  }

  const consume = deps.consumeColdStart ?? consumeColdStartHint;
  if (consume(work.projectId, work.mrIid)) {
    relayLog(
      `dispatch cold-start prepend project=${work.projectId} mr=!${work.mrIid}`,
    );
    prompt = [
      "This MR was closed or merged and then reopened. The previous session was wiped.",
      "Start cold: re-read the plan and notes, do not assume prior sandbox state.",
      "",
      prompt,
    ].join("\n");
  }

  // Stamped once per wake, before the dispatch attempt: it seeds the silence
  // window *and* the failure-note key, so the throw path and the detector agree
  // on which wake they are talking about (and two wakes on one MR differ).
  const dispatchedAt = new Date(deps.now?.() ?? Date.now()).toISOString();
  try {
    // A conversation-scoped role needs create-time env (the role's PAT, the
    // operator's memory DSN) that a trigger cannot set, so it stays on the
    // create/prompt API path. Neither role has an MR session to clone for.
    if (work.role === "steward") {
      return await dispatchConversationSession(
        work,
        prompt,
        deps,
        STEWARD_CONVERSATION,
        obs,
        baseEvent,
      );
    }
    if (work.role === "operator") {
      return await dispatchConversationSession(
        work,
        prompt,
        deps,
        OPERATOR_CONVERSATION,
        obs,
        baseEvent,
      );
    }
    if (work.role === "indexer") {
      return await dispatchConversationSession(
        work,
        prompt,
        deps,
        INDEXER_CONVERSATION,
        obs,
        baseEvent,
      );
    }

    const triggered = await triggerWork(work, prompt, deps);
    relayLog(
      `dispatch done action=trigger name=${triggered.id}`,
    );
    obs.recordEvent({
      ...baseEvent,
      action: "trigger",
      sessionName: triggered.id,
      ok: true,
    });
    // Watch the conversation for the visible reply: a wake the runtime took and
    // left silent posts its note (option (a)). Scheduled, not awaited — the
    // webhook must not hold the connection for the window.
    scheduleSilenceCheck(work, deps, dispatchedAt, () =>
      retryTriggeredWake(work, prompt, deps));
    return triggered;
  } catch (error) {
    const message = errorMessage(error);
    await notifyDispatchFailure(work, deps, message, dispatchedAt, {
      undelivered: true,
    });
    throw error;
  }
}

/**
 * A `TranscriptReader` backed by the Flue Postgres DSN the group already ships
 * (`FLUE_DATABASE_URL`). One pool for the process: reads are small counts on an
 * indexed path, and creating a pool per wake would leak connections on a busy
 * webhook.
 *
 * Returns `undefined` when no DSN is configured — the detector is then simply
 * off, and only a failed dispatch or an unready session posts a note.
 */
export function transcriptReaderFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  queryFn?: QueryFn,
): TranscriptReader | undefined {
  if (queryFn) {
    return {
      streamEntriesSince: (path, sinceIso) =>
        streamEntriesSince(queryFn, path, sinceIso),
    };
  }
  const dsn = (env.FLUE_DATABASE_URL || env.DATABASE_URL || "").trim();
  if (!dsn) return undefined;
  const pool = () => {
    relayPool ??= new Pool({ connectionString: dsn, max: 2 });
    return relayPool;
  };
  return {
    streamEntriesSince: (path, sinceIso) =>
      streamEntriesSince(
        (sql, params) => pool().query(sql, params as never[]),
        path,
        sinceIso,
      ),
  };
}

/** Default clone resolver using RELAY_GITLAB_TOKEN / GITLAB_TOKEN. */
export async function resolveCloneFromEnv(
  work: AgentWork,
  env: NodeJS.ProcessEnv = process.env,
): Promise<{ cloneUrl: string; branch: string }> {
  const { apiUrl, token } = gitlabEnvConfig(env);
  if (!token) {
    throw new Error("GITLAB_TOKEN required to resolve MR clone URL");
  }
  const branch =
    work.mode === "split" || work.mode === "epic-split" ? "target" : "source";
  return resolveJobClone({
    projectId: work.projectId,
    mrIid: work.mrIid,
    apiUrl,
    token,
    branch,
    ...(work.defaultBranch ? { defaultBranch: work.defaultBranch } : {}),
  });
}
