import { errorMessage } from "../src/errors.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { Pool } from "pg";
import {
  createOperatorIdentity,
  type OperatorActor,
} from "../src/relay/operator-identity.ts";
import { markColdStartHint as defaultMarkColdStartHint } from "../src/relay/cold-start.ts";
import type { TriggerVars } from "../src/relay/gitlab-payload.ts";
import type {
  CloseIssueLaneFn,
  FetchPreviousNoteFn,
  ListChangeFilesFn,
  ListDraftTasksFn,
  MarkColdStartHintFn,
  OpenIssueLaneFn,
  PreviousNote,
  ReadFileAtRefFn,
  ReadMrFn,
  ReadMrLabelEventsFn,
  ReadMrPipelinesFn,
  ReadRunJobsFn,
  ReadProjectPathFn,
  WriteMrLabelsFn,
} from "../src/relay/types.ts";
import type { KitRole } from "../src/roles.ts";
import { forgeKindFromEnv } from "../src/forge/from-env.ts";
import { envForgeConnection } from "../src/tenants/env-tenant.ts";
import type { TokenProvider } from "../src/tenants/tokens.ts";
import type { ForgeConnection } from "../src/tenants/types.ts";
import { createDailyRunClaims } from "../src/scheduler/claims.ts";
import { createRelayScheduler } from "../src/scheduler/scheduler.ts";
import {
  tenantRegistryFromEnv,
  tenantStoreFromEnv,
  type TenantRegistry,
} from "../src/tenants/registry.ts";
import {
  resolveEnvRefs,
  secretStoreFromEnv,
  type SecretStore,
} from "../src/tenants/secrets.ts";
import {
  hostedAdminProblems,
  hostedAppFromEnv,
  isHosted,
} from "../src/tenants/hosted.ts";
import type { TenantStore } from "../src/tenants/store.ts";
import {
  gitlabApiUrlForBase,
  gitlabToken,
} from "../src/gitlab/env.ts";
import { gitlabFetch } from "../src/gitlab/http.ts";
import type { Subscription } from "../src/subscriptions/types.ts";
import {
  resolveCloneFromEnv,
  transcriptReaderFromEnv,
  type DispatchDeps,
  type RuntimeApi,
  type TranscriptReader,
} from "./dispatch.ts";
import {
  createRelayObservability,
  getRelayObservability,
  installRelayConsoleTee,
  setRelayObservability,
  type EventPersist,
  type RelayObservability,
} from "./observability.ts";
import {
  ciCapNotified,
  defaultEnsureWebhook,
  defaultListChangeFiles,
  defaultListDraftTasks,
  defaultPostRelayNote,
  defaultPreflight,
  defaultPromptOperator,
  defaultReadFileAtRef,
  defaultReadMr,
  defaultReadMrLabelEvents,
  defaultReadMrPipelines,
  defaultReadProjectPath,
  defaultReadRunJobs,
  defaultReadSubscriptions,
  defaultRecordSession,
  defaultSyncPushFromRef,
  defaultWriteMrLabels,
  forgeForProject,
  resolveClient,
} from "./env-deps.ts";
import { eventLogFromEnv, type RelayEventLog } from "./event-log.ts";
import {
  dispatchIntentsFromEnv,
  type DispatchIntent,
  type DispatchIntents,
} from "./dispatch-intents.ts";
import {
  RECOVERY_DELAY_MS,
  RECOVERY_MAX_AGE_MS,
  RECOVERY_MIN_AGE_MS,
  shutdownRelay,
} from "./shutdown.ts";
import {
  createConnectionHandlers,
  type RelayHandler as ConnectionRelayHandler,
} from "./connection-handlers.ts";
import { sendBody } from "./reply.ts";
import { dispatchAgentEvent } from "./agent-dispatch/dispatcher.ts";
import { createConnectionsHandler } from "./routes/connections.ts";
import { createHostedAccountHandler } from "./routes/hosted-account.ts";
import { createHostedAppHandler } from "./routes/hosted-app.ts";
import { createHostedClosedHandler } from "./routes/hosted-closed.ts";
import { createEventsHandler } from "./routes/events.ts";
import { createHealthHandler } from "./routes/health.ts";
import { createOperatorHandler } from "./routes/operator.ts";
import { createRedriveHandler } from "./routes/redrive.ts";
import type { RouteHandler } from "./routes/types.ts";
import { createWebhookHandler } from "./webhook.ts";
import { renderRelayDashboard } from "./web.ts";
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
} from "./console/live.ts";
import { createTtlCache } from "./ttl-cache.ts";
import { oauthConfigFromEnv } from "./console/oauth.ts";
import { sessionStoreFromEnv } from "./console/store-from-env.ts";
import { createHostedAdmin } from "./console/hosted-admin.ts";
import type { ConsoleSession } from "./console/sessions.ts";
import { createOperatorListRoutes } from "./operator-api.ts";
import { operatorEnvAudit } from "../src/runtime/operator-env.ts";
import {
  createLabelWakeGate,
  closeLaneIssue,
  ensureLabelCatalog,
  isEnrolled,
  openLaneFromIssue,
} from "../src/relay/forge-lane.ts";
/** Shape the dashboard needs from the project list. */
type DashboardProjects = Array<{ id: string; path: string; name: string }>;

