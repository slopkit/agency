import { errorMessage } from "../src/errors.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { RuntimeClient, type CreateSessionInput } from "@slopkit/runtime-client";
import {
  gatherPreflightFromGitLab,
  type PreflightDecision,
} from "../src/agent-ci/preflight.ts";
import { resolveDispatchRoles } from "../src/dispatch/resolve-roles.ts";
import { parseKitMentions } from "../src/dispatch/mentions.ts";
import { roleFromKitUsername } from "../src/dispatch/previous-agent.ts";
import {
  createOperatorIdentity,
  type OperatorActor,
} from "../src/relay/operator-identity.ts";
import {
  isAccessTokenUsername,
  isKitAgentUsername,
  isMachineUsername,
  roleFromLabels,
} from "../src/agents/identities.ts";
import { markColdStartHint as defaultMarkColdStartHint } from "../src/relay/cold-start.ts";
import { buildSplitModeMessage } from "../src/relay/split-message.ts";
import { stateWakeMessage } from "../src/relay/docs-step-message.ts";
import { dispatchJanitorSweep } from "../src/relay/janitor-sweep.ts";
import { redriveWakeMessage } from "../src/relay/redrive-message.ts";
import { REDRIVE_PATH } from "../src/integration/stall-redrive.ts";
import { isAgentRole } from "../src/roles.ts";
import {
  statusClock,
  waitsOnAPerson,
  type LaneLabelEvent,
} from "../src/integration/unstarted-lanes.ts";
import { agencySessionName, isWorkingStatus } from "../src/runtime/session.ts";
import type { DailySessionClient } from "../src/runtime/daily-session.ts";
import { createGitLabClient } from "../src/gitlab/client.ts";
import type { JanitorLaneMr } from "../src/gitlab/janitor-lane.ts";
import {
  HUMAN,
  KIT,
  STATUS,
  isKitLabel,
  isStatusLabel,
  parseMrStatus,
  withoutLiveWorkLabels,
} from "../src/gitlab/labels.ts";
import { gitlabApiUrl, gitlabBaseUrl, gitlabToken } from "../src/gitlab/env.ts";
import { gitlabHeaders } from "../src/gitlab/http.ts";
import type { AgentWork } from "../src/relay/types.ts";
import {
  buildSubscriptionPrompt,
  matchingSubscriptions,
  subscriptionFacts,
} from "../src/relay/subscription.ts";
import { createSubscriptionStore } from "../src/subscriptions/store.ts";
import type { Subscription } from "../src/subscriptions/types.ts";
import {
  ciWakeMessage,
  decidePipelineWake,
  leadingFailures,
  pipelineMrIid,
  pipelineStatus,
} from "../src/relay/pipeline-wake.ts";
import { runPushSync } from "../src/sync/run-push.ts";
import { recordSessionOnMr } from "../src/relay/session-index.ts";
import {
  dispatchAgentWork,
  resolveCloneFromEnv,
  transcriptReaderFromEnv,
  type DispatchDeps,
  type RuntimeApi,
  type TranscriptReader,
  type TriggerInput,
  type TriggerResult,
} from "./dispatch.ts";
import {
  createRelayObservability,
  getRelayObservability,
  installRelayConsoleTee,
  setRelayObservability,
  type EventPersist,
  type RelayObservability,
} from "./observability.ts";
import { eventLogFromEnv, type RelayEventLog } from "./event-log.ts";
import { renderRelayDashboard, renderStartResult } from "./web.ts";
import {
  createConsoleHandler,
  resolveSession,
  type ConsoleDeps,
} from "./console/app.ts";
import { collectInbox, type CollectResult } from "./console/collect.ts";
import { collectSpecRuns } from "./console/specs.ts";
import {
  createLiveDeps,
  createLiveSpecDeps,
  createLiveTaskDeps,
  createTtlCache,
} from "./console/live.ts";
import { oauthConfigFromEnv } from "./console/oauth.ts";
import { sessionStoreFromEnv } from "./console/store-from-env.ts";
import {
  createOperatorListRoutes,
  handleOperatorStart,
  requireStartAuth,
} from "./operator-api.ts";
import { operatorEnvAudit } from "../src/runtime/operator-env.ts";
import { isResumableStatus } from "../src/runtime/session.ts";
export type TriggerVars = Record<string, string>;

/** Shape the dashboard needs from the project list. */
type DashboardProjects = Array<{ id: string; path: string; name: string }>;

export type FetchPreviousNoteAuthorFn = (opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  mrIid: number;
  currentNoteId?: number;
}) => Promise<string | null>;

export type MarkColdStartHintFn = (
  projectId: string,
  mrIid: number,
) => void | Promise<void>;

export type RelayDeps = {
  client?: RuntimeApi;
  preflight?: DispatchDeps["preflight"];
  resolveClone?: DispatchDeps["resolveClone"];
  consumeColdStart?: DispatchDeps["consumeColdStart"];
  fetchPreviousNoteAuthor?: FetchPreviousNoteAuthorFn;
  /**
   * Whether a webhook note's author is the operator's own GitLab user. Default:
   * `createOperatorIdentity` over the relay's env (`KIT_TOKEN_OPERATOR`).
   */
  isOperatorActor?: (user: OperatorActor) => Promise<boolean>;
  markColdStartHint?: MarkColdStartHintFn;
  createProjectPipeline?: typeof createProjectPipeline;
  ensureWebhook?: (opts: {
    projectId: string;
    hookUrl: string;
  }) => Promise<void>;
  syncPushFromRef?: (opts: {
    projectId: string;
    sha: string;
    recordEvent?: RelayObservability["recordEvent"];
  }) => Promise<void>;
  /** The durable event log; `null` runs the relay on its in-memory ring. */
  eventLog?: RelayEventLog | null;
  /** Replaces the console handler in tests. */
  consoleHandler?: (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ) => Promise<boolean>;
  postMrNote?: (opts: {
    projectId: string;
    mrIid: number;
    body: string;
    /** Author the note as this role's PAT (default: documenter). */
    role?: string;
  }) => Promise<void>;
  notifyFailure?: DispatchDeps["notifyFailure"];
  /** Durable stream read for the silent-wake detector (SPEC Item 1, option a). */
  transcripts?: TranscriptReader;
  /** Silence window override for the detector (tests). */
  silentWakeWindowMs?: number;
  /** Sleep override for the detector's poll loop (tests). */
  sleep?: DispatchDeps["sleep"];
  /**
   * Subscriptions for a project, for the subscription branch. Defaults to the
   * operator's store (one indexed query per event).
   */
  readSubscriptions?: (opts: {
    projectId: string;
  }) => Promise<Subscription[]>;
  /** Read an MR's global id, labels and state; tests replace it. */
  readMr?: (opts: {
    projectId: string;
    mrIid: number;
    token: string;
  }) => Promise<{
    id: number;
    labels: string[];
    state: string;
    title?: string;
    webUrl?: string;
  } | null>;
  /**
   * `group/project` for one project id, for the re-drive's session context.
   * Tests inject it so no handler test reaches GitLab.
   */
  readProjectPath?: (opts: {
    projectId: string;
    token: string;
  }) => Promise<string | null>;
  /**
   * Write an MR's full label list. Used by the merge strip and by the
   * `human::question` clear, so it is not merge-only; tests assert on the
   * list it was given.
   */
  writeMrLabels?: (opts: {
    projectId: string;
    mrIid: number;
    labels: string[];
    token: string;
  }) => Promise<void>;
  /**
   * An MR's label history, for the re-drive's waiting period.
   *
   * The re-drive request names project, merge request and role only, so the
   * relay reads the status label and its clock itself and composes the prompt
   * from them. Tests inject this so no handler test reaches GitLab.
   */
  readMrLabelEvents?: (opts: {
    projectId: string;
    mrIid: number;
    token: string;
  }) => Promise<LaneLabelEvent[]>;
  /** The MR's pipelines, newest first; tests replace it. */
  readMrPipelines?: (opts: {
    projectId: string;
    mrIid: number;
    token: string;
  }) => Promise<Array<{ status: string }>>;
  /**
   * Open `kit::refactor` / `kit::spec` MRs, for the janitor's post-merge sweep.
   * The default reads GitLab; tests inject the list so no handler test reaches
   * the network.
   */
  readOpenJanitorMrs?: (opts: {
    projectId: string;
    token: string;
  }) => Promise<JanitorLaneMr[]>;
  /**
   * Prompt the operator's conversation session. Resolves `false` when the
   * session does not exist, so the relay only logs the skip.
   */
  promptOperator?: (opts: {
    session: string;
    prompt: string;
  }) => Promise<boolean>;
  /** GitLab read for the operator start panel (tests inject a fake). */
  gitlabRead?: (path: string) => Promise<unknown>;
  /** Clock for the panel list caches (tests). */
  now?: () => number;
  /**
   * Console session lookup for the operator routes. The default reads the
   * console's own store; tests inject one so they do not need a Postgres
   * session table to exercise the signed-in path.
   */
  consoleSession?: (req: IncomingMessage) => Promise<unknown>;
  /**
   * Write one wake's session into the MR description's session index. Defaults
   * to the GitLab write; tests inject a collector.
   */
  recordSession?: DispatchDeps["recordSession"];
};

const DELETED_SHA = "0000000000000000000000000000000000000000";

/**
 * Persist one event without letting the database into the caller's path.
 *
 * `recordEvent` is synchronous and its callers are on the webhook ack, so the
 * append is fired and forgotten: a slow pool costs one line, never an ack. The
 * ring keeps the appends in recording order and reports the first failure (see
 * `createRelayObservability`), so this stays a plain call. The pool itself
 * backpressures (`max: 2`) — there is deliberately no in-process queue to grow
 * instead.
 */
function persistTo(log: RelayEventLog): EventPersist {
  return (event) => log.append(event);
}

/**
 * The dashboard's one-line answer to "where did these events come from".
 *
 * "Postgres, not caught up" means the newest events are still in the ring: the
 * table answered, but the ring has events the table has not taken yet, so the
 * two records disagree and the dashboard says which one it is showing.
 */
function describeEvents(
  source: "postgres" | "memory",
  caughtUp: boolean,
): string {
  if (source === "postgres") return "postgres";
  return caughtUp ? "memory" : "memory (event log behind)";
}

/**
 * The process event ring, with the durable log behind it when there is a DSN.
 *
 * Idempotent: the first handler to build it wins, so a later handler reuses
 * the same pool and the same ring rather than replacing them.
 */
