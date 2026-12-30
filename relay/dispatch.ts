import { errorMessage } from "../src/errors.ts";
import {
  assertConversationId,
  operatorConversationId,
  stewardConversationId,
} from "../src/agent-ci/conversation-id.ts";
import {
  streamEntriesSince,
  type QueryFn,
} from "../src/tools/core/session-transcripts.ts";
import type { PreflightDecision } from "../src/agent-ci/preflight.ts";
import { consumeColdStartHint } from "../src/relay/cold-start.ts";
import { gitlabEnvConfig } from "../src/gitlab/env.ts";
import {
  cloneDepthForRole,
  resolveJobClone,
  type CloneUrlCache,
} from "../src/relay/clone.ts";
import { forgeFromEnv, forgeKindFromEnv, gitHubRepoOf } from "../src/forge/from-env.ts";
import { forgeText } from "../src/forge/vocabulary.ts";
import { utcDay } from "../src/util/day.ts";
import { GITHUB_WEB_URL } from "../src/github/http.ts";
import type { AgentWork } from "../src/relay/types.ts";
import {
  relayRoleToken,
  type WakeMarkerOutcome,
  type WakeMarkerPlan,
} from "../src/relay/wake-markers.ts";
import { isConversationRole, wakeMarker } from "../src/relay/wake-delivery.ts";
import {
  notifyDispatchFailure,
  scheduleSilenceCheck,
  transcriptReadPool,
  type TranscriptReader,
  type WakeFailureReport,
  type WakeRetryResult,
  type WakeSilenceOptions,
} from "./wake-silence.ts";
import { classifyProviderRefusal } from "../src/runtime/provider-refusal.ts";
import type { RuntimeSession } from "@slopkit/runtime-client";
import { roleCreateEnv } from "../src/runtime/role-env.ts";
import { roleAgentName } from "../src/runtime/rig-tokens.ts";
import { mintOperatorControlToken, refreshOperatorControlToken } from "../src/runtime/rig-mint.ts";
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
import { withRetry } from "../src/gitlab/retry.ts";
import { WAKE_PATIENCE } from "../src/agent-ci/wake-context.ts";
import { isRuntimeUnreachable } from "../src/runtime/dispatch-retry.ts";
import { getRelayObservability } from "./observability.ts";
import { waitForRuntime, wakeSleep, withStopCause, type WakeTries } from "./runtime-wait.ts";
import {
  indexerMentionPrompt,
  mrPayload,
  operatorMrContextLines,
  operatorMentionPrompt,
  stewardMentionPrompt,
} from "./prompts.ts";
import {
  CREATE_READY_TIMEOUT_MS,
  createOrJoinSession,
  dispatchConversationSession,
  resumeIfParked,
  wipeMrSessions,
  type ConversationRoleSpec,
  type SessionCreateRequest,
  type SessionLifecycleDeps,
  type SessionOutcome,
} from "./session-lifecycle.ts";

export type DispatchAction = "create" | "prompt" | "trigger" | "wipe" | "skip";

/**
 * Create input for the supervisor API, matching the runtime contract.
 *
 * The fields live once, in the lifecycle module that makes the relay's own
 * creates; the API route may also create without a name, which the relay's
 * callers never do.
 */
export type CreateSessionInputWithEnv =
  & Omit<SessionCreateRequest, "name">
  & { name?: string };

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


import {
  agencyOperatorSessionName,
  agencySessionNameFor,
  agencyStewardSessionDay,
  isLiveStatus,
  isResumableStatus,
  mentionConversationKey,
  parseAgencySessionName,
} from "../src/runtime/session.ts";

/**
 * Moved with the silence rule; the webhook server and the operator API import
 * the type from here, so its address is part of their contract.
 */
export type { TranscriptReader };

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
 * With an MR it is `<mrIid>-<projectId>` — the same key the runtime session
 * module derives for a mention (`mentionConversationKey`), so a start on an MR
 * that was already mentioned joins that conversation instead of starting a
 * second one for the same work. Intended.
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