/**
 * The previous non-system note: its author, and its body when the reader has
 * it, so a role marker can say which role wrote it. A bare string is an author
 * alone.
 */
export type FetchPreviousNoteAuthorFn = FetchPreviousNoteFn;

export type RelayDeps = {
  /**
   * Start a project pipeline for issue events (the `kit:sync-webhook` job).
   * On by default for the relay's own tenant, whose projects include
   * `agentic.yml`; a stored connection's handler turns it off, because its
   * projects do not, and a pipeline there would run their own CI instead.
   */
  issuePipelines?: boolean;
  /**
   * The forge connection webhooks arrive on: whose accounts are ours, and how
   * a note summons a role. Defaults to the env tenant's GitLab connection.
   */
  connection?: ForgeConnection;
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
    sha: string | null;
    previousSha: string | null;
    recordEvent?: RelayObservability["recordEvent"];
  }) => Promise<void>;
  /** The durable event log; `null` runs the relay on its in-memory ring. */
  eventLog?: RelayEventLog | null;
  /**
   * Where wakes are recorded before their dispatch, for the next relay to
   * resend what this one did not finish. Defaults to the relay's database;
   * `null` records nothing.
   */
  dispatchIntents?: DispatchIntents | null;
  /**
   * This handler's key in that record: `""` (the default) for the env tenant,
   * the connection (and repository) key for a stored connection's handler.
   */
  intentHandler?: string;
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
  /** `null` turns the silent-wake detector off (a runtime whose streams this relay cannot read). */
  transcripts?: TranscriptReader | null;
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
  /**
   * Read an MR's global id, labels and state; tests replace it.
   *
   * `hasConflicts` and `detailedMergeStatus` ride the same read because the
   * re-drive's wake names the refusal the merge reports; a caller that only
   * needs labels may leave them out, and the wake then names no refusal rather
   * than inventing one.
   */
  /**
   * How long a GitHub label delivery waits before the relay reads the change's
   * labels. A status change is two deliveries (the old label off, the new one
   * on); after the wait both read the same state, and the label-wake gate
   * admits one. Tests pass 0.
   */
  labelSettleMs?: number;
  /**
   * Create the agency labels on an enrolled repository that has no CI job for
   * it (`kit:ensure-labels`). Runs once per project per
   * `LABEL_ENSURE_TTL_MS`. Tests inject a recorder.
   */
  ensureLabels?: (opts: { projectId: string; defaultBranch: string }) => Promise<
    "ensured" | "not-enrolled"
  >;
  /** Open the lane change a summon on an issue asks for. Tests inject it. */
  openIssueLane?: OpenIssueLaneFn;
  /**
   * Close the issue a merged task's lane was opened for (`closeLaneIssue`).
   * Tests inject it.
   */
  closeIssueLane?: CloseIssueLaneFn;
  readMr?: ReadMrFn;
  /**
   * The dependency scan's readers. Tests inject them on a merge or close case;
   * the production entries (the router and connection handlers) wire the
   * forge-backed defaults beside the other reader defaults.
   */
  listDraftTasks?: ListDraftTasksFn;
  listChangeFiles?: ListChangeFilesFn;
  readFileAtRef?: ReadFileAtRefFn;
  /**
   * `group/project` for one project id, for the re-drive's session context.
   * Tests inject it so no handler test reaches GitLab.
   */
  readProjectPath?: ReadProjectPathFn;
  /**
   * Write an MR's full label list. Used by the merge strip and by the
   * `human::question` clear, so it is not merge-only; tests assert on the
   * list it was given.
   */
  writeMrLabels?: WriteMrLabelsFn;
  /**
   * An MR's label history, for the re-drive's waiting period.
   *
   * The re-drive request names project, merge request and role only, so the
   * relay reads the status label and its clock itself and composes the prompt
   * from them. Tests inject this so no handler test reaches GitLab.
   */
  readMrLabelEvents?: ReadMrLabelEventsFn;
  /**
   * The MR's pipelines; tests replace it.
   *
   * The order is the host's business, so the id rides along and the newest is
   * picked by id. A list with no ids cannot be ordered, which is answered with
   * no pipeline fact rather than with a guess.
   */
  readMrPipelines?: ReadMrPipelinesFn;
  /**
   * One CI run's job statuses, for judging a failed run from its jobs. Tests
   * inject it so no handler test reaches GitLab.
   */
  readRunJobs?: ReadRunJobsFn;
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
  /** Clock for the panel list and clone URL caches (tests). */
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