function relayObservability(
  env: NodeJS.ProcessEnv,
  injected: RelayEventLog | null | undefined,
): { log: RelayEventLog | null; obs: RelayObservability } {
  const current = getRelayObservability();
  // Reuse only the ring that matches what this handler asks for: an injected
  // log (tests) must not be silently replaced by one built earlier, and a
  // handler that wants no log must not inherit a persisting ring.
  if (
    current.persisted !== undefined &&
    (injected === undefined || injected === current.persisted)
  ) {
    return { log: current.persisted, obs: current };
  }
  const log = injected !== undefined ? injected : eventLogFromEnv(env);
  const obs = createRelayObservability({
    persisted: log,
    ...(log ? { persist: persistTo(log) } : {}),
  });
  setRelayObservability(obs);
  return { log, obs };
}

/** Public /hooks/gitlab URL: KIT_WEBHOOK_URL, else Host on the inbound request. */
export function webhookHookUrl(
  env: NodeJS.ProcessEnv,
  headers: IncomingMessage["headers"] = {},
): string {
  const fromEnv = (env.KIT_WEBHOOK_URL || "").trim();
  if (fromEnv) return fromEnv;
  const host = String(headers.host || "").trim();
  if (!host) return "";
  // Ingress talks to the pod over HTTP; public hook URLs stay https.
  return `https://${host}/hooks/gitlab`;
}

/** Branch push checkout SHA, or null for tags / deleted refs / non-push. */
export function pushCheckoutSha(event: unknown): string | null {
  if (!event || typeof event !== "object") return null;
  const body = event as Record<string, unknown>;
  if (body.object_kind !== "push") return null;
  const ref = String(body.ref ?? "");
  if (!ref.startsWith("refs/heads/")) return null;
  const sha = String(body.checkout_sha ?? body.after ?? "").trim();
  if (!sha || sha === DELETED_SHA) return null;
  return sha;
}

const MISSING_RUNTIME =
  "RIG_RUNTIME_URL and RIG_RUNTIME_TOKEN are required";

function labelTitles(labels: unknown): string[] {
  if (!Array.isArray(labels)) return [];
  return labels
    .map((l) => {
      if (typeof l === "string") return l;
      const o = l as { title?: string; name?: string };
      return o.title || o.name || "";
    })
    .filter(Boolean);
}

function labelDelta(event: unknown): { added: string[]; removed: string[] } {
  if (!event || typeof event !== "object") return { added: [], removed: [] };
  const changes = (event as Record<string, unknown>).changes as
    | { labels?: { previous?: unknown; current?: unknown } }
    | undefined;
  if (!changes?.labels) return { added: [], removed: [] };
  const prev = new Set(labelTitles(changes.labels.previous));
  const curr = new Set(labelTitles(changes.labels.current));
  return {
    added: [...curr].filter((l) => !prev.has(l)),
    removed: [...prev].filter((l) => !curr.has(l)),
  };
}

/** True when kit:: or status:: labels were added/removed (not next:: alone). */
export function hasKitOrStatusLabelChange(event: unknown): boolean {
  const { added, removed } = labelDelta(event);
  return [...added, ...removed].some((l) =>
    isKitLabel(l) || isStatusLabel(l)
  );
}

function labelsFrom(source: unknown): string[] {
  if (!source || typeof source !== "object") return [];
  return labelTitles((source as Record<string, unknown>).labels);
}

/**
 * Map a GitLab webhook payload to pipeline trigger variables for **issue sync**
 * only (`kit:sync-webhook`). Agent MR events enqueue jobs instead.
 */
export function mapWebhookToTriggerVars(event: unknown): TriggerVars | null {
  if (!event || typeof event !== "object") return null;
  const body = event as Record<string, unknown>;
  const objectKind = body.object_kind;
  const user = body.user as { username?: string } | undefined;

  if (objectKind === "issue") {
    const attrs = body.object_attributes as Record<string, unknown> | undefined;
    if (!attrs) return null;
    // A pipeline per issue write is not free: the stall report's own nightly
    // bookkeeping lands here and starts the full `main` pipeline seconds after
    // the maintenance schedule starts the same work. Access-token actors are
    // the only ones dropped — humans and `kit-*` roles keep syncing.
    if (isAccessTokenUsername(user?.username)) return null;
    return {
      KIT_EVENT: "issue",
      KIT_ACTION: String(attrs.action ?? ""),
      KIT_IID: String(attrs.iid ?? ""),
      KIT_MESSAGE: `Sync issue #${String(attrs.iid)} (${String(attrs.action)})`,
    };
  }

  if (objectKind === "note") {
    if (isMachineUsername(user?.username)) return null;
    const attrs = body.object_attributes as Record<string, unknown> | undefined;
    const issue = body.issue as Record<string, unknown> | undefined;
    if (!attrs) return null;
    if (attrs.system === true) return null;
    // MR notes enqueue agent jobs; only issue notes still trigger sync.
    if (body.merge_request) return null;
    if (!issue) return null;
    const noteBody = String(attrs.note ?? attrs.description ?? "").slice(
      0,
      4000,
    );
    return {
      KIT_EVENT: "note",
      KIT_ACTION: "note",
      KIT_IID: String(issue.iid ?? ""),
      KIT_NOTE_BODY: noteBody,
      KIT_MESSAGE: `Issue note on #${String(issue.iid)}`,
    };
  }

  return null;
}

/** Create a branch/tag pipeline (source=api). Custom variables work here. */
export async function createProjectPipeline(opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  ref: string;
  variables: TriggerVars;
}): Promise<Response> {
  const url =
    `${opts.gitlabUrl}/api/v4/projects/${
      encodeURIComponent(opts.projectId)
    }/pipeline`;
  const variables = Object.entries(opts.variables).map(([key, value]) => ({
    key,
    value,
  }));
  return fetch(url, {
    method: "POST",
    headers: gitlabHeaders(opts.token, true),
    body: JSON.stringify({
      ref: opts.ref,
      variables,
    }),
  });
}

/**
 * Latest non-system MR note author before the current note (for previous-agent).
 */
export async function fetchPreviousNoteAuthor(
  opts: {
    gitlabUrl: string;
    projectId: string;
    token: string;
    mrIid: number;
    currentNoteId?: number;
  },
): Promise<string | null> {
  if (!opts.token) return null;
  const url =
    `${opts.gitlabUrl}/api/v4/projects/${
      encodeURIComponent(opts.projectId)
    }/merge_requests/${opts.mrIid}/notes?sort=desc&per_page=50`;
  const res = await fetch(url, {
    headers: gitlabHeaders(opts.token),
  });
  if (!res.ok) {
    console.error(
      `relay: list notes !${opts.mrIid} failed ${res.status} ${await res
        .text()}`,
    );
    return null;
  }
  const notes = await res.json() as Array<{
    id?: number;
    system?: boolean;
    author?: { username?: string };
  }>;
  for (const note of notes) {
    if (opts.currentNoteId != null && note.id === opts.currentNoteId) continue;
    if (note.system === true) continue;
    const username = note.author?.username;
    if (username) return username;
  }
  return null;
}

/** Largest request body the relay will buffer (a start prompt is 8k chars). */
export const MAX_BODY_BYTES = 64 * 1024;

/** Distinguishes an oversized body from a dropped connection. */
export class BodyTooLarge extends Error {}

/**
 * Read a request body, refusing anything over `MAX_BODY_BYTES`.
 *
 * The start route caps its `prompt` field after this, which is too late for the
 * memory the buffered body already used — so the cap belongs here, where the
 * bytes arrive. A `Content-Length` over the limit is refused before reading; a
 * chunked body is counted as it arrives. Both reject, and the caller answers
 * 413 rather than buffering whatever a client sends.
 */
function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const declared = Number(req.headers["content-length"] ?? "");
    if (Number.isFinite(declared) && declared > MAX_BODY_BYTES) {
      reject(new BodyTooLarge("body too large"));
      return;
    }
    const chunks: Buffer[] = [];
    let size = 0;
    req.on("data", (c: Buffer) => {
      size += c.length;
      if (size > MAX_BODY_BYTES) {
        reject(new BodyTooLarge("body too large"));
        return;
      }
      chunks.push(c);
    });
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
}

/**
 * The request body, or `null` once a 413 has been sent. A body the relay will
 * not buffer is a refusal, not an empty form: answering the login page again
 * would hide that the client sent 64 KB of something.
 */
async function bodyOr413(
  req: IncomingMessage,
  res: ServerResponse,
  json: boolean,
): Promise<string | null> {
  try {
    return await readBody(req);
  } catch (error) {
    if (!(error instanceof BodyTooLarge)) return "";
    const body = json
      ? JSON.stringify({ error: "request body too large" })
      : "<!DOCTYPE html><p>request body too large</p>";
    res.writeHead(413, {
      "Content-Type": json ? "application/json" : "text/html; charset=utf-8",
    }).end(body);
    return null;
  }
}

export function projectFromWebhook(event: unknown): {
  id: string;
  defaultBranch: string;
  pathWithNamespace?: string;
  namespace?: string;
} | null {
  if (!event || typeof event !== "object") return null;
  const project = (event as Record<string, unknown>).project as
    | {
      id?: number | string;
      default_branch?: string;
      path_with_namespace?: string;
      namespace?: string | { full_path?: string; path?: string };
    }
    | undefined;
  if (!project?.id) return null;
  const pathWithNamespace = project.path_with_namespace?.trim() || undefined;
  let namespace: string | undefined;
  if (typeof project.namespace === "string" && project.namespace.trim()) {
    namespace = project.namespace.trim();
  } else if (project.namespace && typeof project.namespace === "object") {
    namespace =
      project.namespace.full_path?.trim() || project.namespace.path?.trim() ||
      undefined;
  } else if (pathWithNamespace?.includes("/")) {
    namespace = pathWithNamespace.slice(0, pathWithNamespace.lastIndexOf("/"));
  }
  return {
    id: String(project.id),
    defaultBranch: project.default_branch || "main",
    ...(pathWithNamespace ? { pathWithNamespace } : {}),
    ...(namespace ? { namespace } : {}),
  };
}

function resolveClient(
  env: NodeJS.ProcessEnv,
  deps: RelayDeps,
): RuntimeApi | null {
  if (deps.client) return deps.client;
  let client: RuntimeClient;
  try {
    client = RuntimeClient.fromEnv(env);
  } catch {
    return null;
  }
  const trigger = makeTrigger(env);
  return {
    getByName: (name) => client.getByName(name),
    list: () => client.list(),
    create: (input) => client.create(input as unknown as CreateSessionInput),
    prompt: (session, prompt) => client.prompt(session, prompt),
    resume: (id) => client.resume(id),
    delete: (id) => client.delete(id),
    trigger,
  };
}