/** The steward's create-time settings: the clone it works in and the project it reports as. */
function stewardCreateSettings(work: AgentWork, env: NodeJS.ProcessEnv) {
  return {
    repoUrl: env.KIT_AGENCY_REPO_URL ||
      "https://gitlab.techtailors.net/slopkit/agency.git",
    projectId: env.KIT_AGENCY_PROJECT_ID || "",
    projectPath: env.KIT_AGENCY_PROJECT_PATH || "slopkit/agency",
    defaultBranch: work.defaultBranch || "main",
  };
}

export function agencyImageRef(role: string, host = "repo.slopkit.dev"): string {
  return `${host}/agency-${role}:latest`;
}

/** `mintOperatorControlToken` for operator session `session`. */
const mintControl = (env: NodeJS.ProcessEnv, session: string) => mintOperatorControlToken(env, fetch, session);

export type DispatchDeps = {
  client: RuntimeApi;
  /**
   * The handler's environment: role tokens, create-time forwards, the memory
   * group. A connection's handler passes its own, so nothing in the dispatch
   * falls back to the process env and another tenant's credentials. Absent
   * means `process.env`.
   */
  env?: NodeJS.ProcessEnv;
  preflight?: (work: AgentWork) => Promise<PreflightDecision>;
  resolveClone?: (work: AgentWork) => Promise<{ cloneUrl: string; branch: string }>;
  /**
   * The wake's MR as it is now, read once before a silent wake whose session is
   * gone is sent again. Absent, `null` or a throw means unknown: it is sent.
   */
  readMr?: (work: AgentWork) => Promise<{ state: string } | null>;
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
  /**
   * Mints the operator session's control token (`rig-mint.ts`). Default:
   * `mintOperatorControlToken` against the handler env's runtime. Tests stub
   * it so no request leaves the process.
   */
  mintControlToken?: (env: NodeJS.ProcessEnv, session: string) => Promise<string | undefined>;
  /**
   * Hands a running operator session a fresh control token before it is
   * prompted again (`refreshOperatorControlToken`). Tests stub it.
   */
  refreshControlToken?: (env: NodeJS.ProcessEnv, session: { id: string; name: string }) => Promise<unknown>;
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
   * wake silent. Defaults to the silence module's `SILENT_WAKE_WINDOW_MS`.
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


// Rig creates sessions inline. A heavy agent image (tester's agent-browser)
// can exceed Cloudflare's 100s origin timeout (524); retry so the warmed store
// closure lets a later attempt land. An unreachable runtime (503, no origin) is
// not counted here: `waitForRuntime` waits a rollout out.
const TRIGGER_RETRY_ATTEMPTS = 3;
const TRIGGER_RETRY_BACKOFF_MS = [5_000, 20_000];

function isTransientTriggerStatus(status: number): boolean {
  // 0 = network/aborted request; 429 = rate limited; 5xx includes CF 524.
  return status === 0 || status === 429 || status >= 500;
}

/** A trigger the runtime was not there to take; `status` makes it retryable. */
class TriggerUnreachableError extends Error {
  status: number;
  constructor(name: string, status: number) {
    super(`trigger failed name=${name} status=${status}`);
    this.name = "TriggerUnreachableError";
    this.status = status;
  }
}

function relayLog(message: string): void {
  console.log(`relay: ${message}`);
}

/** Where an undelivered wake's note and ❌ go, from the dispatcher's deps. */
function wakeFailure(
  work: AgentWork,
  deps: DispatchDeps,
): WakeFailureReport {
  return {
    work,
    notifyFailure: deps.notifyFailure,
    castMarker: deps.castMarker,
    ...(deps.env ? { env: deps.env } : {}),
  };
}

/**
 * One wake's watch inputs, from the dispatcher's dependency object.
 *
 * The session name is resolved here — the runtime module's derivation, on this
 * process's env — so the rule receives it as data and task 4 can move the
 * derivation without reopening the module. The create-ready budget is the same
 * number the recovery ladder waits out, so a `creating` session is called stuck
 * by both at the same instant.
 */
function wakeSilence(
  work: AgentWork,
  deps: DispatchDeps,
): WakeSilenceOptions {
  return {
    ...wakeFailure(work, deps),
    sessionName: agencySessionNameFor(work),
    readSession: (name) => deps.client.getByName(name),
    createReadyTimeoutMs: deps.createReadyTimeoutMs ?? CREATE_READY_TIMEOUT_MS,
    transcripts: deps.transcripts,
    now: deps.now,
    sleep: deps.sleep,
    windowMs: deps.silentWakeWindowMs,
    schedule: deps.scheduleRecover,
  };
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
 * found. An absent (or unrecoverable) session is triggered again, unless the MR
 * merged or closed after the wake: its wipe is what removed the session, and a
 * new one would only read everything to report that. A prompt
 * refused with a replaceable provider or session fault deletes the named
 * session and triggers a fresh one with the same wake; a billing refusal makes
 * no session call and returns the provider's answer for the note.
 *
 * The one `creating` session that reaches here is a create that already outlived
 * its ready budget (`wake-silence.ts`'s `awaitWakeVerdict` only calls it silent
 * in that case). It is prompted anyway, which is the only re-send available: the
 * create is presumed dead, so the prompt is either queued for a session that
 * lands (the wake then runs twice, once for the create's own prompt and once for
 * this one) or rejected, and the retry reports "could not be re-sent". Both are
 * accepted over telling the MR nothing. `createStewardSession` deliberately does
 * the opposite for a create still inside its budget — it skips the prompt rather
 * than risk a double delivery — so this branch is not a template for the create
 * paths.
 */
async function retryTriggeredWake(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
): Promise<WakeRetryResult> {
  const name = agencySessionNameFor(work);
  const existing = await deps.client.getByName(name);
  // Live means a turn can take another prompt where it stands: `idle` (the turn
  // ended), or `creating` when the create has already blown its ready budget —
  // the only reason the verdict lets that status through to here.
  if (existing && isLiveStatus(existing.status)) {
    try {
      await deps.client.prompt(existing, prompt);
      return { outcome: `prompted the ${existing.status} session` };
    } catch (error) {
      return await retryAfterPromptRefused(work, prompt, deps, existing, error);
    }
  }
  if (existing && isResumableStatus(existing.status)) {
    const resumed = await resumeIfParked(
      work,
      existing,
      lifecycleDeps(work, deps),
    );
    try {
      await deps.client.prompt(resumed, prompt);
      return { outcome: "prompted the resumed session" };
    } catch (error) {
      return await retryAfterPromptRefused(work, prompt, deps, resumed, error);
    }
  }
  const finished = await finishedSinceWake(work, deps);
  if (finished) {
    return { outcome: `not sent again: the MR is ${finished}`, stopped: true };
  }
  await triggerWork(work, prompt, deps);
  return { outcome: "triggered the session again" };
}

/**
 * `merged` or `closed` when the MR reached that state after the wake was sent,
 * else null. An unreadable MR is null too, so a GitLab outage cannot lose a wake.
 */
async function finishedSinceWake(
  work: AgentWork,
  deps: DispatchDeps,
): Promise<string | null> {
  if (work.mrNotOpenAtWake || !deps.readMr) return null;
  try {
    const state = (await deps.readMr(work))?.state;
    return state === "merged" || state === "closed" ? state : null;
  } catch (error) {
    relayLog(
      `wake retry could not read the MR project=${work.projectId} ` +
        `mr=!${work.mrIid}: ${errorMessage(error)}`,
    );
    return null;
  }
}

/**
 * Decide what a refused retry prompt means.
 *
 * A replaceable provider or session fault is answered by deleting the named
 * session once and triggering a fresh one with the same work, prompt, clone and
 * environment. A billing refusal is permanent for this key, so it ends the wait
 * with the provider's answer and touches no session. Anything else keeps the
 * existing behaviour: the throw reaches the silence check, which posts the
 * could-not-be-sent note. A delete that throws stops before the trigger and
 * keeps that same path.
 */
async function retryAfterPromptRefused(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
  session: { id: string },
  error: unknown,
): Promise<WakeRetryResult> {
  const refusal = classifyProviderRefusal(error);
  if (refusal === "billing") {
    return { outcome: "provider refused: insufficient balance", refused: true };
  }
  if (refusal !== "replaceable") throw error;
  await deps.client.delete(session.id);
  await triggerWork(work, prompt, deps);
  return {
    outcome: "replaced the session",
    replacedAt: new Date(deps.now?.() ?? Date.now()).toISOString(),
  };
}


function promptMeta(prompt: string): string {
  const first = prompt.replace(/\s+/g, " ").trim().slice(0, 80);
  const ellipsis = prompt.trim().length > 80 ? "…" : "";
  return `promptBytes=${Buffer.byteLength(prompt, "utf8")} preview=${JSON.stringify(first + ellipsis)}`;
}

/**
 * The context every mention session carries, whatever role it is for: which
 * note and merge request woke it, and the wake markers that say so.
 *
 * The three mention paths — steward, operator, indexer — add their own
 * conversation id, role and project fields. This is the half that must never
 * differ between them: the preflight latch reads the note id, and the marker
 * caster reads the note id and the MR. A field added here reaches all three.
 */
function mentionContext(work: AgentWork): Record<string, unknown> {
  return {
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
}

/** What a conversation role's create request carries beyond the shared shape. */
type ConversationCreateSettings = {
  agent: string;
  context: Record<string, unknown>;
  cloneUrl: string;
  branch: string;
  createEnv?: Record<string, string>;
  logSuffix: string;
  /** Runs before a raced-create prompt (a fresh control token). */
  beforePrompt?: (session: RuntimeSession) => Promise<unknown>;
};

/** The create-or-join request every conversation-scoped role shares. */
async function createConversationSession(
  work: AgentWork,
  prompt: string,
  name: string,
  settings: ConversationCreateSettings,
  lifecycle: SessionLifecycleDeps,
): Promise<RuntimeSession> {
  return await createOrJoinSession(
    work,
    name,
    {
      agent: settings.agent,
      backend: "nix",
      work: { prompt, context: settings.context },
      workdir: {
        kind: "clone",
        url: settings.cloneUrl,
        ref: settings.branch,
      },
      ...(settings.createEnv ? { env: settings.createEnv } : {}),
    },
    {
      prompt,
      logSuffix: settings.logSuffix,
      ...(settings.beforePrompt ? { beforePrompt: settings.beforePrompt } : {}),
    },
    lifecycle,
  );
}

async function createStewardSession(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
  lifecycle: SessionLifecycleDeps,
  name: string,
): Promise<RuntimeSession> {
  const env = deps.env ?? process.env;
  const day = agencyStewardSessionDay({ env });
  const steward = stewardCreateSettings(work, env);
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
    conversationId: stewardConversationId(day.date),
    projectId: steward.projectId,
    projectPath: steward.projectPath,
    role: "steward",
    date: day.date,
    ...mentionContext(work),
  };
  const createEnv = stewardCreateEnv(env);
  return await createConversationSession(
    work,
    prompt,
    name,
    {
      agent,
      context,
      cloneUrl: clone.cloneUrl,
      branch: clone.branch,
      ...(createEnv ? { createEnv } : {}),
      logSuffix: "",
    },
    lifecycle,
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
  lifecycle: SessionLifecycleDeps,
  name: string,
): Promise<RuntimeSession> {
  const key = mentionConversationKey(work);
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
    ...mentionContext(work),
  };
  const relayEnv = deps.env ?? process.env;
  const createEnv = operatorCreateEnv(relayEnv, {
    ownerSession: name,
    controlToken: await (deps.mintControlToken ?? mintControl)(relayEnv, name),
  });
  return await createConversationSession(
    work,
    prompt,
    name,
    {
      agent,
      context,
      cloneUrl: repoUrl,
      branch,
      ...(createEnv ? { createEnv } : {}),
      logSuffix: " (operator)",
      beforePrompt: (session) =>
        (deps.refreshControlToken ?? refreshOperatorControlToken)(relayEnv, { id: session.id, name }),
    },
    lifecycle,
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
  lifecycle: SessionLifecycleDeps,
  name: string,
): Promise<RuntimeSession> {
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
  const today = utcDay(deps.now?.() ?? Date.now());
  const context = {
    conversationId: mentionConversationKey(work),
    projectId: work.projectId,
    ...(work.projectPath ? { projectPath: work.projectPath } : {}),
    role: "indexer",
    date: today,
    ...mentionContext(work),
  };
  const createEnv = indexerCreateEnv(deps.env ?? process.env, {
    projectPath: work.projectPath,
  });
  return await createConversationSession(
    work,
    prompt,
    name,
    {
      agent,
      context,
      cloneUrl: clone.cloneUrl,
      branch: clone.branch,
      ...(createEnv ? { createEnv } : {}),
      logSuffix: " (indexer)",
    },
    lifecycle,
  );
}

/**
 * Bind the steward's create request and mention prompt.
 *
 * The module owns the create-or-prompt flow; what a session is created *with*
 * stays here, beside the environment reads it needs.
 */
function stewardConversation(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
  lifecycle: SessionLifecycleDeps,
): ConversationRoleSpec {
  const name = agencySessionNameFor(work);
  return {
    name,
    logSuffix: "",
    mentionPrompt: (message) => stewardMentionPrompt(work, message),
    createSession: () =>
      createStewardSession(work, prompt, deps, lifecycle, name),
  };
}

/** Bind the operator's create request and mention prompt. */
function operatorConversation(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
  lifecycle: SessionLifecycleDeps,
): ConversationRoleSpec {
  const name = agencySessionNameFor(work);
  return {
    name,
    logSuffix: " (operator)",
    mentionPrompt: (message) => operatorMentionPrompt(work, message),
    createSession: () =>
      createOperatorSession(work, prompt, deps, lifecycle, name),
    beforePrompt: (session) =>
      (deps.refreshControlToken ?? refreshOperatorControlToken)(deps.env ?? process.env, { id: session.id, name }),
  };
}

/** Bind the indexer's create request and mention prompt. */
function indexerConversation(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
  lifecycle: SessionLifecycleDeps,
): ConversationRoleSpec {
  const name = agencySessionNameFor(work);
  return {
    name,
    logSuffix: " (indexer)",
    mentionPrompt: (message) => indexerMentionPrompt(work, message),
    createSession: () =>
      createIndexerSession(work, prompt, deps, lifecycle, name),
  };
}

/**
 * The conversation role this wake names.
 *
 * The three members of `isConversationRole` are named, and anything else throws:
 * a fourth conversation role added to that set without a binding here must fail
 * the wake, not quietly create a steward session under the wrong name.
 */
function conversationRole(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
  lifecycle: SessionLifecycleDeps,
): ConversationRoleSpec {
  switch (work.role) {
    case "steward":
      return stewardConversation(work, prompt, deps, lifecycle);
    case "operator":
      return operatorConversation(work, prompt, deps, lifecycle);
    case "indexer":
      return indexerConversation(work, prompt, deps, lifecycle);
    default:
      throw new Error(
        `relay: ${work.role} is not a conversation role; isConversationRole and conversationRole disagree`,
      );
  }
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
        "for an @bot-operator mention on one.",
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
  deps: {
    client: RuntimeApi;
    mintControlToken?: (env: NodeJS.ProcessEnv, session: string) => Promise<string | undefined>;
    refreshControlToken?: (env: NodeJS.ProcessEnv, session: { id: string; name: string }) => Promise<unknown>;
  },
): Promise<OperatorStartResult> {
  const id = assertConversationId(input.conversationId);
  const name = agencyOperatorSessionName(id);
  const prompt = operatorStartPrompt(input, id);
  // The env is the mention path's helper output plus the two CI vars, applied
  // after it: the helper sets no `CI_*` var today, so this overrides nothing,
  // and staying second means a future forward there cannot silently redirect
  // `mr_comment`.
  const env = async (): Promise<Record<string, string>> => ({
    ...operatorCreateEnv(process.env, {
      ownerSession: name,
      controlToken: await (deps.mintControlToken ?? mintControl)(process.env, name),
    }),
    CI_PROJECT_ID: input.projectId,
    ...(input.mrIid && input.mrIid > 0 ? { CI_MERGE_REQUEST_IID: String(input.mrIid) } : {}),
  });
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
    beforePrompt: (session) =>
      (deps.refreshControlToken ?? refreshOperatorControlToken)(process.env, { id: session.id, name }),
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

/**
 * Everything the session-lifecycle module reads, bound to this wake.
 *
 * The module owns what the runtime does; this binds the things it must not
 * reach for itself: the relay's log sink and `promptMeta` formatter (one copy
 * each), the silence module's failure poster for *this* wake (so the
 * at-most-once registry and the ❌ stay in one home), and the injected clock,
 * sleep and create-ready budget.
 */
function lifecycleDeps(
  work: AgentWork,
  deps: DispatchDeps,
): SessionLifecycleDeps {
  return {
    client: deps.client,
    relayLog,
    promptMeta,
    notifyFailure: (detail, opts) =>
      notifyDispatchFailure(wakeFailure(work, deps), detail, undefined, opts),
    ...(deps.scheduleRecover ? { scheduleRecover: deps.scheduleRecover } : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    ...(deps.now ? { now: deps.now } : {}),
    ...(deps.createReadyTimeoutMs !== undefined
      ? { createReadyTimeoutMs: deps.createReadyTimeoutMs }
      : {}),
    ...(deps.createReadyIntervalMs !== undefined
      ? { createReadyIntervalMs: deps.createReadyIntervalMs }
      : {}),
  };
}

/**
 * Trigger a session upsert; on a pinned-dead 409, delete and retry once.
 *
 * `sentAt` is when the first trigger the runtime may have taken went out. A
 * wait for the runtime can take minutes, in which an earlier turn still writes;
 * the silence window starts here so that output is not read as this wake's.
 */
async function triggerWork(
  work: AgentWork,
  prompt: string,
  deps: DispatchDeps,
): Promise<{ id: string; action: "trigger"; sentAt: string }> {
  const name = agencySessionNameFor(work);
  const payload = mrPayload(work, prompt);
  // The token lookup stays here: `KIT_TOKEN_<ROLE>` is the relay's spelling of
  // a role's PAT, while a daily lane names its own variable at its call site.
  // `omit-env` is this path's empty answer — a role with no PAT gets no env at
  // all, not a group-only payload.
  const env = roleCreateEnv({
    role: work.role,
    ...(work.projectPath ? { projectPath: work.projectPath } : {}),
    token: await relayRoleToken(work.role, deps.env),
    emptyAnswer: "omit-env",
    ...(deps.env ? { env: deps.env } : {}),
  });
  const input: TriggerInput = {
    agent: roleAgentName(work.role),
    sessionName: name,
    payload,
    ...(env ? { env } : {}),
  };
  const resolveClone = deps.resolveClone;
  if (resolveClone) {
    let failure: unknown;
    try {
      // The same patience the preflight read has: a forge that stops answering
      // for a moment must not cost the wake.
      const clone = await withRetry(() => resolveClone(work), {
        ...WAKE_PATIENCE,
        sleep: deps.sleep ?? wakeSleep,
        ...(deps.now ? { now: deps.now } : {}),
        onRetry: (error, attempt, delayMs) => {
          failure = error;
          relayLog(
            `trigger clone transient name=${name} attempt=${attempt} ` +
              `retry in ${delayMs}ms: ${errorMessage(error)}`,
          );
        },
      });
      input.workdirClone = clone.cloneUrl;
      input.workdirRef = clone.branch;
      const depth = cloneDepthForRole(work.role);
      if (depth !== undefined) input.workdirDepth = String(depth);
      relayLog(
        `trigger clone ok name=${name} url=${clone.cloneUrl} ref=${clone.branch}` +
          ` depth=${depth ?? "default"}`,
      );
    } catch (caught) {
      const error = withStopCause(caught, failure);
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
  const sleep = deps.sleep ?? wakeSleep;
  const tries: WakeTries = { count: 0 };
  const stamp = () => new Date(deps.now?.() ?? Date.now()).toISOString();
  let sentAt = stamp();
  let maybeTaken = false;
  const send = () =>
    waitForRuntime(
      `trigger name=${name}`,
      async () => {
        if (!maybeTaken) sentAt = stamp();
        const answer = await deps.client.trigger(input);
        const refused = new TriggerUnreachableError(name, answer.status);
        if (!answer.ok && isRuntimeUnreachable(refused)) throw refused;
        maybeTaken = true;
        return answer;
      },
      { log: relayLog, tries, ...(deps.sleep ? { sleep: deps.sleep } : {}) },
    );
  let result = await send();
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
    try {
      await sleep(delay);
    } catch (error) {
      throw withStopCause(
        error,
        new Error(`trigger failed name=${name} status=${result.status}`),
      );
    }
    result = await send();
  }
  if (result.ok) {
    relayLog(
      `trigger accepted name=${name} status=${result.status} session=${result.session ?? "(none)"}`,
    );
    return { id: result.session ?? name, action: "trigger", sentAt };
  }
  if (result.status === 409) {
    relayLog(
      `trigger rejected 409 name=${name} → delete and retry once`,
    );
    const existing = await deps.client.getByName(name);
    if (existing) await deps.client.delete(existing.id);
    // A fresh session follows, so its first send is the one to watch from.
    maybeTaken = false;
    const retry = await send();
    if (retry.ok) {
      relayLog(`trigger retry ok name=${name} session=${retry.session ?? "(none)"}`);
      return { id: retry.session ?? name, action: "trigger", sentAt };
    }
    throw new Error(`trigger retry failed name=${name} status=${retry.status}`);
  }
  if (result.status === 403) {
    // The name is pinned to a session this caller's token cannot reach: one
    // created before the role had a child token, as the runtime's operator.
    // Not deleted here: on a shared runtime it may be another tenant's, and a
    // delete loses the conversation. `scripts/stale-agency-sessions.ts` lists
    // such sessions and deletes them on request.
    const message = `trigger refused 403 name=${name}: the session is pinned ` +
      "to another token (made before this role's child token?); list it with " +
      "`node scripts/stale-agency-sessions.ts` and delete it with `--delete`";
    console.error(`relay: ${message}`);
    throw new Error(message);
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
  const sessionName = agencySessionNameFor(work);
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
      { client: deps.client, relayLog },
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
  // way to hand them more work, so the `bot-<role>`-note latch must not skip it.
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
        sessionName: agencySessionNameFor(work),
        detail: decision.reason,
        ok: true,
      });
      return { id: "skip", action: "skip" };
    }
    prompt = decision.message;
    if (decision.sourceBranch) {
      work = { ...work, sourceBranch: decision.sourceBranch };
    }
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
  // The wake text is written in GitLab's words; a GitHub session reads its own.
  prompt = forgeText(prompt, forgeKindFromEnv(deps.env ?? process.env));

  // Stamped once per wake, before the dispatch attempt: it seeds the
  // failure-note key, so the throw path and the silence detector agree on which
  // wake they are talking about (and two wakes on one MR differ).
  const dispatchedAt = new Date(deps.now?.() ?? Date.now()).toISOString();
  try {
    // A conversation-scoped role needs create-time env (the role's PAT, the
    // operator's memory DSN) that a trigger cannot set, so it stays on the
    // create/prompt API path. Neither role has an MR session to clone for.
    if (isConversationRole(work.role)) {
      const lifecycle: SessionLifecycleDeps = {
        ...lifecycleDeps(work, deps),
        record: (outcome: SessionOutcome) => {
          obs.recordEvent({ ...baseEvent, ...outcome });
        },
      };
      const role = conversationRole(work, prompt, deps, lifecycle);
      // Only a read is repeated. A prompt here answers when the whole turn
      // ends, so an outage in the middle of one must not send it again.
      await waitForRuntime(
        `dispatch lookup name=${role.name}`,
        () => deps.client.getByName(role.name),
        { log: relayLog, ...(deps.sleep ? { sleep: deps.sleep } : {}) },
      );
      return await dispatchConversationSession(work, prompt, role, lifecycle);
    }

    const { sentAt, ...triggered } = await triggerWork(work, prompt, deps);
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
    scheduleSilenceCheck(
      wakeSilence(work, deps),
      dispatchedAt,
      () => retryTriggeredWake(work, prompt, deps),
      sentAt,
    );
    return triggered;
  } catch (error) {
    const message = errorMessage(error);
    await notifyDispatchFailure(
      wakeFailure(work, deps),
      message,
      dispatchedAt,
      { undelivered: true },
    );
    throw error;
  }
}

/**
 * A `TranscriptReader` backed by the Flue Postgres DSN the group already ships
 * (`FLUE_DATABASE_URL`). The connections come from the silence module's
 * `transcriptReadPool`: one pool for the process, because reads are small
 * counts on an indexed path and a pool per wake would leak connections on a
 * busy webhook.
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
  return {
    streamEntriesSince: (path, sinceIso) =>
      streamEntriesSince(
        (sql, params) => transcriptReadPool(dsn).query(sql, params as never[]),
        path,
        sinceIso,
      ),
  };
}

/** Default clone resolver using RELAY_GITLAB_TOKEN / GITLAB_TOKEN. */
export async function resolveCloneFromEnv(
  work: AgentWork,
  env: NodeJS.ProcessEnv = process.env,
  cloneUrls?: CloneUrlCache,
): Promise<{ cloneUrl: string; branch: string }> {
  const { apiUrl, token } = gitlabEnvConfig(env);
  if (!token) {
    throw new Error("GITLAB_TOKEN required to resolve MR clone URL");
  }
  const branch =
    work.mode === "split" || work.mode === "epic-split" ? "target" : "source";
  if (forgeKindFromEnv(env) === "github") {
    return await resolveGitHubClone(work, env, token, branch);
  }
  return resolveJobClone({
    projectId: work.projectId,
    mrIid: work.mrIid,
    apiUrl,
    token,
    branch,
    ...(work.defaultBranch ? { defaultBranch: work.defaultBranch } : {}),
    ...(work.sourceBranch ? { sourceBranch: work.sourceBranch } : {}),
    ...(cloneUrls ? { cloneUrls } : {}),
  });
}

/**
 * The GitHub clone: `<web>/<owner>/<repo>.git` and the pull request's branch.
 * Rig sends the session's token as Basic auth to `GITLAB_HOST`, which a
 * GitHub session sets to the GitHub host, so the URL carries no credential.
 */
async function resolveGitHubClone(
  work: AgentWork,
  env: NodeJS.ProcessEnv,
  token: string,
  branch: "source" | "target",
): Promise<{ cloneUrl: string; branch: string }> {
  const forge = forgeFromEnv(work.projectId, { ...env, GITHUB_TOKEN: token });
  const web = (env.KIT_FORGE_WEB_URL || GITHUB_WEB_URL).replace(/\/+$/, "");
  const cloneUrl = `${web}/${gitHubRepoOf(work.projectId, env)}.git`;
  if (work.mrIid <= 0) {
    const name = work.defaultBranch || await forge.getDefaultBranch() || "";
    if (!name) throw new Error("resolveGitHubClone: no default branch");
    return { cloneUrl, branch: name };
  }
  const change = await forge.getChange(work.mrIid);
  return {
    cloneUrl,
    branch: branch === "target" ? change.targetBranch : change.sourceBranch,
  };
}