/** Create a branch/tag pipeline (source=api). Custom variables work here. */
export async function createProjectPipeline(opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  ref: string;
  variables: TriggerVars;
}): Promise<Response> {
  const variables = Object.entries(opts.variables).map(([key, value]) => ({
    key,
    value,
  }));
  return gitlabFetch({
    apiUrl: gitlabApiUrlForBase(opts.gitlabUrl),
    token: opts.token,
    method: "POST",
    path: `/projects/${encodeURIComponent(opts.projectId)}/pipeline`,
    body: {
      ref: opts.ref,
      variables,
    },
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
): Promise<PreviousNote | null> {
  if (!opts.token) return null;
  const res = await gitlabFetch({
    apiUrl: gitlabApiUrlForBase(opts.gitlabUrl),
    token: opts.token,
    path: `/projects/${encodeURIComponent(opts.projectId)}` +
      `/merge_requests/${opts.mrIid}/notes?sort=desc&per_page=50`,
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
    body?: string;
    author?: { username?: string };
  }>;
  for (const note of notes) {
    if (opts.currentNoteId != null && note.id === opts.currentNoteId) continue;
    if (note.system === true) continue;
    const username = note.author?.username;
    if (username) {
      return { author: username, ...(note.body ? { body: note.body } : {}) };
    }
  }
  return null;
}

/**
 * `fetchPreviousNoteAuthor` through the forge port, for forges other than
 * GitLab: the newest person-written note before the current one.
 */
export function forgePreviousNote(env: NodeJS.ProcessEnv): FetchPreviousNoteAuthorFn {
  return async (opts) => {
    if (!opts.token) return null;
    const notes = await forgeForProject(opts.projectId, opts.token, env)
      .listChangeNotes(opts.mrIid);
    for (const note of [...notes].reverse()) {
      if (opts.currentNoteId != null && note.id === opts.currentNoteId) continue;
      if (note.system) continue;
      const author = note.author?.username;
      if (author) return { author, ...(note.body ? { body: note.body } : {}) };
    }
    return null;
  };
}

/** How long a successful webhook check holds before the next event re-checks. */
const WEBHOOK_ENSURE_TTL_MS = 60 * 60 * 1000;

/** How long an enrolled project's labels hold before an event checks them again. */
const LABEL_ENSURE_TTL_MS = 6 * 60 * 60 * 1000;
/** How long a project without `.slopkit/config.*` waits before it is read again. */
const LABEL_NOT_ENROLLED_TTL_MS = 10 * 60 * 1000;
/** How long a project's clone URL holds: short, because projects get renamed. */
const CLONE_URL_TTL_MS = 5 * 60 * 1000;
/** See `RelayDeps.labelSettleMs`. */
const LABEL_SETTLE_MS = 2500;
/** Two deliveries of one label state closer than this wake once. */
const LABEL_WAKE_WINDOW_MS = 60 * 1000;

/**
 * A stored connection's handler reads and writes through its own env (its
 * forge, its host), not the process env the default readers fall back to.
 */
function withConnectionReaders(deps: RelayDeps, env: NodeJS.ProcessEnv): RelayDeps {
  return {
    readProjectPath: (opts) => defaultReadProjectPath({ ...opts, env }),
    writeMrLabels: (opts) => defaultWriteMrLabels({ ...opts, env }),
    readMrLabelEvents: (opts) => defaultReadMrLabelEvents({ ...opts, env }),
    readMrPipelines: (opts) => defaultReadMrPipelines({ ...opts, env }),
    readRunJobs: (opts) => defaultReadRunJobs({ ...opts, env }),
    ...withDependencyScanReaders(deps, env),
  };
}

/**
 * The dependency scan's live readers, bound to one handler's env.
 *
 * `readMr` rides along because the merge gate reads the other blockers'
 * states. Wired at the production entries (the env tenant through
 * `createRelayRouter` and stored connections through `withConnectionReaders`)
 * rather than inside `createRelayHandler`: a handler built with stub deps must
 * never reach the network for a scan it did not wire, which is what the
 * existing webhook close cases pin.
 */
function withDependencyScanReaders(
  deps: RelayDeps,
  env: NodeJS.ProcessEnv,
): RelayDeps {
  return {
    readMr: deps.readMr ?? ((opts) => defaultReadMr({ ...opts, env })),
    listDraftTasks: deps.listDraftTasks ??
      ((opts) => defaultListDraftTasks({ ...opts, env })),
    listChangeFiles: deps.listChangeFiles ??
      ((opts) => defaultListChangeFiles({ ...opts, env })),
    readFileAtRef: deps.readFileAtRef ??
      ((opts) => defaultReadFileAtRef({ ...opts, env })),
    ...deps,
  };
}

export function createRelayHandler(
  env: NodeJS.ProcessEnv = process.env,
  given: RelayDeps = {},
) {
  const deps = given.connection ? withConnectionReaders(given, env) : given;
  const connection = deps.connection ?? envForgeConnection(env);
  const markColdStart = deps.markColdStartHint ?? defaultMarkColdStartHint;
  const fetchPrevNote = deps.fetchPreviousNoteAuthor ??
    (forgeKindFromEnv(env) === "github"
      ? forgePreviousNote(env)
      : fetchPreviousNoteAuthor);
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

  // A repository on a connection without `agentic.yml` gets its labels from
  // the relay, the first time an event shows it enrolled (and again after
  // `LABEL_ENSURE_TTL_MS`). The env tenant's GitLab projects keep the CI job.
  const relayEnsuresLabels = deps.ensureLabels !== undefined ||
    deps.issuePipelines === false || forgeKindFromEnv(env) === "github";
  const ensureLabels = deps.ensureLabels ??
    (async (opts: { projectId: string; defaultBranch: string }) => {
      const forge = forgeForProject(opts.projectId, gitlabToken(env), env);
      if (!(await isEnrolled(forge, opts.defaultBranch))) return "not-enrolled" as const;
      const { created, updated } = await ensureLabelCatalog(forge);
      console.log(
        `relay: ensure-labels project=${opts.projectId} created=${created} updated=${updated}`,
      );
      return "ensured" as const;
    });
  const ensuredLabels = new Map<string, number>();
  const ensureLabelsOnce = (
    opts: { projectId: string; defaultBranch: string },
    force = false,
  ) => {
    if (!relayEnsuresLabels) return;
    const key = opts.projectId;
    const now = Date.now();
    const until = ensuredLabels.get(key);
    if (!force && until !== undefined && now < until) return;
    ensuredLabels.set(key, now + LABEL_ENSURE_TTL_MS);
    void Promise.resolve()
      .then(() => ensureLabels(opts))
      .then((outcome) => {
        if (outcome === "not-enrolled") {
          ensuredLabels.set(key, Date.now() + LABEL_NOT_ENROLLED_TTL_MS);
        }
      })
      .catch((error) => {
        ensuredLabels.delete(key);
        console.error(
          `relay: ensure-labels failed project=${opts.projectId}: ${errorMessage(error)}`,
        );
      });
  };
  const labelWakes = createLabelWakeGate({ windowMs: LABEL_WAKE_WINDOW_MS });
  const openIssueLane = deps.openIssueLane ??
    ((opts: {
      projectId: string;
      issueNumber: number;
      role: KitRole;
      defaultBranch: string;
      actor?: string;
    }) =>
      openLaneFromIssue(forgeForProject(opts.projectId, gitlabToken(env), env), {
        issueNumber: opts.issueNumber,
        role: opts.role,
        defaultBranch: opts.defaultBranch,
        ...(opts.actor ? { actor: opts.actor } : {}),
      }));

  const closeIssueLane = deps.closeIssueLane ??
    ((opts: { projectId: string; issueNumber: number; changeNumber: number }) =>
      closeLaneIssue(forgeForProject(opts.projectId, gitlabToken(env), env), {
        issueNumber: opts.issueNumber,
        changeNumber: opts.changeNumber,
      }));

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
    actOnTask: (options) => consoleTaskDeps.act(options),
    taskDiff: (options) => consoleTaskDeps.diff(options),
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
  const transcripts = deps.transcripts === null
    ? undefined
    : deps.transcripts ?? transcriptReaderFromEnv(env);
  const cloneUrls = createTtlCache<string>(CLONE_URL_TTL_MS, deps.now);
  const buildDispatchDeps = (client: RuntimeApi): DispatchDeps => ({
    client,
    env,
    preflight: deps.preflight ??
      ((work) => defaultPreflight(work, env, connection)),
    resolveClone: deps.resolveClone ??
      ((work) => resolveCloneFromEnv(work, env, cloneUrls)),
    readMr: ({ projectId, mrIid }) => {
      const args = { projectId, mrIid, token: gitlabToken(env) };
      return deps.readMr ? deps.readMr(args) : defaultReadMr({ ...args, env });
    },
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

  const webhookHandler = createWebhookHandler({
    env,
    connection,
    intents: deps.dispatchIntents !== undefined
      ? deps.dispatchIntents
      : dispatchIntentsFromEnv(env),
    intentHandler: deps.intentHandler ?? "",
    issuePipelines: deps.issuePipelines !== false,
    ensureWebhookOnce,
    ensureLabelsOnce,
    syncPushFromRef,
    runProjectPipeline,
    readSubscriptions: deps.readSubscriptions ??
      ((args: { projectId: string }) => defaultReadSubscriptions(args)),
    promptOperator: deps.promptOperator ??
      ((args: { session: string; prompt: string }) =>
        defaultPromptOperator(args, env, deps)),
    dispatchAgent: async ({
      event,
      projectId,
      projectPath,
      gitlabUrl,
      apiToken,
      subscriptionLine,
      defaultBranch,
    }) => {
      const client = resolveClient(env, deps);
      const dispatchDeps: DispatchDeps | null = client
        ? buildDispatchDeps(client)
        : null;
      return await dispatchAgentEvent(event, {
        connection,
        projectId,
        projectPath,
        gitlabUrl,
        apiToken,
        dispatchDeps,
        fetchPrevNote,
        isOperatorActor,
        markColdStart,
        ...(deps.readMr ? { readMr: deps.readMr } : {}),
        ...(deps.listDraftTasks
          ? { listDraftTasks: deps.listDraftTasks }
          : {}),
        ...(deps.listChangeFiles
          ? { listChangeFiles: deps.listChangeFiles }
          : {}),
        ...(deps.readFileAtRef ? { readFileAtRef: deps.readFileAtRef } : {}),
        ...(deps.writeMrLabels ? { writeMrLabels: deps.writeMrLabels } : {}),
        ...(deps.readMrPipelines
          ? { readMrPipelines: deps.readMrPipelines }
          : {}),
        ...(deps.readRunJobs ? { readRunJobs: deps.readRunJobs } : {}),
        env,
        subscriptionLine,
        defaultBranch,
        labelWakes,
        labelSettleMs: deps.labelSettleMs ?? LABEL_SETTLE_MS,
        openIssueLane,
        closeIssueLane,
        ciCapNotified,
      });
    },
  });

  const routes: RouteHandler[] = [
    createHealthHandler({ env }),
    createEventsHandler({ env, readEvents }),
    createRedriveHandler({
      env,
      resolveClient: () => resolveClient(env, deps),
      buildDispatchDeps,
      readMr: deps.readMr ?? defaultReadMr,
      readMrLabelEvents: deps.readMrLabelEvents ?? defaultReadMrLabelEvents,
      readMrPipelines: deps.readMrPipelines ?? defaultReadMrPipelines,
      readProjectPath: deps.readProjectPath ?? defaultReadProjectPath,
      ...(deps.now ? { now: deps.now } : {}),
    }),
    handleConsole,
    createOperatorHandler({
      env,
      consoleSession,
      lists: operatorLists,
      resolveClient: () => resolveClient(env, deps),
      ...(deps.gitlabRead ? { gitlabRead: deps.gitlabRead } : {}),
      ...(deps.now ? { now: deps.now } : {}),
    }),
    webhookHandler,
    (_req, res) => {
      sendBody(res, 404, "not found");
      return Promise.resolve(true);
    },
  ];

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || "/", "http://relay.local");
    for (const route of routes) {
      if (await route(req, res, url)) return;
    }
  };
  // The way a wake this handler's kind took in another process is sent again.
  return Object.assign(handle, { resume: webhookHandler.resume });
}

/**
 * The relay with its stored connections.
 *
 * `/hooks/gitlab/<connection>` goes to a handler built for that connection:
 * its env comes from `connectionEnv` (its host, its tokens from the secret
 * store, its tenant's default runtime), and its webhook token is the
 * connection's. Every other route, `/hooks/gitlab` included, is the env
 * tenant's handler, exactly as before.
 *
 * `/hooks/github/<connection>` is the same for a GitHub connection, with one
 * handler per repository: a GitHub App's tokens are minted per repository, so
 * the router reads the delivery's repository first. It checks the signature
 * before it mints anything, and hands the body on unchanged.
 *
 * A connection's handler does not read Rig transcripts: the relay's database
 * holds the streams of its own runtime only, so the silent-wake detector
 * would see every tenant wake as silent.
 *
 * A hosted relay (`KIT_HOSTED=1`, `src/tenants/hosted.ts`) has no env tenant:
 * `/hooks/gitlab`, `/hooks/github` and the routes that show every tenant's
 * events answer 404. Its one GitHub App delivers to `/hooks/github/app`;
 * installation events keep the tenants and the waitlist, and every other
 * delivery goes to the handler of the tenant whose account sent it.
 */
export function createRelayRouter(
  env: NodeJS.ProcessEnv = process.env,
  deps: RelayDeps = {},
  opts: {
    registry?: TenantRegistry;
    secrets?: SecretStore;
    /** Builds a connection's handler; tests inject a recorder. */
    handlerFor?: (env: NodeJS.ProcessEnv, deps: RelayDeps) => ConnectionRelayHandler;
    now?: () => number;
    /** Token providers per connection; tests inject fakes. */
    tokensFor?: (connection: ForgeConnection) => TokenProvider;
    /** The tenant store a hosted relay writes installations to. */
    store?: TenantStore | null;
    /** The console session, for the hosted account routes; tests inject one. */
    consoleSession?: (req: IncomingMessage) => Promise<ConsoleSession | null>;
  } = {},
): ConnectionRelayHandler & {
  recover: (intents?: DispatchIntents | null) => Promise<number>;
} {
  const main = createRelayHandler(env, withDependencyScanReaders(deps, env));
  const hosted = isHosted(env);
  const store = opts.store !== undefined
    ? opts.store
    : opts.registry
    ? null
    : tenantStoreFromEnv(env);
  const registry = opts.registry ?? tenantRegistryFromEnv(env, store);
  const secrets = opts.secrets ?? secretStoreFromEnv(env);
  const hostedOrigin = (env.RELAY_PUBLIC_ORIGIN || "").trim();
  // Built once, and only where the account routes are served.
  const hostedSessions = hosted && store && !opts.consoleSession
    ? sessionStoreFromEnv(env)
    : null;
  const hostedSession = (req: IncomingMessage): Promise<ConsoleSession | null> =>
    hostedSessions
      ? resolveSession(req, {
        env,
        store: hostedSessions,
        oauth: oauthConfigFromEnv(env),
        publicOrigin: hostedOrigin,
      } as ConsoleDeps)
      : Promise.resolve(null);
  const hostedAdmin = hosted && store
    ? createHostedAdmin({
      env,
      store,
      secrets,
      session: opts.consoleSession ?? hostedSession,
      invalidate: () => registry.invalidate(),
      publicOrigin: hostedOrigin,
      allowedOrigins: (env.RELAY_ALLOWED_ORIGINS || "").trim(),
    })
    : null;
  const connectionDeps = {
    env,
    registry,
    secrets,
    handlerFor: opts.handlerFor ?? createRelayHandler,
    ...(opts.now ? { now: opts.now } : {}),
    ...(opts.tokensFor ? { tokensFor: opts.tokensFor } : {}),
  };
  // One seam for the hosted App and the connection group, so a connection
  // reached by either path shares its handler cache and token provider.
  const connections = createConnectionHandlers(connectionDeps);

  const routes: RouteHandler[] = [];
  if (hosted) {
    routes.push(createHostedAppHandler({ env, store, secrets, registry, handlers: connections }));
    routes.push(createHostedClosedHandler());
    if (hostedAdmin) routes.push(createHostedAccountHandler(hostedAdmin));
  }
  routes.push(createConnectionsHandler({ ...connectionDeps, handlers: connections }));
  routes.push(async (req, res) => {
    await main(req, res);
    return true;
  });

  const handle = async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || "/", "http://relay.local");
    for (const route of routes) {
      if (await route(req, res, url)) return;
    }
  };

  /** The handler that took a wake, by its key; null when its connection is gone. */
  const handlerOf = async (key: string): Promise<ConnectionRelayHandler | null> => {
    if (key === "") return main;
    const [id, repo] = key.split("\n") as [string, string | undefined];
    const connection = await registry.connection(id);
    if (!connection) return null;
    return await connections.handlerFor(connection, repo);
  };

  /**
   * Resend every wake another relay process took and never finished
   * (`dispatch-intents.ts`). Each is claimed once; the preflight decides
   * whether it is still wanted. Resolves to how many were claimed.
   */
  const recover = async (
    intents: DispatchIntents | null = deps.dispatchIntents !== undefined
      ? deps.dispatchIntents
      : dispatchIntentsFromEnv(env),
  ): Promise<number> => {
    if (!intents) return 0;
    const claimed = await intents.claimUnfinished({
      minAgeMs: RECOVERY_MIN_AGE_MS,
      maxAgeMs: RECOVERY_MAX_AGE_MS,
    });
    if (claimed.length) {
      console.log(`relay: resending ${claimed.length} unfinished dispatch(es)`);
    }
    await Promise.all(claimed.map(async (intent: DispatchIntent) => {
      try {
        const handler = await handlerOf(intent.handler);
        if (!handler?.resume) {
          await intents.finish(intent.id, "failed: its connection is gone");
          return;
        }
        await handler.resume(intent);
      } catch (error) {
        const message = errorMessage(error);
        console.error(`relay: resume ${intent.id} failed: ${message}`);
        await intents.finish(intent.id, `failed: ${message}`).catch(() => {});
      }
    }));
    return claimed.length;
  };

  return Object.assign(handle, { recover });
}

/**
 * The daily roles' scheduler (`src/scheduler/`), when the relay has a
 * database to claim runs in. Stored connections are scheduled from the first
 * tick; the relay's own tenant only with `KIT_RELAY_SCHEDULER=on`.
 */
function startRelayScheduler(env: NodeJS.ProcessEnv): void {
  const dsn = (env.FLUE_DATABASE_URL || env.DATABASE_URL || "").trim();
  if (!dsn) {
    console.log("relay: scheduler off (no database)");
    return;
  }
  createRelayScheduler({
    env,
    registry: tenantRegistryFromEnv(env),
    secrets: secretStoreFromEnv(env),
    claims: createDailyRunClaims(
      new Pool({ connectionString: dsn, max: 1, connectionTimeoutMillis: 5_000 }),
    ),
  }).start();
}

if (import.meta.main) {
  installRelayConsoleTee();
  const port = Number(process.env.PORT || 8787);
  // Settings a deploy may hand over as `bao://` references (the console's
  // OAuth client, the hosted App's id and slug) become values before anything
  // reads them. A reference that cannot be read stops the relay here.
  const resolved = await resolveEnvRefs(process.env, secretStoreFromEnv(process.env));
  if (resolved.length) console.log(`relay: read ${resolved.join(", ")} from OpenBao`);
  if (isHosted(process.env)) {
    const app = hostedAppFromEnv(process.env);
    console.log(
      "missing" in app
        ? `relay: hosted mode, App not configured (${app.missing.join(", ")} unset)`
        : `relay: hosted mode, App ${app.appId} (${app.slug}) at /hooks/github/app`,
    );
    for (const problem of hostedAdminProblems(process.env)) console.warn(`relay: ${problem}`);
  }
  const handler = createRelayRouter();
  startRelayScheduler(process.env);
  // Late enough that a pod this one replaced has finished draining: an earlier
  // look would resend a wake that pod is still sending (`RECOVERY_DELAY_MS`).
  setTimeout(() => {
    handler.recover().catch((error: unknown) => {
      console.error(`relay: dispatch recovery failed: ${errorMessage(error)}`);
    });
  }, RECOVERY_DELAY_MS);
  createServer((req, res) => {
    handler(req, res).catch((error) => {
      console.error("relay handler failed", error);
      if (!res.headersSent) {
        sendBody(res, 500, "", { "Content-Type": "text/plain" });
        return;
      }
      res.end();
    });
  }).listen(port, () => {
    console.log(`slopkit webhook relay on :${port}`);
  });
  // Node is the container's first process, so SIGTERM does nothing unless
  // handled: the relay drains its dispatches and exits itself, inside the
  // pod's grace period (deploy.nix), before the SIGKILL.
  process.once("SIGTERM", () => {
    void shutdownRelay({ exit: (code) => process.exit(code) });
  });
}