/** POST a normalized work body to the runtime trigger endpoint. */
export function makeTrigger(
  env: NodeJS.ProcessEnv,
): (input: TriggerInput) => Promise<TriggerResult> {
  const runtimeUrl = (env.RIG_RUNTIME_URL || "").replace(/\/$/, "");
  const token = (env.GITLAB_WEBHOOK_TOKEN || env.KIT_WEBHOOK_TOKEN || "").trim();
  return async (input) => {
    if (!runtimeUrl || !token) {
      return { ok: false, status: 0 };
    }
    const params = new URLSearchParams({ session: input.sessionName });
    if (input.workdirClone) {
      params.set("workdirClone", input.workdirClone);
      if (input.workdirRef) params.set("workdirRef", input.workdirRef);
      if (input.workdirDepth) params.set("workdirDepth", input.workdirDepth);
    }
    const url =
      `${runtimeUrl}/v1/agents/${encodeURIComponent(input.agent)}` +
      `/webhooks/gitlab-agency/work?${params.toString()}`;
    const res = await fetch(url, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        "x-gitlab-token": token,
        "x-gitlab-event": "work",
        "x-gitlab-event-uuid": crypto.randomUUID(),
        ...(input.env
          ? { "x-kit-session-env": JSON.stringify(input.env) }
          : {}),
      },
      body: JSON.stringify(input.payload),
    });
    const body = (await res.json().catch(() => ({}))) as {
      session?: string;
    };
    return { ok: res.ok, status: res.status, session: body.session };
  };
}

/** How long a successful webhook check holds before the next event re-checks. */
const WEBHOOK_ENSURE_TTL_MS = 60 * 60 * 1000;

async function defaultEnsureWebhook(
  opts: { projectId: string; hookUrl: string },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const token = gitlabToken(env);
  if (!token || !opts.hookUrl) return;
  const gitlab = createGitLabClient({
    apiUrl: gitlabApiUrl(env),
    projectId: opts.projectId,
    token,
  });
  const result = await gitlab.ensureProjectWebhook({
    url: opts.hookUrl,
    token: env.KIT_WEBHOOK_TOKEN || undefined,
  });
  console.log(
    `relay: ensure-webhook ${result.action} id=${result.id} ` +
      `project=${opts.projectId} url=${opts.hookUrl}`,
  );
}

/**
 * Read the operator's subscriptions for a project. An unreachable store is
 * logged and treated as "no subscriptions": a broken store must not turn a
 * webhook into a 500 (same failure policy as the push path).
 */
async function defaultReadSubscriptions(
  opts: { projectId: string },
): Promise<Subscription[]> {
  const store = createSubscriptionStore();
  const result = await store.listByProject(opts.projectId);
  if (!result.ok) {
    console.error(
      `relay: subscription store read failed project=${opts.projectId}: ${result.reason}`,
    );
    return [];
  }
  return result.value;
}

/**
 * Prompt the operator session by name. Returns `false` when the session was
 * never created — a pipeline event has no conversation id, so the relay must
 * never invent one (`agency-operator-<conversationId>` is the contract).
 *
 * A parked session (`stopped` / `suspended` / `archived`) is resumed on its
 * existing home first, so a subscription hit keeps the operator's context
 * instead of failing the prompt. `failed` is terminal: the prompt is attempted
 * as-is and its error surfaces to the caller.
 */
async function defaultPromptOperator(
  opts: { session: string; prompt: string },
  env: NodeJS.ProcessEnv,
  deps: RelayDeps,
): Promise<boolean> {
  const client = resolveClient(env, deps);
  if (!client) {
    console.error(`relay: subscription skipped (${MISSING_RUNTIME})`);
    return false;
  }
  let existing = await client.getByName(opts.session);
  if (!existing) {
    console.log(
      `relay: subscription skipped session=${opts.session} (not created)`,
    );
    return false;
  }
  if (isResumableStatus(existing.status)) {
    console.log(
      `relay: subscription resume session=${opts.session} id=${existing.id} ` +
        `status=${existing.status}`,
    );
    existing = await client.resume(existing.id);
  }
  await client.prompt(existing, opts.prompt);
  return true;
}

async function defaultSyncPushFromRef(
  opts: {
    projectId: string;
    sha: string;
    recordEvent?: RelayObservability["recordEvent"];
  },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const recordEvent = opts.recordEvent ??
    ((event: Parameters<RelayObservability["recordEvent"]>[0]) =>
      getRelayObservability().recordEvent(event));
  const token = gitlabToken(env);
  if (!token) {
    // An event, not just a log line: "asked and could not look" is the answer
    // a stalled push-sync wait needs to see.
    recordEvent({
      kind: "push-sync",
      projectId: opts.projectId,
      action: "sync",
      ok: false,
      detail: "no GITLAB_TOKEN",
    });
    console.error(
      `relay: push sync skipped project=${opts.projectId} (no GITLAB_TOKEN)`,
    );
    return;
  }
  const gitlab = createGitLabClient({
    apiUrl: gitlabApiUrl(env),
    projectId: opts.projectId,
    token,
  });
  const result = await runPushSync(opts.sha, {
    // Explicit bindings: spreading the client would drop its prototype methods.
    listTree: (path, ref) => gitlab.listTree(path, ref),
    getFile: (filePath, ref) => gitlab.getFile(filePath, ref),
    updateMergeRequest: (iid, body) => gitlab.updateMergeRequest(iid, body),
    updateIssue: (iid, body) => gitlab.updateIssue(iid, body),
    // Read before write: with `mr_iid` now on every plan, an unguarded push
    // rewrites every plan MR's description, including the ones nobody touched.
    getMergeRequest: (iid) => gitlab.getMergeRequest(iid),
  });
  console.log(
    `relay: push sync project=${opts.projectId} sha=${opts.sha.slice(0, 8)} ` +
      `updated=${result.updated.length} unchanged=${result.unchanged.length} ` +
      `skipped=${result.skipped.length} failed=${result.failed.length}`,
  );
  recordEvent({
    kind: "push-sync",
    projectId: opts.projectId,
    action: "sync",
    ok: result.failed.length === 0,
    detail: `updated=${result.updated.length} unchanged=${
      result.unchanged.length
    } skipped=${result.skipped.length} failed=${result.failed.length}`,
  });
  for (const failure of result.failed.slice(0, 5)) {
    recordEvent({
      kind: "push-sync",
      projectId: opts.projectId,
      action: "sync",
      ok: false,
      detail: `${failure.path}: ${failure.message}`,
    });
    console.error(`relay: push sync failed file=${failure.path}: ${failure.message}`);
  }
}

/**
 * Post a relay failure note as the role that could not start, so the MR says
 * who stalled without a pod log. The role defaults to the documenter, the
 * one role whose wakes used to run without an MR to reply on.
 */
async function defaultPostRelayNote(
  opts: {
    projectId: string;
    mrIid: number;
    body: string;
    role?: string;
  },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const role = (opts.role || "documenter").trim();
  const roleToken = (env[`KIT_TOKEN_${role.toUpperCase()}`] || "").trim();
  const token = roleToken ||
    (env.KIT_TOKEN_DOCUMENTER || gitlabToken(env)).trim();
  if (!token) {
    console.error(
      `relay: ${role} failure note skipped project=${opts.projectId} mr=!${opts.mrIid} (no token)`,
    );
    return;
  }
  const gitlab = createGitLabClient({
    apiUrl: gitlabApiUrl(env),
    projectId: opts.projectId,
    token,
  });
  await gitlab.createMrNote(opts.mrIid, opts.body);
}

/**
 * MRs whose CI-failure cap wake was already delivered. Module-lifetime, like
 * the silent-wake keys: one process, one relay pod, reset on restart.
 */
const ciCapNotified = new Set<string>();

function ciCapKey(projectId: string, mrIid: number): string {
  return `${projectId}:${mrIid}`;
}

function gitlabForProject(projectId: string, token: string) {
  return createGitLabClient({
    apiUrl: gitlabApiUrl(),
    projectId,
    token,
  });
}

async function defaultReadMr(opts: {
  projectId: string;
  mrIid: number;
  token: string;
}): Promise<{
  id: number;
  labels: string[];
  state: string;
  title?: string;
  webUrl?: string;
} | null> {
  const mr = await gitlabForProject(opts.projectId, opts.token)
    .getMergeRequest(opts.mrIid);
  return {
    id: mr.id,
    labels: mr.labels,
    state: mr.state,
    ...(mr.title ? { title: mr.title } : {}),
    ...(mr.web_url ? { webUrl: mr.web_url } : {}),
  };
}

/** The project path a re-drive's session context needs, or null. */
async function defaultReadProjectPath(opts: {
  projectId: string;
  token: string;
}): Promise<string | null> {
  const project = await gitlabForProject(opts.projectId, opts.token)
    .getProject();
  return project.path_with_namespace ?? null;
}

async function defaultReadMrLabelEvents(opts: {
  projectId: string;
  mrIid: number;
  token: string;
}): Promise<LaneLabelEvent[]> {
  return await gitlabForProject(opts.projectId, opts.token)
    .fetchMrLabelEvents(opts.mrIid);
}

async function defaultWriteMrLabels(opts: {
  projectId: string;
  mrIid: number;
  labels: string[];
  token: string;
}): Promise<void> {
  await gitlabForProject(opts.projectId, opts.token).updateMergeRequest(
    opts.mrIid,
    { labels: opts.labels.join(",") },
  );
}

/**
 * Add one line to the MR description's session index.
 *
 * Written as the relay's own bot identity (`GITLAB_TOKEN`), not a role PAT: the
 * line already names the role in its text, and a per-role token would make the
 * index depend on which `KIT_TOKEN_<ROLE>` variables this pod happens to carry.
 * A description write must never be why a wake looks failed, so a failure here
 * is one log line — naming the MR and the session, never the token — and the
 * dispatch reports what it actually did.
 */
export async function defaultRecordSession(
  opts: {
    projectId: string;
    mrIid: number;
    role: string;
    sessionName: string;
  },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const token = gitlabToken(env);
  if (!token) {
    console.log(
      `relay: session index skipped mr=!${opts.mrIid} name=${opts.sessionName} (no GITLAB_TOKEN)`,
    );
    return;
  }
  const runtimeUrl = (env.RIG_RUNTIME_URL || "").trim();
  const gitlab = createGitLabClient({
    apiUrl: gitlabApiUrl(env),
    projectId: opts.projectId,
    token,
  });
  try {
    const result = await recordSessionOnMr({
      gitlab: {
        getMergeRequest: (iid) => gitlab.getMergeRequest(iid),
        updateMergeRequest: (iid, body) => gitlab.updateMergeRequest(iid, body),
      },
      mrIid: opts.mrIid,
      entry: {
        role: opts.role,
        sessionName: opts.sessionName,
        ...(runtimeUrl ? { runtimeUrl } : {}),
      },
    });
    console.log(
      `relay: session index ${result.changed ? "written" : "unchanged"} ` +
        `mr=!${opts.mrIid} name=${opts.sessionName}`,
    );
  } catch (error) {
    console.error(
      `relay: session index failed mr=!${opts.mrIid} name=${opts.sessionName}: ${
        errorMessage(error)
      }`,
    );
  }
}

async function defaultReadMrPipelines(opts: {
  projectId: string;
  mrIid: number;
  token: string;
}): Promise<Array<{ status: string }>> {
  return await gitlabForProject(opts.projectId, opts.token)
    .listMergeRequestPipelines(opts.mrIid);
}

async function defaultReadOpenJanitorMrs(opts: {
  projectId: string;
  token: string;
}): Promise<JanitorLaneMr[]> {
  const { mrs } = await gitlabForProject(opts.projectId, opts.token)
    .listMergeRequestsByLabels([KIT.refactor, KIT.spec]);
  return mrs;
}

/**
 * One merged MR starts at most one post-merge sweep in this process.
 *
 * GitLab can retry a webhook, and the sweep opens no MR before the session has
 * read the tree, so an open-list check alone cannot tell a retry from the first
 * delivery. The key is the merged MR, which is what the sweep is for: a second
 * refactor merge is a different key and still gets its own sweep.
 */
const janitorSweepsDispatched = new Set<string>();

/** Test helper: forget which merges already started a sweep. */
export function resetJanitorSweeps(): void {
  janitorSweepsDispatched.clear();
}

/**
 * Ask for the next refactor when this merge emptied the janitor's direct lane.
 *
 * Best-effort by design: the merge is already recorded and the documenter wake
 * already went out, so a refused GitLab read, a missing janitor PAT, or an
 * unready runtime is one log line — never a failed delivery for a merge that
 * happened.
 */
async function maybeSweepJanitorAfterRefactorMerge(opts: {
  labels: readonly string[];
  projectId: string;
  projectPath?: string;
  mrIid: number;
  gitlabUrl: string;
  defaultBranch: string;
  apiToken: string;
  client: RuntimeApi;
  readOpenJanitorMrs?: RelayDeps["readOpenJanitorMrs"];
  env: NodeJS.ProcessEnv;
}): Promise<number> {
  if (!opts.labels.includes(KIT.refactor)) return 0;
  const key = `${opts.projectId}:${opts.mrIid}`;
  if (janitorSweepsDispatched.has(key)) {
    console.log(
      `relay: janitor sweep skipped project=${opts.projectId} mr=!${opts.mrIid} ` +
        `reason=already_ran`,
    );
    return 0;
  }
  const projectPath = (opts.projectPath || "").trim();
  if (!projectPath) {
    console.log(
      `relay: janitor sweep skipped project=${opts.projectId} mr=!${opts.mrIid} ` +
        `reason=no_project_path`,
    );
    return 0;
  }
  if (!opts.apiToken) {
    console.log(
      `relay: janitor sweep skipped project=${opts.projectId} mr=!${opts.mrIid} ` +
        `reason=no_gitlab_token`,
    );
    return 0;
  }
  const repoUrl = (opts.env.KIT_JANITOR_REPO_URL || "").trim() ||
    `${opts.gitlabUrl.replace(/\/$/, "")}/${projectPath}.git`;
  try {
    const readOpenJanitorMrs = opts.readOpenJanitorMrs ??
      defaultReadOpenJanitorMrs;
    const openMrs = await readOpenJanitorMrs({
      projectId: opts.projectId,
      token: opts.apiToken,
    });
    const outcome = await dispatchJanitorSweep({
      projectId: opts.projectId,
      projectPath,
      repoUrl,
      defaultBranch: opts.defaultBranch,
      mrIid: opts.mrIid,
      mergedLabels: opts.labels,
      openMrs,
      client: opts.client as unknown as DailySessionClient,
      env: opts.env,
    });
    if (!outcome.ran) {
      console.log(
        `relay: janitor sweep skipped project=${opts.projectId} mr=!${opts.mrIid} ` +
          `reason=${outcome.reason}`,
      );
      return 0;
    }
    janitorSweepsDispatched.add(key);
    console.log(
      `relay: janitor sweep ${outcome.action} project=${opts.projectId} ` +
        `mr=!${opts.mrIid} session=${outcome.session}`,
    );
    return 1;
  } catch (error) {
    console.error(
      `relay: janitor sweep failed project=${opts.projectId} mr=!${opts.mrIid}: ${
        errorMessage(error)
      }`,
    );
    return 0;
  }
}

async function defaultPreflight(
  work: AgentWork,
  env: NodeJS.ProcessEnv,
): Promise<PreflightDecision> {
  const token = gitlabToken(env);
  if (!token || !work.projectId || !work.mrIid) {
    return { skip: false, message: work.message, priorSuccessAt: null };
  }
  return gatherPreflightFromGitLab({
    env: {
      apiUrl: gitlabApiUrl(env),
      token,
      projectId: work.projectId,
      mrIid: work.mrIid,
    },
    role: work.role,
    baseMessage: work.message,
    ...(work.requestedByOperator ? { requestedByOperator: true } : {}),
    ...(work.pipelineResult ? { pipelineResult: true } : {}),
    ...(work.redrive ? { redrive: work.redrive } : {}),
  });
}

function wipeWork(
  opts: {
    projectId: string;
    mrIid: number;
    mrId: number;
    reason: string;
  },
): AgentWork {
  return {
    projectId: opts.projectId,
    mrIid: opts.mrIid,
    mrId: opts.mrId,
    role: "wipe",
    mode: "wipe",
    message: "",
    reason: opts.reason,
  };
}

export function createRelayHandler(
  env: NodeJS.ProcessEnv = process.env,
  deps: RelayDeps = {},
) {
  const markColdStart = deps.markColdStartHint ?? defaultMarkColdStartHint;
  const fetchPrevNote = deps.fetchPreviousNoteAuthor ??
    fetchPreviousNoteAuthor;
  // One resolver per handler, so its `/user` read is cached for the process
  // like the other singletons here rather than per webhook.
  const isOperatorActor = deps.isOperatorActor ??
    createOperatorIdentity({ env }).isOperator;
  const runProjectPipeline = deps.createProjectPipeline ??
    createProjectPipeline;
  const ensureWebhook = deps.ensureWebhook ??
    ((opts) => defaultEnsureWebhook(opts, env));
  const syncPushFromRef = deps.syncPushFromRef ??
    ((opts) => defaultSyncPushFromRef(opts, env));
  const ensuredWebhooks = new Map<string, number>();
  const ensureWebhookOnce = (opts: { projectId: string; hookUrl: string }) => {
    const key = `${opts.projectId} ${opts.hookUrl}`;
    const now = Date.now();
    const last = ensuredWebhooks.get(key);
    if (last !== undefined && now - last < WEBHOOK_ENSURE_TTL_MS) return;
    ensuredWebhooks.set(key, now);
    void Promise.resolve()
      .then(() => ensureWebhook(opts))
      .catch((error) => {
        ensuredWebhooks.delete(key);
        console.error(
          `relay: ensure-webhook failed project=${opts.projectId}: ${
            errorMessage(error)
          }`,
        );
      });
  };

  // The event ring outlives the process that kept it. Built once per handler,
  // next to the other process singletons, so a second handler in the same
  // process shares this one instead of replacing it (which would orphan every
  // event the first one recorded) and a disabled log (tests, no DSN) does not
  // swap the global ring out from under it.
  // The ring owns the log from here on (`readEvents` below and `persist`).
  const { obs } = relayObservability(env, deps.eventLog);
  // The ring decides which record answers, and reports where it came from; see
  // `readEvents` in observability.ts for why Postgres does not simply win.
  const readEvents = (limit: number) => obs.readEvents(limit);

  const runtimeUrl = (env.RIG_RUNTIME_URL || "https://rig-runtime.slopkit.dev")
    .replace(/\/$/, "");
  const inboxCache = createTtlCache<CollectResult>(20_000);
  const specCache = createTtlCache<
    Awaited<ReturnType<typeof collectSpecRuns>>
  >(30_000);
  const consoleLive = createLiveDeps({ env });
  const consoleSpecDeps = createLiveSpecDeps({ env });
  const consoleTaskDeps = createLiveTaskDeps({ env });

  // One instance, so the dashboard's first paint and the panel's JSON polls
  // share the project/MR caches instead of each warming their own.
  const operatorLists = createOperatorListRoutes(
    {
      ...(deps.gitlabRead
        ? { gitlab: (read) => deps.gitlabRead!(read.path) }
        : {}),
      ...(deps.now ? { now: deps.now } : {}),
    },
    env,
  );

  // The start panel lives on `/debug`, which the console already gates on a
  // GitLab session, so its first paint is signed in. Projects are read here
  // rather than in the browser; a GitLab outage costs a warning, not the page.
  const consoleConfig: ConsoleDeps = {
    env,
    store: sessionStoreFromEnv(env),
    oauth: oauthConfigFromEnv(env),
    collect: async ({ token, sessionId }) => {
      const cached = inboxCache.get(sessionId);
      if (cached) return cached;
      const result = await collectInbox(consoleLive, {
        token,
        maxProjects: 12,
      });
      inboxCache.set(sessionId, result);
      return result;
    },
    debugPage: async () => {
      const projects = await operatorLists.projects().catch(() => null);
      const { events, eventSource, caughtUp } = await readEvents(200);
      return renderRelayDashboard({
        commit: (env.RELAY_GIT_COMMIT || "").trim(),
        runtimeUrl,
        sessions: obs.sessions(),
        events,
        eventSource: describeEvents(eventSource, caughtUp),
        logs: obs.logs(200),
        operator: {
          projects: projects?.status === 200
            ? (projects.json as { projects: DashboardProjects }).projects
            : [],
          env: operatorEnvAudit(env),
          ...(projects && projects.status !== 200
            ? {
              error: String(
                (projects.json as { error?: string }).error ?? "unavailable",
              ),
            }
            : {}),
        },
      });
    },
    stateJson: async () => {
      const { eventSource, caughtUp, events } = await readEvents(200);
      return {
        commit: (env.RELAY_GIT_COMMIT || "").trim(),
        runtimeUrl,
        sessions: obs.sessions(),
        eventSource,
        eventsCaughtUp: caughtUp,
        events,
        logs: obs.logs(400),
      };
    },
    collectTask: async ({ projectId, iid, token }) => {
      const sessions = await consoleLive.sessions().catch(() => []);
      return await consoleTaskDeps.task({ projectId, iid, token, sessions });
    },
    postComment: async ({ projectId, iid, token, body }) =>
      await consoleTaskDeps.comment({ projectId, iid, token, body }),
    collectSpecs: async ({ projectId, token, sessionId, slug }) => {
      const key = `${sessionId}:${projectId}:${slug ?? "*"}`;
      const cached = specCache.get(key);
      if (cached) return cached;
      const runs = await collectSpecRuns(consoleSpecDeps, {
        projectId,
        token,
        ...(slug ? { slug } : {}),
      });
      specCache.set(key, runs);
      return runs;
    },
    runtimeUrl,
    publicOrigin: (env.RELAY_PUBLIC_ORIGIN || "").trim(),
    allowedOrigins: (env.RELAY_ALLOWED_ORIGINS || "").trim(),
  };
  // One builder for the dispatch environment, so the webhook path and the
  // nightly re-drive's route wake a role through the same preflight, the same
  // clone rules, the same failure note and the same session index. A second
  // copy is how the two would drift.
  const postMrNote = deps.postMrNote ??
    ((opts: { projectId: string; mrIid: number; body: string; role?: string }) =>
      defaultPostRelayNote(opts, env));
  // Built once per handler: the reader holds a Postgres pool, and a per-request
  // build would leak one per wake.
  const transcripts = deps.transcripts ?? transcriptReaderFromEnv(env);
  const buildDispatchDeps = (client: RuntimeApi): DispatchDeps => ({
    client,
    preflight: deps.preflight ?? ((work) => defaultPreflight(work, env)),
    resolveClone: deps.resolveClone ??
      ((work) => resolveCloneFromEnv(work, env)),
    consumeColdStart: deps.consumeColdStart,
    ...(transcripts ? { transcripts } : {}),
    ...(deps.silentWakeWindowMs !== undefined
      ? { silentWakeWindowMs: deps.silentWakeWindowMs }
      : {}),
    ...(deps.sleep ? { sleep: deps.sleep } : {}),
    notifyFailure: deps.notifyFailure ??
      ((opts) =>
        postMrNote({
          projectId: opts.projectId,
          mrIid: opts.mrIid,
          role: opts.role,
          body: opts.message,
        })),
    recordSession: deps.recordSession ??
      ((opts) => defaultRecordSession(opts, env)),
  });

  const handleConsole = deps.consoleHandler ??
    createConsoleHandler(consoleConfig);
  const consoleSession = deps.consoleSession ??
    ((req: IncomingMessage) => resolveSession(req, consoleConfig));

  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || "/", "http://relay.local");
    const path = url.pathname;

    if (req.method === "GET" && path === "/health") {
      const commit = (env.RELAY_GIT_COMMIT || "").trim();
      const body = commit ? `ok ${commit}\n` : "ok\n";
      res.writeHead(200, { "Content-Type": "text/plain" }).end(body);
      return;
    }

    // The one `/api/*` route CI can read. The console's routes need a signed-in
    // browser; the integration job has no cookie but does hold the webhook
    // token, so the read is gated exactly like the write it reports on.
    if (req.method === "GET" && path === "/api/events") {
      const expected = (env.KIT_WEBHOOK_TOKEN || "").trim();
      const got = String(req.headers["x-gitlab-token"] || "");
      // Fail closed: no token configured means no anonymous read.
      if (!expected || got !== expected) {
        res.writeHead(401, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            error: expected
              ? "bad or missing x-gitlab-token"
              : "KIT_WEBHOOK_TOKEN unset",
          }),
        );
        return;
      }
      const rawLimit = Number(url.searchParams.get("limit"));
      const limit = Number.isFinite(rawLimit) && rawLimit > 0
        ? Math.min(Math.trunc(rawLimit), 200)
        : 100;
      const { eventSource, caughtUp, events } = await readEvents(limit);
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({ eventSource, eventsCaughtUp: caughtUp, events }),
      );
      return;
    }

    // The one route a CI job has that can create a session. Gated exactly like
    // `/api/events` — the same webhook token, failing closed when it is unset —
    // because the token holder could already forge a webhook that dispatches a
    // role. See `serveRedriveRequest` for what it re-checks.
    if (req.method === "POST" && path === REDRIVE_PATH) {
      const expected = (env.KIT_WEBHOOK_TOKEN || "").trim();
      const got = String(req.headers["x-gitlab-token"] || "");
      if (!expected || got !== expected) {
        res.writeHead(401, { "Content-Type": "application/json" }).end(
          JSON.stringify({
            outcome: "refused",
            reason: expected
              ? "bad or missing x-gitlab-token"
              : "KIT_WEBHOOK_TOKEN unset",
          }),
        );
        return;
      }
      const client = resolveClient(env, deps);
      await serveRedriveRequest(req, res, {
        env,
        client,
        dispatchDeps: client ? buildDispatchDeps(client) : null,
        readMr: deps.readMr ?? defaultReadMr,
        readMrLabelEvents: deps.readMrLabelEvents ?? defaultReadMrLabelEvents,
        readProjectPath: deps.readProjectPath ?? defaultReadProjectPath,
        ...(deps.now ? { now: deps.now } : {}),
      });
      return;
    }

    // Everything except /health and the webhook belongs to the console, which
    // owns `/` and gates `/debug` and `/api/*` on a GitLab session.
    if (await handleConsole(req, res, url)) return;
    // ---- the operator start routes ----------------------------------------
    // The panel on `/debug` calls these with the console session; a script can
    // send the relay's own runtime token as a bearer instead. Anything else on
    // this prefix answers 401 rather than 404, so a misconfigured client says
    // "unauthorized" instead of "not found".
    const operatorPrefix = "/api/operator/";
    const isOperatorRoute = path.startsWith(operatorPrefix);
    if (
      isOperatorRoute && !requireStartAuth(req.headers, env) &&
      !(await consoleSession(req))
    ) {
      res.writeHead(401, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          error:
            "sign in to the relay console, or send the relay's runtime token as Authorization: Bearer",
        }),
      );
      return;
    }

    if (req.method === "GET" && path === "/api/operator/env") {
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({ names: operatorEnvAudit(env) }),
      );
      return;
    }

    const lists = operatorLists;

    if (req.method === "GET" && path === "/api/operator/projects") {
      const result = await lists.projects();
      res.writeHead(result.status, { "Content-Type": "application/json" })
        .end(JSON.stringify(result.json));
      return;
    }

    if (req.method === "GET" && path === "/api/operator/mrs") {
      // Only ids the project list just served are offered to the picker, so an
      // unknown one is a 400 here rather than a GitLab read the picker never
      // asked for.
      const known = await lists.projects();
      const knownIds = known.status === 200
        ? (known.json as { projects: Array<{ id: string }> }).projects.map((x) =>
          x.id
        )
        : undefined;
      const result = await lists.mrs(url.searchParams.get("projectId"), knownIds);
      res.writeHead(result.status, { "Content-Type": "application/json" })
        .end(JSON.stringify(result.json));
      return;
    }

    if (req.method === "POST" && path === "/api/operator/start") {
      const raw = await bodyOr413(req, res, true);
      if (raw === null) return;
      let body: unknown;
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        res.writeHead(400, { "Content-Type": "application/json" }).end(
          JSON.stringify({ error: "body must be JSON" }),
        );
        return;
      }
      // A form POST sends Accept: text/html (or nothing); fetch() sends
      // application/json. Anything that names text/html gets the page.
      const accept = String(req.headers.accept ?? "").toLowerCase();
      const acceptsJson = !accept.includes("text/html");
      const result = await handleOperatorStart(
        body,
        {
          ...(resolveClient(env, deps) ? { client: resolveClient(env, deps)! } : {}),
          ...(deps.gitlabRead
            ? { gitlab: (read) => deps.gitlabRead!(read.path) }
            : {}),
          ...(deps.now ? { now: deps.now } : {}),
        },
        { acceptsJson, env },
      );
      if (acceptsJson || result.status !== 200) {
        res.writeHead(result.status, { "Content-Type": "application/json" })
          .end(JSON.stringify(result.json));
        return;
      }
      // No-JS fallback: the form POST lands here and gets a small page back
      // that links the session and returns to the dashboard.
      const data = result.json as {
        action: string;
        name: string;
        id: string;
        sessionUrl: string;
      };
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
        renderStartResult(data),
      );
      return;
    }

    if (isOperatorRoute) {
      res.writeHead(404, { "Content-Type": "application/json" }).end(
        JSON.stringify({ error: "not found" }),
      );
      return;
    }

    if (req.method !== "POST" || path !== "/hooks/gitlab") {
      res.writeHead(404).end("not found");
      return;
    }
    const expectedToken = (env.KIT_WEBHOOK_TOKEN || "").trim();
    const gotToken = String(req.headers["x-gitlab-token"] || "");
    // Fail closed: no token configured means no anonymous webhook is accepted.
    if (!expectedToken || gotToken !== expectedToken) {
      console.error(
        `relay: reject webhook ${path} (${
          expectedToken
            ? "bad or missing x-gitlab-token"
            : "KIT_WEBHOOK_TOKEN unset"
        })`,
      );
      res.writeHead(401, { "Content-Type": "text/plain" }).end("unauthorized");
      return;
    }
    try {
      const raw = await readBody(req);
      const event = JSON.parse(raw) as Record<string, unknown>;
      const kind = String(event.object_kind ?? "?");
      const gitlabUrl = gitlabBaseUrl(env);
      const fromHook = projectFromWebhook(event);
      const projectId = fromHook?.id || env.GITLAB_PROJECT_ID || "";
      const ref = fromHook?.defaultBranch || env.KIT_TRIGGER_REF || "main";
      const apiToken = gitlabToken(env);

      if (!projectId) {
        console.error(`relay: project id missing object_kind=${kind}`);
        res.writeHead(500).end("project id missing from webhook");
        return;
      }

      // Off the hot path: the hook that delivered this event exists, so the
      // check only repairs drift (URL, token, triggers). It is a GitLab list
      // call (~0.5-1s) that used to run before every ack and every dispatch;
      // it now runs in the background, at most once per project and URL per
      // `WEBHOOK_ENSURE_TTL_MS`, and a failure clears the slot for a retry.
      ensureWebhookOnce({ projectId, hookUrl: webhookHookUrl(env, req.headers) });

      const pushSha = pushCheckoutSha(event);
      if (kind === "push") {
        if (!pushSha) {
          console.log(
            `relay: ignore push project=${projectId} ref=${
              String(event.ref ?? "")
            }`,
          );
          res.writeHead(204).end();
          return;
        }
        // Ack before the (possibly slow) sync: it reads and writes the MR, and
        // a handler that outlives GitLab's ~10s webhook timeout is recorded as
        // a delivery failure (four in a row auto-disable the hook). A webhook
        // worker held for the whole sync also delays every hook queued behind
        // it, mentions included. GitLab does not retry a 500, so a failed sync
        // is only logged.
        res.writeHead(204).end();
        try {
          await syncPushFromRef({
            projectId,
            sha: pushSha,
            recordEvent: (event) => getRelayObservability().recordEvent(event),
          });
        } catch (error) {
          const message = errorMessage(error);
          console.error(
            `relay: push sync failed project=${projectId}: ${message}`,
          );
          return;
        }
        const defaultBranch = fromHook?.defaultBranch ||
          env.KIT_TRIGGER_REF ||
          "main";
        const pushedBranch = String(event.ref ?? "").replace(
          /^refs\/heads\//,
          "",
        );
        // A direct push to the default branch starts nothing. Documentation
        // happens on a merge request before its merge; a commit that skipped
        // one is found by the daily sweep, which opens a docs MR with the
        // evidence in front of a reviewer.
        if (pushedBranch === defaultBranch) {
          console.log(
            `relay: push to ${defaultBranch} project=${projectId} sha=${pushSha.slice(0, 8)} (no dispatch)`,
          );
        }
        return;
      }

      // --- Subscriptions: prompt the operator on a subscribed pipeline / MR ---
      // A `merge_request` matched by a subscription still rides the agent
      // branch below (one dispatch table, no second dispatcher); only the
      // `pipeline` kind goes no further.
      const facts = subscriptionFacts(event, projectId);
      let subscriptionLine: string | undefined;
      if (facts) {
        // Ack before the store read and the prompt: both are network calls that
        // can outlive GitLab's ~10s webhook timeout, and four timeouts in a row
        // auto-disable the hook (same reason as the push branch above).
        res.writeHead(204).end();
        try {
          // Not redundant with the note path: a pipeline the operator pushed
          // re-delivers with the operator as actor; prompting would loop it on
          // its own work.
          if (isMachineUsername(facts.actor)) {
            console.log(
              `relay: subscription ignored (bot actor ${facts.actor}) project=${projectId}`,
            );
          } else {
            const readSubscriptions = deps.readSubscriptions ??
              ((args: { projectId: string }) => defaultReadSubscriptions(args));
            const promptOperator = deps.promptOperator ??
              ((args: { session: string; prompt: string }) =>
                defaultPromptOperator(args, env, deps));
            const subscriptions = await readSubscriptions({ projectId });
            const matched = matchingSubscriptions(
              subscriptions,
              facts.subscriptionEvent,
            );
            if (matched.length === 0) {
              console.log(
                `relay: subscription no match project=${projectId} object=${facts.object} kind=${kind}`,
              );
            } else {
              const prompt = buildSubscriptionPrompt({
                projectPath: fromHook?.pathWithNamespace,
                projectId,
                object: facts.object,
                status: facts.status,
                url: facts.url,
                ref: facts.ref,
              });
              // One prompt per matched subscription's own session. The line is
              // also reused to enrich the MR dispatch below, so a subscribed MR
              // is reported once, not twice.
              const sessions = new Set(matched.map((sub) => sub.ownerSession));
              for (const session of sessions) {
                try {
                  await promptOperator({ session, prompt });
                } catch (error) {
                  // One unreachable session must not swallow the others.
                  const message = errorMessage(error);
                  console.error(
                    `relay: subscription prompt failed session=${session}: ${message}`,
                  );
                }
              }
              subscriptionLine = prompt;
            }
          }
        } catch (error) {
          const message = errorMessage(error);
          console.error(
            `relay: subscription dispatch failed project=${projectId}: ${message}`,
          );
        }
        // A pipeline falls through too: the operator prompt above is one
        // consumer of the event, and the CI wake below is the other. It used to
        // return here, so a red MR pipeline reached nobody.
      }

      // --- Issue sync: still create a project pipeline ---
      const syncVars = mapWebhookToTriggerVars(event);
      if (syncVars) {
        console.log(
          `relay: create sync pipeline project=${projectId} event=${syncVars.KIT_EVENT} action=${syncVars.KIT_ACTION || ""}`,
        );
        if (!apiToken) {
          console.error("relay: no GITLAB_TOKEN");
          res.writeHead(500).end("GITLAB_TOKEN required");
          return;
        }
        const upstream = await runProjectPipeline({
          gitlabUrl,
          projectId,
          token: apiToken,
          ref,
          variables: syncVars,
        });
        const text = await upstream.text();
        if (!upstream.ok) {
          console.error(
            `relay: gitlab ${upstream.status} project=${projectId} ${text.slice(0, 500)}`,
          );
        } else {
          console.log(`relay: ok ${upstream.status} project=${projectId}`);
        }
        res.writeHead(upstream.status, { "Content-Type": "application/json" })
          .end(text);
        return;
      }

      // --- Agent / lifecycle: Rig create / prompt / wipe (no MR pipelines) ---
      const client = resolveClient(env, deps);
      const dispatchDeps: DispatchDeps | null = client
        ? buildDispatchDeps(client)
        : null;
      // Ack before the dispatch: preflight + clone + the Rig trigger routinely
      // outlive GitLab's ~10s webhook timeout, which is recorded as a delivery
      // failure (and can auto-disable the hook after 4 in a row). The handler
      // still awaits the dispatch so the promise resolves after the work.
      // A matched `merge_request` subscription already acked above.
      if (!res.headersSent) res.writeHead(204).end();
      try {
        const handled = await handleAgentWebhook(event, {
          projectId,
          projectPath: fromHook?.pathWithNamespace,
          gitlabUrl,
          apiToken,
          dispatchDeps,
          fetchPrevNote,
          isOperatorActor,
          markColdStart,
          ...(deps.readMr ? { readMr: deps.readMr } : {}),
          ...(deps.writeMrLabels
            ? { writeMrLabels: deps.writeMrLabels }
            : {}),
          ...(deps.readMrPipelines
            ? { readMrPipelines: deps.readMrPipelines }
            : {}),
          ...(deps.readOpenJanitorMrs
            ? { readOpenJanitorMrs: deps.readOpenJanitorMrs }
            : {}),
          env,
          subscriptionLine,
        });
        if (!handled) {
          console.log(`relay: ignore object_kind=${kind}`);
          return;
        }
        if (handled.error) {
          console.error(`relay: ${handled.error}`);
          return;
        }
        console.log(
          `relay: dispatched ${handled.dispatched} session(s) project=${projectId} kind=${kind}`,
        );
      } catch (error) {
        const message = errorMessage(error);
        console.error(`relay: ${message}`);
      }
    } catch (error) {
      console.error("relay: handler error", error);
      if (!res.headersSent) {
        res.writeHead(400).end(
          errorMessage(error),
        );
      }
    }
  };
}

type AgentHandleResult =
  | null
  | { dispatched: number; error?: undefined }
  | { dispatched: number; error: string };

function missingRuntime(): AgentHandleResult {
  return { dispatched: 0, error: MISSING_RUNTIME };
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
  ctx: { apiToken: string; dispatchDeps: DispatchDeps | null },
  args: {
    projectId: string;
    mrIid: number;
    mrId: number;
    labels: string[];
    actor: string | undefined;
    run: (work: AgentWork) => Promise<unknown>;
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
    await gitlabForProject(args.projectId, ctx.apiToken).updateMergeRequest(
      args.mrIid,
      { labels: next.join(",") },
    );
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

/**
 * Clear every live-work label from an MR whose merge this event announced:
 * `status::*` and an open `human::question`.
 *
 * The GitLab console merge is the other door into the same state the `mr_merge`
 * tool leaves behind, so it gets the same record: a merged MR carries no status
 * and no open question. Two things follow from *where* this runs.
 *
 * It strips only a merge, never a close: `attrs` says which action fired, and a
 * closed MR's status is still the state someone needs to read. When the webhook
 * omits `state`, a non-null `merged_at` is the same fact.
 *
 * It re-reads before writing. `attrs.labels` is a snapshot from before the
 * merge, and writing that snapshot back could resurrect a label the merge path
 * already changed. Read, filter, write: the same order the tool uses.
 *
 * Best-effort by design: a label about a merge that already happened must never
 * fail the delivery or delay the split/documenter wake. Which also means a
 * failed read leaves the status in place — this path has no list to fall back
 * on that would not be the stale snapshot, and the nightly report names the
 * record while its window has moved. The write produces a
 * second `label_update` webhook on a merged MR, which resolves no state role
 * today and dispatches nobody.
 */
async function clearLiveWorkLabelsAfterMerge(
  ctx: {
    projectId: string;
    apiToken: string;
    readMr?: RelayDeps["readMr"];
    writeMrLabels?: RelayDeps["writeMrLabels"];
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
    if (!mr) return;
    const labels = withoutLiveWorkLabels(mr.labels);
    if (labels.length === mr.labels.length) return;
    await writeMrLabels({
      projectId: ctx.projectId,
      mrIid,
      labels,
      token: ctx.apiToken,
    });
  } catch (error) {
    console.error(
      `relay: merge live-work labels not cleared ` +
        `project=${ctx.projectId} mr=!${mrIid} (${errorMessage(error)})`,
    );
  }
}

/** The only fields a re-drive request may carry; anything else is refused. */
const REDRIVE_FIELDS = new Set(["projectId", "mrIid", "role"]);

/**
 * `POST /api/redrive` — the nightly report asking for one more wake.
 *
 * The one route a CI job has that can create a session. It is gated exactly like
 * `/api/events` (the same webhook token, failing closed when it is unset),
 * because it carries no new authority: a holder of that token could already
 * forge a webhook payload that dispatches a role. What it adds is the ability to
 * bypass the preflight's own-note latch, so its own re-checks are the brake —
 * a person holding the merge request, a role the labels no longer name, and a
 * session for that role already live all answer instead of dispatching.
 *
 * The body names project, merge request and role and nothing else. The prompt is
 * composed here from what the relay reads, so a token holder cannot put words in
 * a role's mouth; an unknown field is a refusal rather than text merged into the
 * wake.
 *
 * It writes no label, merges nothing, undrafts nothing and applies no
 * `human::question`. The wake's markers land on the merge request, because no
 * comment carried it.
 */
async function serveRedriveRequest(
  req: IncomingMessage,
  res: ServerResponse,
  opts: {
    env: NodeJS.ProcessEnv;
    /** Null when the relay has no runtime: the route then answers as refused. */
    client: RuntimeApi | null;
    dispatchDeps: DispatchDeps | null;
    readMr: (args: {
      projectId: string;
      mrIid: number;
      token: string;
    }) => Promise<{
      id: number;
      labels: string[];
      state: string;
      title?: string;
      webUrl?: string;
    } | null>;
    readMrLabelEvents: (args: {
      projectId: string;
      mrIid: number;
      token: string;
    }) => Promise<LaneLabelEvent[]>;
    /** `group/project`, for the session context a label-driven wake carries. */
    readProjectPath: (args: {
      projectId: string;
      token: string;
    }) => Promise<string | null>;
    now?: () => number;
  },
): Promise<void> {
  const answer = (status: number, body: unknown) => {
    res.writeHead(status, { "Content-Type": "application/json" }).end(
      JSON.stringify(body),
    );
  };
  const refuse = (status: number, reason: string) =>
    answer(status, { outcome: "refused", reason });
  const log = (line: string) => console.log(`relay: redrive ${line}`);

  const raw = await bodyOr413(req, res, true);
  if (raw === null) return;
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw || "{}");
  } catch {
    refuse(400, "body must be JSON");
    return;
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) {
    refuse(400, "body must be a JSON object");
    return;
  }
  const fields = parsed as Record<string, unknown>;
  const unknown = Object.keys(fields).find((key) => !REDRIVE_FIELDS.has(key));
  if (unknown) {
    // A body carrying prompt or status text is refused rather than merged into
    // the wake: the relay composes the prompt, so this is the only thing a
    // token holder could smuggle in.
    refuse(400, `unknown field ${unknown}: the relay composes the prompt`);
    return;
  }
  const projectId = typeof fields.projectId === "string"
    ? fields.projectId.trim()
    : "";
  const mrIid = Number(fields.mrIid);
  const role = typeof fields.role === "string" ? fields.role.trim() : "";
  if (!projectId) {
    refuse(400, "projectId required");
    return;
  }
  if (!/^\d+$/.test(projectId)) {
    // The id is the session-name segment (`agency-<id>-<iid>-<role>`), so a
    // project path would name a session no run ever had.
    refuse(400, "projectId must be the numeric project id");
    return;
  }
  if (!Number.isInteger(mrIid) || mrIid <= 0) {
    refuse(400, "mrIid must be a positive integer");
    return;
  }
  if (!isAgentRole(role)) {
    refuse(400, `role must be an MR agent role, not ${role || "(empty)"}`);
    return;
  }
  const client = opts.client;
  const dispatchDeps = opts.dispatchDeps;
  if (!client || !dispatchDeps) {
    refuse(503, MISSING_RUNTIME);
    return;
  }
  const apiToken = gitlabToken(opts.env);
  if (!apiToken) {
    refuse(503, "GITLAB_TOKEN unset");
    return;
  }

  let mr: Awaited<ReturnType<typeof opts.readMr>>;
  try {
    mr = await opts.readMr({ projectId, mrIid, token: apiToken });
  } catch (error) {
    const message = errorMessage(error);
    refuse(
      /(^|\D)404(\D|$)/.test(message) ? 404 : 502,
      `merge request unreadable (${message.slice(0, 160)})`,
    );
    return;
  }
  if (!mr) {
    refuse(404, "unknown project or merge request");
    return;
  }
  // The job's read is minutes old by the time this arrives, so every guard is
  // re-checked against the state the wake would actually start from.
  if (mr.state !== "opened") {
    refuse(409, `merge request is ${mr.state}`);
    return;
  }
  if (waitsOnAPerson(mr.labels)) {
    refuse(409, "a person holds this merge request");
    return;
  }
  const named = roleFromLabels(mr.labels);
  if (named !== role) {
    refuse(409, `labels name ${named ?? "no role"}, not ${role}`);
    return;
  }

  const sessionName = agencySessionName(projectId, mrIid, role);
  let session: { status?: string } | null;
  try {
    session = await client.getByName(sessionName);
  } catch (error) {
    // "Unverified" is a refusal, so the job tries again tomorrow instead of
    // counting an attempt it could not make.
    refuse(
      502,
      `session state unreadable (${errorMessage(error).slice(0, 160)})`,
    );
    return;
  }
  // The runtime's own live-turn rule, not a second copy of it: a status added or
  // renamed there must not silently disarm this guard.
  if (session && isWorkingStatus(String(session.status))) {
    log(
      `skipped project=${projectId} mr=!${mrIid} role=${role} ` +
        `state=${session.status} session=${sessionName}`,
    );
    answer(200, {
      outcome: "skipped",
      reason: `session ${session.status}`,
      session: sessionName,
    });
    return;
  }

  // The waiting period the wake names: the status label the MR carries and its
  // newest `add`. A history nobody can read costs the prompt its timestamp, not
  // the wake — the role still has the MR and its notes.
  const statusLabel = parseMrStatus(mr.labels) ??
    mr.labels.find((label) => label.startsWith("status::")) ?? "status";
  let clockAt: string | null = null;
  try {
    const events = await opts.readMrLabelEvents({
      projectId,
      mrIid,
      token: apiToken,
    });
    clockAt = statusClock(mr.labels, events)?.at ?? null;
  } catch (error) {
    log(
      `clock unreadable project=${projectId} mr=!${mrIid} ` +
        `(${errorMessage(error).slice(0, 120)})`,
    );
  }
  const nowMs = opts.now?.() ?? Date.now();
  const waited = clockAt === null ? undefined : Math.max(
    0,
    Math.floor((nowMs - Date.parse(clockAt)) / 3_600_000),
  );
  // A label-driven wake gets the project path from the webhook; this one has to
  // read it, because the session context and the memory project both key on it
  // and `Project: (unknown)` is what a recreated session would otherwise record.
  let projectPath: string | null = null;
  try {
    projectPath = await opts.readProjectPath({ projectId, token: apiToken });
  } catch (error) {
    log(
      `project path unreadable project=${projectId} ` +
        `(${errorMessage(error).slice(0, 120)})`,
    );
  }

  const work: AgentWork = {
    projectId,
    mrIid,
    mrId: mr.id,
    role,
    mode: "agent",
    reason: "nightly_redrive",
    redrive: { statusLabel, clockAt },
    ...(projectPath ? { projectPath } : {}),
    ...(mr.title ? { mrTitle: mr.title } : {}),
    ...(mr.webUrl ? { mrUrl: mr.webUrl } : {}),
    message: redriveWakeMessage({
      mrIid,
      role,
      statusLabel,
      clockAt,
      ...(projectPath ? { projectPath } : {}),
      ...(mr.title ? { mrTitle: mr.title } : {}),
      ...(mr.webUrl ? { mrUrl: mr.webUrl } : {}),
      ...(waited !== undefined && Number.isFinite(waited)
        ? { waitedHours: waited }
        : {}),
    }),
  };
  // Ack before the dispatch, the way the webhook route acks before its own. The
  // relay sits behind Cloudflare, whose origin timeout turns any answer slower
  // than ~100 s into a 524 with no body — and a cold create is exactly the case
  // that outlives it. Answering first means `sent` is "the relay took it", which
  // is what the ledger's `sent` records; the alternative records `refused` for a
  // wake that landed, loses the attempt and drives the same key again tomorrow.
  //
  // Everything that can refuse is decided above this line and still answers
  // synchronously. What this trades away is a dispatch that throws after the
  // ack: the relay's failure note names the role and the reason on the merge
  // request, and the next night escalates that clock — which is the outcome a
  // second night on it wants anyway.
  answer(200, { outcome: "sent", session: sessionName });
  log(
    `accepted project=${projectId} mr=!${mrIid} role=${role} ` +
      `session=${sessionName}`,
  );
  try {
    const dispatched = await dispatchAgentWork(work, dispatchDeps);
    log(
      `dispatched project=${projectId} mr=!${mrIid} role=${role} ` +
        `action=${dispatched.action} session=${dispatched.id}`,
    );
  } catch (error) {
    log(
      `dispatch failed project=${projectId} mr=!${mrIid} role=${role} ` +
        `(${errorMessage(error).slice(0, 160)})`,
    );
  }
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
    readMr?: RelayDeps["readMr"];
    writeMrLabels?: RelayDeps["writeMrLabels"];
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

async function handleAgentWebhook(
  event: Record<string, unknown>,
  ctx: {
    projectId: string;
    projectPath?: string;
    gitlabUrl: string;
    apiToken: string;
    dispatchDeps: DispatchDeps | null;
    fetchPrevNote: FetchPreviousNoteAuthorFn;
    isOperatorActor: (user: OperatorActor) => Promise<boolean>;
    markColdStart: MarkColdStartHintFn;
    readMr?: RelayDeps["readMr"];
    writeMrLabels?: RelayDeps["writeMrLabels"];
    readMrPipelines?: RelayDeps["readMrPipelines"];
    readOpenJanitorMrs?: RelayDeps["readOpenJanitorMrs"];
    /** The handler's environment: janitor create env, repo URL override. */
    env: NodeJS.ProcessEnv;
    /**
     * Set when a stored subscription matched this event, so the operator does
     * not get a second session for its own MR. Prepended to the MR dispatch
     * message; the MR path itself is unchanged.
     */
    subscriptionLine?: string;
  },
): Promise<AgentHandleResult> {
  const kind = event.object_kind;
  const run = (work: AgentWork) => {
    if (!ctx.dispatchDeps) return Promise.reject(new Error(MISSING_RUNTIME));
    // Enrich, do not re-dispatch: a subscribed MR that has an agent-facing
    // dispatch (a label-flip wake) carries the subscription line in that same
    // message. Mechanical runs are deliberately left alone — the scaffolder
    // split prompt is a scripted instruction where "decide whether to act"
    // invites deliberation, and `wipe` has no message at all.
    const enrich = ctx.subscriptionLine && work.mode === "agent" &&
      work.message;
    const message = enrich
      ? `${ctx.subscriptionLine}\n\n${work.message}`
      : work.message;
    return dispatchAgentWork(
      {
        ...work,
        message,
        projectPath: work.projectPath ?? ctx.projectPath,
      },
      ctx.dispatchDeps,
    );
  };

  if (kind === "note") {
    const user = event.user as
      | { id?: number | string; username?: string }
      | undefined;
    const attrs = event.object_attributes as Record<string, unknown> | undefined;
    const mr = event.merge_request as Record<string, unknown> | undefined;
    if (!attrs || !mr) return null;
    if (attrs.system === true) return null;

    const noteBody = String(attrs.note ?? attrs.description ?? "").slice(
      0,
      4000,
    );
    // Parsed once: the bot-drop guard and the operator note's role list are the
    // same answer to "which roles does this note name".
    const mentions = parseKitMentions(noteBody);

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
    const botActor = isMachineUsername(user?.username);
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
          `mr=!${Number(mr.iid)} user=${user?.username ?? "?"} ` +
          `operator=${operator}`,
      );
    }
    if (botActor && !operator) return null;

    const mrIid = Number(mr.iid);
    const mrId = Number(mr.id ?? 0);
    const labels = labelsFrom(mr);
    // A human replying is the answer to an agent's question. Clear the marker
    // before dispatch so the reply that unblocks the agent also unblocks the
    // merge it was refusing; a failed write leaves the note wake intact. An
    // operator note is not an answer: the question stays open and the merge
    // stays refused.
    if (!operator && ctx.apiToken && labels.includes(HUMAN.question)) {
      await clearQuestionOnReply(ctx, mrIid);
    }
    const currentNoteId = typeof attrs.id === "number"
      ? attrs.id
      : Number(attrs.id) || undefined;
    let previousNoteAuthor: string | null = null;
    // An operator request dispatches the roles it names and nothing else, so
    // the previous author is not read for it (it would add a role).
    if (!operator && ctx.apiToken) {
      previousNoteAuthor = await ctx.fetchPrevNote({
        gitlabUrl: ctx.gitlabUrl,
        projectId: ctx.projectId,
        token: ctx.apiToken,
        mrIid,
        currentNoteId,
      });
    }
    const roles = operator
      ? resolveDispatchRoles({ labels, mentions, mentionsOnly: true }).filter(
        (role) => role !== "operator",
      )
      : resolveDispatchRoles({
        labels,
        noteBody,
        previousNoteAuthor,
        ignoreStateRole: String(mr.state ?? "") === "merged" ||
          String(mr.state ?? "") === "closed",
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
    const mrTitle = String(
      mr.title ?? attrs.title ?? "",
    ).trim() || undefined;
    const mrUrl = String(mr.web_url ?? mr.url ?? "").trim() || undefined;
    const author = user?.username || undefined;
    let n = 0;
    for (const role of roles) {
      await run({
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

  if (kind === "pipeline") {
    const mrIid = pipelineMrIid(event);
    const status = pipelineStatus(event);
    if (!mrIid || !status) return null;
    if (!ctx.apiToken) return null;
    if (!ctx.dispatchDeps) return missingRuntime();
    const readMr = ctx.readMr ?? defaultReadMr;
    const readPipelines = ctx.readMrPipelines ?? defaultReadMrPipelines;
    const mr = await readMr({
      projectId: ctx.projectId,
      mrIid,
      token: ctx.apiToken,
    });
    if (!mr) return null;
    const pipelines = await readPipelines({
      projectId: ctx.projectId,
      mrIid,
      token: ctx.apiToken,
    }).catch(() => []);
    const decision = decidePipelineWake({
      pipelineStatus: status,
      labels: mr.labels,
      mrState: mr.state,
      consecutiveFailures: leadingFailures(pipelines),
      capAlreadyNotified: ciCapNotified.has(ciCapKey(ctx.projectId, mrIid)),
    });
    console.log(
      `relay: pipeline project=${ctx.projectId} mr=!${mrIid} status=${status} ` +
        `wake=${decision.wake} reason=${decision.reason}`,
    );
    if (!decision.wake) return { dispatched: 0 };
    if (decision.reason === "ci_failed_cap") {
      ciCapNotified.add(ciCapKey(ctx.projectId, mrIid));
    }
    await run({
      projectId: ctx.projectId,
      mrIid,
      mrId: mr.id,
      role: decision.role,
      mode: "agent",
      message: ciWakeMessage(decision, mrIid),
      reason: decision.reason,
      // A pipeline result is a new fact even when the role posted since the
      // last label change; the preflight latch would drop exactly the wake the
      // role promised to act on.
      pipelineResult: true,
    });
    return { dispatched: 1 };
  }

  if (kind === "merge_request") {
    const attrs = event.object_attributes as Record<string, unknown> | undefined;
    if (!attrs) return null;
    const action = String(attrs.action ?? "");
    const mrIid = Number(attrs.iid);
    const mrId = Number(attrs.id ?? 0);
    const attrLabels = labelsFrom(attrs);
    const labels = attrLabels.length > 0 ? attrLabels : labelTitles(event.labels);

    console.log(
      `relay: mr project=${ctx.projectId} mr=!${mrIid} action=${action} ` +
        `labels=${labels.join(",") || "(none)"}`,
    );

    if (action === "reopen") {
      await ctx.markColdStart(ctx.projectId, mrIid);
      console.log(
        `relay: cold-start hint project=${ctx.projectId} mr=!${mrIid}`,
      );
      return { dispatched: 0 };
    }

    if (action === "close") {
      if (!ctx.dispatchDeps) return missingRuntime();
      await run(wipeWork({
        projectId: ctx.projectId,
        mrIid,
        mrId,
        reason: "mr_closed",
      }));
      return { dispatched: 1 };
    }

    if (action === "merge") {
      // Above the runtime guard: the label is a record about a merge that
      // already happened, and a relay with no Rig still owes GitLab that
      // record. The write is best-effort — a failed label must never turn a
      // delivered merge into an error response, and it must not delay or skip
      // the split/documenter wake below.
      //
      // The write produces a second `label_update` webhook. Today that resolves
      // no state role (the MR is merged), so it dispatches nobody; if `merge`
      // ever consults `hasKitOrStatusLabelChange`, this becomes a loop.
      if (ctx.apiToken) {
        // A close is not a merge, so it keeps its status label.
        const terminalMerge = attrs.state === "merged" ||
          attrs.merged_at != null;
        if (terminalMerge) {
          await clearLiveWorkLabelsAfterMerge(ctx, mrIid);
        }
      }
      if (!ctx.dispatchDeps) return missingRuntime();
      let n = 0;
      const title = String(attrs.title ?? "");
      const defaultBranch = String(
        (event.project as { default_branch?: string } | undefined)
          ?.default_branch ||
          process.env.KIT_TRIGGER_REF ||
          "main",
      );
      if (labels.includes(KIT.spec)) {
        console.log(
          `relay: mr merge → scaffolder split project=${ctx.projectId} mr=!${mrIid}`,
        );
        await run({
          projectId: ctx.projectId,
          mrIid,
          mrId,
          role: "scaffolder",
          mode: "split",
          message: buildSplitModeMessage({
            mode: "split",
            mrIid,
            title,
            defaultBranch,
          }),
          reason: "mr_merged_spec",
        });
        n += 1;
      } else if (labels.includes(KIT.epic)) {
        console.log(
          `relay: mr merge → scaffolder epic-split project=${ctx.projectId} mr=!${mrIid}`,
        );
        await run({
          projectId: ctx.projectId,
          mrIid,
          mrId,
          role: "scaffolder",
          mode: "epic-split",
          message: buildSplitModeMessage({
            mode: "epic-split",
            mrIid,
            title,
            defaultBranch,
          }),
          reason: "mr_merged_epic",
        });
        n += 1;
      } else if (labels.includes(KIT.docs)) {
        await run(wipeWork({
          projectId: ctx.projectId,
          mrIid,
          mrId,
          reason: "mr_merged",
        }));
        n += 1;
        console.log(
          `relay: mr merge wipe-only ${KIT.docs} project=${ctx.projectId} mr=!${mrIid}`,
        );
      } else {
        // Nothing runs after a merge now. The documentation step happened on
        // the branch, before this merge, so the only work left is clearing the
        // MR's sessions.
        await run(wipeWork({
          projectId: ctx.projectId,
          mrIid,
          mrId,
          reason: "mr_merged",
        }));
        n += 1;
      }
      // A merged refactor empties the janitor's direct lane, so ask for the
      // next one now instead of at the next cron. The helper refuses while a
      // refactor or a janitor plan is already open, and leaves the schedule to
      // cover that case.
      n += await maybeSweepJanitorAfterRefactorMerge({
        labels,
        projectId: ctx.projectId,
        projectPath: ctx.projectPath,
        mrIid,
        gitlabUrl: ctx.gitlabUrl,
        defaultBranch,
        apiToken: ctx.apiToken,
        client: ctx.dispatchDeps.client,
        readOpenJanitorMrs: ctx.readOpenJanitorMrs,
        env: ctx.env,
      });
      return { dispatched: n };
    }

    if (action === "open") {
      // A kit-* agent opens an MR already labelled, so no label-update event
      // follows and the lane role would never wake. Dispatch those.
      // The guardian is `kit-guardian`, so kit::protector self-advance flows
      // through this same path — no separate branch.
      const actor = (event.user as { username?: string } | undefined)?.username;
      if (!isKitAgentUsername(actor)) {
        return await dispatchHumanOpenedMr(ctx, {
          projectId: ctx.projectId,
          mrIid,
          mrId,
          labels,
          actor,
          run,
        });
      }
      if (!ctx.dispatchDeps) return missingRuntime();
      // The opener already acted; without this a scaffolder-opened draft spec
      // would dispatch the scaffolder onto its own new MR.
      const actingRole = roleFromKitUsername(actor);
      const roles = resolveDispatchRoles({ labels })
        .filter((role) => role !== actingRole);
      console.log(
        `relay: mr open project=${ctx.projectId} mr=!${mrIid} ` +
          `roles=${roles.join(",") || "(none)"} (actor=${actor})`,
      );
      if (roles.length === 0) return { dispatched: 0 };
      let n = 0;
      for (const role of roles) {
        await run({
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

    if (action === "update") {
      const delta = labelDelta(event);
      const mrState = String(attrs.state ?? "");
      const answered = delta.removed.includes(HUMAN.question) &&
        mrState !== "merged" && mrState !== "closed";
      const actor = (event.user as { username?: string } | undefined)?.username;
      // The relay clears `human::question` itself when a person replies, so the
      // label-update event it causes must not wake the role a second time: the
      // note path already dispatched it. A person removing the label by hand is
      // a wake of its own — that is how "go ahead" is said without a note.
      const selfCleared = answered && isMachineUsername(actor);
      if (
        !hasKitOrStatusLabelChange(event) && (!answered || selfCleared)
      ) {
        console.log(
          `relay: mr update ignored (no kit/status/human question change) ` +
            `project=${ctx.projectId} mr=!${mrIid}`,
        );
        return null;
      }
      if (!ctx.dispatchDeps) return missingRuntime();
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
        await run({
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

    return null;
  }

  return null;
}

if (
  process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href
) {
  installRelayConsoleTee();
  const port = Number(process.env.PORT || 8787);
  const handler = createRelayHandler();
  createServer((req, res) => {
    handler(req, res).catch((error) => {
      console.error("relay handler failed", error);
      if (!res.headersSent) {
        res.writeHead(500, { "Content-Type": "text/plain" });
      }
      res.end();
    });
  }).listen(port, () => {
    console.log(`slopkit webhook relay on :${port}`);
  });
}
