import { errorMessage } from "../src/errors.ts";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { Readable } from "node:stream";
import { Pool } from "pg";
import { resolveDispatchRoles } from "../src/dispatch/resolve-roles.ts";
import {
  createOperatorIdentity,
  type OperatorActor,
} from "../src/relay/operator-identity.ts";
import {
  roleFromLabels,
} from "../src/agents/identities.ts";
import { markColdStartHint as defaultMarkColdStartHint } from "../src/relay/cold-start.ts";
import { buildSplitModeMessage } from "../src/relay/split-message.ts";
import { stateWakeMessage } from "../src/relay/docs-step-message.ts";
import {
  mapWebhookToTriggerVars,
  touchesKitOrStatus,
  type TriggerVars,
} from "../src/relay/gitlab-payload.ts";
import type { ForgeEvent } from "../src/forge/events.ts";
import type { KitRole } from "../src/roles.ts";
import { forgeKindFromEnv } from "../src/forge/from-env.ts";
import { gitHubEvent, verifyGitHubSignature } from "../src/forge/github-events.ts";
import { gitLabEvent } from "../src/forge/gitlab-events.ts";
import { envForgeConnection } from "../src/tenants/env-tenant.ts";
import {
  isMachineActor,
  noteRoleOf,
  roleOfAccount,
  serviceIdentity,
  summonedRoles,
} from "../src/tenants/identities.ts";
import { tokenProvider, type TokenProvider } from "../src/tenants/tokens.ts";
import type { ForgeConnection } from "../src/tenants/types.ts";
import { connectionEnv } from "../src/tenants/connection-env.ts";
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
  admitAccount,
  hostedAdminProblems,
  hostedAppFromEnv,
  hostedRuntimesFromEnv,
  hostedTenantId,
  deliveryAccount,
  refreshTenantName,
  isHosted,
  slopkitRegistration,
  SLOPKIT_PREFIX,
  type HostedApp,
} from "../src/tenants/hosted.ts";
import type { TenantStore } from "../src/tenants/store.ts";
import { dispatchJanitorSweep } from "../src/relay/janitor-sweep.ts";
import { REDRIVE_PATH } from "../src/integration/stall-redrive.ts";
import type { LaneLabelEvent } from "../src/integration/unstarted-lanes.ts";
import type { DailySessionClient } from "../src/runtime/daily-session.ts";
import type { JanitorLaneMr } from "../src/gitlab/janitor-lane.ts";
import { HUMAN, KIT, type MrStatus, STATUS, parseMrStatus } from "../src/gitlab/labels.ts";
import { clearLiveWorkLabelsAfterMerge } from "../src/gitlab/merged-labels.ts";
import {
  gitlabApiUrlForBase,
  gitlabBaseUrl,
  gitlabToken,
} from "../src/gitlab/env.ts";
import { gitlabFetch } from "../src/gitlab/http.ts";
import { GITHUB_WEB_URL } from "../src/github/http.ts";
import type { AgentWork } from "../src/relay/types.ts";
import {
  buildSubscriptionPrompt,
  matchingSubscriptions,
  subscriptionFacts,
} from "../src/relay/subscription.ts";
import type { Subscription } from "../src/subscriptions/types.ts";
import {
  ciWakeMessage,
  decidePipelineWake,
  leadingFailures,
} from "../src/relay/pipeline-wake.ts";
import {
  dispatchAgentWork,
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
  MISSING_RUNTIME,
  ciCapKey,
  ciCapNotified,
  defaultEnsureWebhook,
  defaultPostRelayNote,
  defaultPreflight,
  defaultPromptOperator,
  defaultReadMr,
  defaultReadMrLabelEvents,
  defaultReadMrPipelines,
  defaultReadOpenJanitorMrs,
  defaultReadProjectPath,
  defaultReadSubscriptions,
  defaultRecordSession,
  defaultSyncPushFromRef,
  defaultWriteMrLabels,
  forgeForProject,
  resolveClient,
} from "./env-deps.ts";
import { eventLogFromEnv, type RelayEventLog } from "./event-log.ts";
import { bodyOr413, readBody, WEBHOOK_MAX_BODY_BYTES } from "./http-body.ts";
import { recordWebhookRefusal, webhookTarget } from "./webhook-refusal.ts";
import { serveRedriveRequest } from "./redrive.ts";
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
} from "./console/live.ts";
import { createTtlCache } from "./ttl-cache.ts";
import { oauthConfigFromEnv } from "./console/oauth.ts";
import { sessionStoreFromEnv } from "./console/store-from-env.ts";
import { createHostedAdmin } from "./console/hosted-admin.ts";
import type { ConsoleSession } from "./console/sessions.ts";
import {
  createOperatorListRoutes,
  handleOperatorStart,
  requireStartAuth,
} from "./operator-api.ts";
import { operatorEnvAudit } from "../src/runtime/operator-env.ts";
import {
  createLabelWakeGate,
  closeLaneIssue,
  ensureLabelCatalog,
  ISSUE_LANE_ROLES,
  issueOfLaneBranch,
  isEnrolled,
  summonLaneLabels,
  type IssueLaneOutcome,
  openLaneFromIssue,
} from "../src/relay/forge-lane.ts";
/** Shape the dashboard needs from the project list. */
type DashboardProjects = Array<{ id: string; path: string; name: string }>;

/**
 * The previous non-system note: its author, and its body when the reader has
 * it, so a role marker can say which role wrote it. A bare string is an author
 * alone.
 */
export type PreviousNote = { author: string; body?: string };

export type FetchPreviousNoteAuthorFn = (opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  mrIid: number;
  currentNoteId?: number;
}) => Promise<string | PreviousNote | null>;

export type MarkColdStartHintFn = (
  projectId: string,
  mrIid: number,
) => void | Promise<void>;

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
  openIssueLane?: (opts: {
    projectId: string;
    issueNumber: number;
    role: KitRole;
    defaultBranch: string;
    actor?: string;
  }) => Promise<IssueLaneOutcome>;
  /**
   * Close the issue a merged task's lane was opened for (`closeLaneIssue`).
   * Tests inject it.
   */
  closeIssueLane?: (opts: {
    projectId: string;
    issueNumber: number;
    changeNumber: number;
  }) => Promise<"closed" | "already-closed">;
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
    hasConflicts?: boolean;
    detailedMergeStatus?: string | null;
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
  /**
   * The MR's pipelines; tests replace it.
   *
   * The order is the host's business, so the id rides along and the newest is
   * picked by id. A list with no ids cannot be ordered, which is answered with
   * no pipeline fact rather than with a guess.
   */
  readMrPipelines?: (opts: {
    projectId: string;
    mrIid: number;
    token: string;
  }) => Promise<Array<{ id?: number; status: string }>>;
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

/**
 * Why a request's `x-gitlab-token` is refused, or `null` when it matches.
 *
 * Three routes are gated by the webhook token: the `/api/events` read, the
 * re-drive write, and the GitLab webhook itself. They answer 401 in their own
 * shapes, but what counts as a match, and that an unconfigured relay fails
 * closed rather than open, is one rule. The answer is the message the route
 * reports, so the wording cannot drift between them either.
 */
function webhookTokenRefusal(
  req: IncomingMessage,
  env: NodeJS.ProcessEnv,
): "bad or missing x-gitlab-token" | "KIT_WEBHOOK_TOKEN unset" | null {
  const expected = (env.KIT_WEBHOOK_TOKEN || "").trim();
  // Fail closed: no token configured means no anonymous request is accepted.
  if (!expected) return "KIT_WEBHOOK_TOKEN unset";
  const got = String(req.headers["x-gitlab-token"] || "");
  return got === expected ? null : "bad or missing x-gitlab-token";
}

/** How long a successful webhook check holds before the next event re-checks. */
const WEBHOOK_ENSURE_TTL_MS = 60 * 60 * 1000;

/** How long an enrolled project's labels hold before an event checks them again. */
const LABEL_ENSURE_TTL_MS = 6 * 60 * 60 * 1000;
/** How long a project without `.slopkit/config.*` waits before it is read again. */
const LABEL_NOT_ENROLLED_TTL_MS = 10 * 60 * 1000;
/** See `RelayDeps.labelSettleMs`. */
const LABEL_SETTLE_MS = 2500;
/** Two deliveries of one label state closer than this wake once. */
const LABEL_WAKE_WINDOW_MS = 60 * 1000;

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

/**
 * A stored connection's handler reads and writes through its own env (its
 * forge, its host), not the process env the default readers fall back to.
 */
function withConnectionReaders(deps: RelayDeps, env: NodeJS.ProcessEnv): RelayDeps {
  return {
    readMr: (opts) => defaultReadMr({ ...opts, env }),
    readProjectPath: (opts) => defaultReadProjectPath({ ...opts, env }),
    writeMrLabels: (opts) => defaultWriteMrLabels({ ...opts, env }),
    readMrLabelEvents: (opts) => defaultReadMrLabelEvents({ ...opts, env }),
    readMrPipelines: (opts) => defaultReadMrPipelines({ ...opts, env }),
    readOpenJanitorMrs: (opts) => defaultReadOpenJanitorMrs({ ...opts, env }),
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
  const buildDispatchDeps = (client: RuntimeApi): DispatchDeps => ({
    client,
    env,
    preflight: deps.preflight ??
      ((work) => defaultPreflight(work, env, connection)),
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
      const refusal = webhookTokenRefusal(req, env);
      if (refusal) {
        res.writeHead(401, { "Content-Type": "application/json" }).end(
          JSON.stringify({ error: refusal }),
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
      const refusal = webhookTokenRefusal(req, env);
      if (refusal) {
        res.writeHead(401, { "Content-Type": "application/json" }).end(
          JSON.stringify({ outcome: "refused", reason: refusal }),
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
        readMrPipelines: deps.readMrPipelines ?? defaultReadMrPipelines,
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

    const onGitHub = forgeKindFromEnv(env) === "github";
    if (req.method !== "POST" || path !== (onGitHub ? "/hooks/github" : "/hooks/gitlab")) {
      res.writeHead(404).end("not found");
      return;
    }
    const gitlabEvent = String(
      req.headers[onGitHub ? "x-github-event" : "x-gitlab-event"] ?? "",
    );
    const declaredBytes = Number(req.headers["content-length"] ?? "");
    let bodyBytes: number | null = Number.isFinite(declaredBytes) && declaredBytes > 0
      ? declaredBytes
      : null;
    let parsed: Record<string, unknown> | null = null;
    const refuse = (status: number, reason: string) =>
      recordWebhookRefusal({
        status,
        reason,
        gitlabEvent,
        bytes: bodyBytes,
        ...webhookTarget(parsed),
      });
    // GitHub signs the body, so its check waits for the body below.
    const refusal = onGitHub ? null : webhookTokenRefusal(req, env);
    // Fail closed: no token configured means no anonymous webhook is accepted.
    if (refusal) {
      refuse(401, refusal);
      res.writeHead(401, { "Content-Type": "text/plain" }).end("unauthorized");
      return;
    }
    try {
      const raw = await readBody(req, WEBHOOK_MAX_BODY_BYTES);
      bodyBytes = Buffer.byteLength(raw);
      if (onGitHub) {
        const secret = (env.KIT_WEBHOOK_TOKEN || "").trim();
        const signature = String(req.headers["x-hub-signature-256"] ?? "");
        if (!verifyGitHubSignature(secret, raw, signature)) {
          refuse(401, secret ? "bad or missing x-hub-signature-256" : "KIT_WEBHOOK_TOKEN unset");
          res.writeHead(401, { "Content-Type": "text/plain" }).end("unauthorized");
          return;
        }
      }
      const payload = JSON.parse(raw) as Record<string, unknown>;
      parsed = payload;
      const event = onGitHub ? gitHubEvent(gitlabEvent, payload) : gitLabEvent(payload);
      const kind = event.hostKind;
      const gitlabUrl = onGitHub
        ? (env.KIT_FORGE_WEB_URL || GITHUB_WEB_URL).replace(/\/+$/, "")
        : gitlabBaseUrl(env);
      const fromHook = event.repo;
      const projectId = fromHook?.id || env.GITLAB_PROJECT_ID || "";
      // A payload with a project block defaults its branch to main; only one
      // with none falls back to the configured trigger ref.
      const ref = fromHook
        ? fromHook.defaultBranch || "main"
        : env.KIT_TRIGGER_REF || "main";
      const apiToken = gitlabToken(env);

      if (!projectId) {
        refuse(500, `project id missing object_kind=${kind}`);
        res.writeHead(500).end("project id missing from webhook");
        return;
      }

      // Off the hot path: the hook that delivered this event exists, so the
      // check only repairs drift (URL, token, triggers). It is a GitLab list
      // call (~0.5-1s) that used to run before every ack and every dispatch;
      // it now runs in the background, at most once per project and URL per
      // `WEBHOOK_ENSURE_TTL_MS`, and a failure clears the slot for a retry.
      // A GitHub App delivers through the App's own webhook; a repository
      // hook as well would deliver every event twice.
      if (!(onGitHub && serviceIdentity(connection)?.appId)) {
        ensureWebhookOnce({ projectId, hookUrl: webhookHookUrl(env, req.headers) });
      }
      // A push to the default branch may be the one that enrols the project,
      // so it checks again even inside the TTL.
      ensureLabelsOnce(
        { projectId, defaultBranch: ref },
        event.kind === "push" && event.ref === `refs/heads/${ref}`,
      );

      if (event.kind === "push") {
        const pushSha = event.sha;
        if (!pushSha && !event.deleted) {
          console.log(
            `relay: ignore push project=${projectId} ref=${event.ref}`,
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
            previousSha: event.previousSha,
            recordEvent: (event) => getRelayObservability().recordEvent(event),
          });
        } catch (error) {
          const message = errorMessage(error);
          console.error(
            `relay: push sync failed project=${projectId}: ${message}`,
          );
          return;
        }
        const defaultBranch = ref;
        const pushedBranch = event.ref.replace(
          /^refs\/heads\//,
          "",
        );
        // A direct push to the default branch starts nothing. Documentation
        // happens on a merge request before its merge; a commit that skipped
        // one is found by the daily sweep, which opens a docs MR with the
        // evidence in front of a reviewer.
        if (pushedBranch === defaultBranch) {
          console.log(
            `relay: push to ${defaultBranch} project=${projectId} sha=${
              pushSha?.slice(0, 8) ?? "deleted"
            } (no dispatch)`,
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
          if (isMachineActor(connection, { username: facts.actor })) {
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
                projectPath: fromHook?.path,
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
      const syncVars = deps.issuePipelines === false
        ? null
        : mapWebhookToTriggerVars(event);
      if (deps.issuePipelines === false && event.kind === "issue") {
        console.log(
          `relay: issue event project=${projectId} (no sync pipeline on this connection)`,
        );
        res.writeHead(204).end();
        return;
      }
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
          connection,
          projectId,
          projectPath: fromHook?.path,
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
          defaultBranch: ref,
          labelWakes,
          labelSettleMs: deps.labelSettleMs ?? LABEL_SETTLE_MS,
          openIssueLane,
          closeIssueLane,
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
        refuse(400, errorMessage(error));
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
    env: NodeJS.ProcessEnv;
    labelSettleMs?: number;
    readMr?: RelayDeps["readMr"];
  },
  mrIid: number,
  fallback: string[],
): Promise<string[]> {
  const wait = ctx.labelSettleMs ?? 0;
  if (wait > 0) await new Promise((resolve) => setTimeout(resolve, wait));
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

/**
 * A summon on an issue: open the lane change it asks for (see
 * `openLaneFromIssue`). The change's own open or label deliveries wake the
 * role, so this dispatches nothing itself.
 */
async function summonOnIssue(
  event: Extract<ForgeEvent, { kind: "note" }>,
  ctx: {
    connection: ForgeConnection;
    projectId: string;
    dispatchDeps: DispatchDeps | null;
    defaultBranch?: string;
    openIssueLane?: NonNullable<RelayDeps["openIssueLane"]>;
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
  ctx: { apiToken: string; dispatchDeps: DispatchDeps | null; env?: NodeJS.ProcessEnv },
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
    await forgeForProject(args.projectId, ctx.apiToken, ctx.env).updateChange(
      args.mrIid,
      { labels: next },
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
 * and no open question. The rule itself lives in
 * `clearLiveWorkLabelsAfterMerge` (`src/gitlab/merged-labels.ts`); what stays
 * here is this door's transport and its one difference from the tool — no
 * fallback list, because `attrs.labels` is a pre-merge snapshot and writing it
 * back could resurrect a label the merge path already changed.
 *
 * It strips only a merge, never a close: `attrs` says which action fired, and a
 * closed MR's status is still the state someone needs to read. When the webhook
 * omits `state`, a non-null `merged_at` is the same fact.
 *
 * Best-effort by design: a label about a merge that already happened must never
 * fail the delivery or delay the split/documenter wake. A failed read with no
 * fallback leaves the status in place, and the nightly report names the record.
 * The write produces a second `label_update` webhook on a merged MR, which
 * resolves no state role today and dispatches nobody.
 */
async function clearMergedMrLabels(
  ctx: {
    projectId: string;
    apiToken: string;
    readMr?: RelayDeps["readMr"];
    writeMrLabels?: RelayDeps["writeMrLabels"];
  },
  mrIid: number,
): Promise<void> {
  const readMr = ctx.readMr ?? defaultReadMr;
  const writeMrLabels = ctx.writeMrLabels ?? defaultWriteMrLabels;
  const clear = await clearLiveWorkLabelsAfterMerge({
    read: async () =>
      (await readMr({
        projectId: ctx.projectId,
        mrIid,
        token: ctx.apiToken,
      }))?.labels ?? null,
    write: async (labels) => {
      await writeMrLabels({
        projectId: ctx.projectId,
        mrIid,
        labels,
        token: ctx.apiToken,
      });
    },
  });
  const failed = clear.readError ?? clear.writeError;
  if (failed !== undefined) {
    console.error(
      `relay: merge live-work labels not cleared ` +
        `project=${ctx.projectId} mr=!${mrIid} (${errorMessage(failed)})`,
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
  event: ForgeEvent,
  ctx: {
    connection: ForgeConnection;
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
    /** The project's default branch, from the delivery. */
    defaultBranch?: string;
    /** One wake per label state; see `createLabelWakeGate`. */
    labelWakes?: { admit(change: string, labels: readonly string[]): boolean };
    /** See `RelayDeps.labelSettleMs`. */
    labelSettleMs?: number;
    openIssueLane?: NonNullable<RelayDeps["openIssueLane"]>;
    closeIssueLane?: NonNullable<RelayDeps["closeIssueLane"]>;
  },
): Promise<AgentHandleResult> {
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

  if (event.kind === "note") {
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

  if (event.kind === "ci") {
    const mrIid = event.changeNumber;
    const status = event.status;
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

  if (event.kind === "change") {
    const { action, change } = event;
    const mrIid = change.number;
    const mrId = change.id;
    let labels = change.labels;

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
        const terminalMerge = change.state === "merged" ||
          change.mergedAt != null;
        if (terminalMerge) {
          await clearMergedMrLabels(ctx, mrIid);
        }
      }
      // A task's lane issue is done when the task merges. Its description is
      // the plan by then, so no closing keyword is left for the forge to see.
      // A spec stays open for the tasks its split creates.
      const laneIssue = issueOfLaneBranch(change.sourceBranch);
      if (laneIssue && labels.includes(KIT.task) && ctx.closeIssueLane) {
        try {
          const closed = await ctx.closeIssueLane({
            projectId: ctx.projectId,
            issueNumber: laneIssue,
            changeNumber: mrIid,
          });
          console.log(
            `relay: mr merge → lane issue #${laneIssue} ${closed} project=${ctx.projectId} mr=!${mrIid}`,
          );
        } catch (error) {
          console.error(
            `relay: lane issue #${laneIssue} not closed project=${ctx.projectId} ` +
              `mr=!${mrIid} (${errorMessage(error)})`,
          );
        }
      }
      if (!ctx.dispatchDeps) return missingRuntime();
      let n = 0;
      const title = change.title;
      const defaultBranch = event.repo?.defaultBranch ||
        process.env.KIT_TRIGGER_REF ||
        "main";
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
          run,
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

/**
 * States a role sets on its own MR as its turn starts. A machine account
 * writing one is that role at work, never a reason to wake anyone.
 */
const OWN_WORKING_STATES: ReadonlySet<MrStatus> = new Set([
  STATUS.inProgress,
  STATUS.testing,
]);

/** How long a connection's handler, and the secrets in its env, are reused. */
const CONNECTION_HANDLER_TTL_MS = 5 * 60 * 1000;

type RelayHandler = ReturnType<typeof createRelayHandler>;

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
    handlerFor?: (env: NodeJS.ProcessEnv, deps: RelayDeps) => RelayHandler;
    now?: () => number;
    /** Token providers per connection; tests inject fakes. */
    tokensFor?: (connection: ForgeConnection) => TokenProvider;
    /** The tenant store a hosted relay writes installations to. */
    store?: TenantStore | null;
    /** The console session, for the hosted account routes; tests inject one. */
    consoleSession?: (req: IncomingMessage) => Promise<ConsoleSession | null>;
  } = {},
): RelayHandler {
  const main = createRelayHandler(env, deps);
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
  const build = opts.handlerFor ?? createRelayHandler;
  const now = opts.now ?? Date.now;
  const handlers = new Map<string, { at: number; handler: Promise<RelayHandler> }>();
  // One provider per connection, so a GitHub App's minted tokens are reused
  // across the handlers of its repositories.
  const providers = new Map<string, TokenProvider>();
  const tokensFor = (connection: ForgeConnection): TokenProvider => {
    if (opts.tokensFor) return opts.tokensFor(connection);
    const key = JSON.stringify(connection);
    let provider = providers.get(key);
    if (!provider) {
      provider = tokenProvider(connection, secrets);
      providers.set(key, provider);
    }
    return provider;
  };

  const storedConnection = async (
    forge: "gitlab" | "github",
    id: string,
  ): Promise<ForgeConnection | null> => {
    const connection = await registry.connection(id);
    if (!connection || connection.forge !== forge) return null;
    // The default connection is served at `/hooks/gitlab` by the main
    // handler, with the process env; it has no second address.
    if (connection.id === (await registry.connection())?.id) return null;
    return connection;
  };

  const handlerFor = (
    connection: ForgeConnection,
    repo?: string,
  ): Promise<RelayHandler> => {
    const key = repo ? `${connection.id}\n${repo}` : connection.id;
    const cached = handlers.get(key);
    if (cached && now() - cached.at < CONNECTION_HANDLER_TTL_MS) {
      return cached.handler;
    }
    const pending = (async () => {
      const tenant = await registry.tenantOf(connection);
      const runtime = tenant
        ? await registry.runtime(tenant.id).catch(() => null)
        : null;
      const connectionHandlerEnv = await connectionEnv({
        base: env,
        connection,
        runtime,
        secrets,
        tokens: tokensFor(connection),
        ...(repo ? { repo } : {}),
      });
      return build(connectionHandlerEnv, {
        connection,
        transcripts: null,
        issuePipelines: false,
      });
    })();
    handlers.set(key, { at: now(), handler: pending });
    pending.catch(() => handlers.delete(key));
    return pending;
  };

  const unavailable = (res: ServerResponse, id: string, error: unknown) => {
    console.error(`relay: connection ${id} unavailable: ${errorMessage(error)}`);
    res.writeHead(503, { "Content-Type": "text/plain" }).end("connection unavailable");
  };

  const serveGitHub = async (
    req: IncomingMessage,
    res: ServerResponse,
    id: string,
    search: string,
  ) => {
    let connection: ForgeConnection | null;
    try {
      connection = await storedConnection("github", id);
    } catch (error) {
      unavailable(res, id, error);
      return;
    }
    if (!connection || req.method !== "POST") {
      res.writeHead(404).end("not found");
      return;
    }
    let raw: string;
    try {
      raw = await readBody(req, WEBHOOK_MAX_BODY_BYTES);
    } catch (error) {
      res.writeHead(413).end(errorMessage(error));
      return;
    }
    let secret: string | null;
    try {
      secret = await tokensFor(connection).webhookSecret();
    } catch (error) {
      unavailable(res, id, error);
      return;
    }
    if (
      !verifyGitHubSignature(
        secret ?? "",
        raw,
        String(req.headers["x-hub-signature-256"] ?? ""),
      )
    ) {
      res.writeHead(401, { "Content-Type": "text/plain" }).end("unauthorized");
      return;
    }
    let payload: GitHubDelivery;
    try {
      payload = JSON.parse(raw) as GitHubDelivery;
    } catch {
      res.writeHead(400).end("body is not JSON");
      return;
    }
    return deliver(req, res, connection, payload, raw, search);
  };

  /** A verified GitHub delivery, to its repository's handler. */
  const deliver = async (
    req: IncomingMessage,
    res: ServerResponse,
    connection: ForgeConnection,
    payload: GitHubDelivery,
    raw: string,
    search: string,
  ) => {
    const name = payload.repository?.full_name;
    const repo = typeof name === "string" && /^[^/\s]+\/[^/\s]+$/.test(name)
      ? name
      : undefined;
    if (!repo) {
      // Installation and App events name no repository; nothing to wake.
      res.writeHead(204).end();
      return;
    }
    let handler: RelayHandler;
    try {
      handler = await handlerFor(connection, repo);
    } catch (error) {
      unavailable(res, connection.id, error);
      return;
    }
    return handler(replayedRequest(req, raw, `/hooks/github${search}`), res);
  };

  const accepted = (res: ServerResponse, why: string) => {
    res.writeHead(202, { "Content-Type": "text/plain" }).end(why);
  };

  /**
   * An installation event: keep the account's tenant when it is invited, or
   * its waitlist row when it is not.
   */
  const serveInstallation = async (
    res: ServerResponse,
    store: TenantStore,
    app: HostedApp,
    event: string,
    payload: GitHubDelivery,
  ) => {
    const account = deliveryAccount({ installation: payload.installation });
    if (!account) {
      res.writeHead(400).end("installation names no account");
      return;
    }
    const login = account.login;
    let tenantId: string;
    try {
      tenantId = hostedTenantId(account);
    } catch {
      console.log(`relay: hosted installation by ${JSON.stringify(login)} ignored (login fits no tenant id)`);
      accepted(res, "account cannot be a tenant");
      return;
    }
    const action = String(payload.action ?? "");
    if (event === "installation" && action === "deleted") {
      const removed = await store.removeTenant(tenantId);
      await store.removeWaitlist(account.id);
      // A reinstall is admitted again, but never back onto a SlopKit runtime.
      const invite = await store.invitedAccount(account.id);
      if (invite) await store.invite({ accountId: account.id, login: invite.login, runtime: null });
      registry.invalidate();
      console.log(`relay: hosted ${login} uninstalled${removed ? `, tenant ${tenantId} removed` : ""}`);
      res.writeHead(204).end();
      return;
    }
    // Invites are kept by account id: a login renamed and registered again by
    // another account is not the invited account.
    // An account approved from the waitlist has a tenant and no invite: it
    // stays admitted.
    const invite = await store.invitedAccount(account.id);
    const admitted = !!invite || (await store.list()).some((t) => t.id === tenantId);
    if (!admitted) {
      const installationId = Number(payload.installation?.id);
      if (Number.isSafeInteger(installationId) && installationId > 0) {
        await store.putWaitlist({ login, installationId, accountId: account.id });
      }
      console.log(`relay: hosted ${login} is not invited; waitlisted`);
      accepted(res, "waitlisted");
      return;
    }
    if (event === "installation" && action === "suspend") {
      await store.setSuspended(tenantId, true);
    } else {
      const choice = invite?.runtime ?? null;
      const offered = hostedRuntimesFromEnv(env);
      const entry = choice ? offered.find((r) => `${SLOPKIT_PREFIX}${r.name}` === choice) : undefined;
      if (choice && !entry) console.log(`relay: hosted ${login} invite names runtime ${choice}, which is not offered; admitted without one`);
      await admitAccount(store, app, account, entry ? slopkitRegistration(entry) : null);
      // An invite's runtime is used once, by the admission that creates the tenant.
      if (choice && invite) await store.invite({ accountId: account.id, login: invite.login, runtime: null });
    }
    registry.invalidate();
    console.log(`relay: hosted ${login} ${event}.${action} -> tenant ${tenantId}`);
    res.writeHead(204).end();
  };

  /** `POST /hooks/github/app`: every delivery of the hosted App. */
  const serveApp = async (req: IncomingMessage, res: ServerResponse, search: string) => {
    if (req.method !== "POST") {
      res.writeHead(404).end("not found");
      return;
    }
    const app = hostedAppFromEnv(env);
    if ("missing" in app) {
      unavailable(res, "app", new Error(`hosted App not configured: ${app.missing.join(", ")} unset`));
      return;
    }
    if (!store) {
      unavailable(res, "app", new Error("hosted relay has no database"));
      return;
    }
    let raw: string;
    try {
      raw = await readBody(req, WEBHOOK_MAX_BODY_BYTES);
    } catch (error) {
      res.writeHead(413).end(errorMessage(error));
      return;
    }
    let secret: string | null;
    try {
      secret = await secrets.get(app.webhookSecretRef);
    } catch (error) {
      unavailable(res, "app", error);
      return;
    }
    if (
      !secret ||
      !verifyGitHubSignature(secret, raw, String(req.headers["x-hub-signature-256"] ?? ""))
    ) {
      res.writeHead(401, { "Content-Type": "text/plain" }).end("unauthorized");
      return;
    }
    let payload: GitHubDelivery;
    try {
      payload = JSON.parse(raw) as GitHubDelivery;
    } catch {
      res.writeHead(400).end("body is not JSON");
      return;
    }
    const event = String(req.headers["x-github-event"] ?? "");
    try {
      if (event === "installation" || event === "installation_repositories") {
        return await serveInstallation(res, store, app, event, payload);
      }
      // Only installation events carry the account; any other delivery names
      // the repository (or organization) it is about, which belongs to the
      // account that installed the App.
      const account = deliveryAccount(payload);
      if (!account) {
        res.writeHead(204).end();
        return;
      }
      let tenantId: string;
      try {
        tenantId = hostedTenantId(account);
      } catch {
        accepted(res, "no tenant");
        return;
      }
      // A tenant still keyed by its login (`gh-<login>`) is found by nothing
      // here: `scripts/migrate-hosted-tenants.ts` moves it, before deploy.
      let tenant = (await registry.tenants()).find((t) => t.id === tenantId);
      if (tenant && (await refreshTenantName(store, tenant, account))) registry.invalidate();
      if (!tenant && (await store.invitedAccount(account.id))) {
        // Invited after it installed, and the invite could not admit it then.
        await admitAccount(store, app, account);
        registry.invalidate();
        tenant = (await registry.tenants()).find((t) => t.id === tenantId);
      }
      if (!tenant) {
        accepted(res, "no tenant");
        return;
      }
      if (tenant.suspended) {
        accepted(res, "tenant suspended");
        return;
      }
      const connection = tenant.connections.find((c) => c.forge === "github");
      if (!connection) {
        accepted(res, "tenant has no GitHub connection");
        return;
      }
      return await deliver(req, res, connection, payload, raw, search);
    } catch (error) {
      unavailable(res, "app", error);
    }
  };

  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || "/", "http://relay.local");
    if (hosted) {
      if (url.pathname === "/hooks/github/app") return serveApp(req, res, url.search);
      if (hostedClosed(url.pathname)) {
        res.writeHead(404).end("not found");
        return;
      }
      if (hostedAdmin && url.pathname.startsWith("/api/hosted/")) {
        if (await hostedAdmin(req, res, url)) return;
      }
    }

    const match = /^\/hooks\/(gitlab|github)\/([a-z0-9][a-z0-9-]{0,62})\/?$/.exec(url.pathname);
    if (!match) return main(req, res);
    const forge = match[1] as "gitlab" | "github";
    const id = match[2] as string;
    if (forge === "github") return serveGitHub(req, res, id, url.search);
    let handler: RelayHandler | null;
    try {
      const connection = await storedConnection("gitlab", id);
      handler = connection ? await handlerFor(connection) : null;
    } catch (error) {
      unavailable(res, id, error);
      return;
    }
    if (!handler) {
      res.writeHead(404).end("not found");
      return;
    }
    req.url = `/hooks/gitlab${url.search}`;
    return handler(req, res);
  };
}

/** The parts of a GitHub delivery the router reads. */
type GitHubDelivery = {
  action?: unknown;
  installation?: { id?: unknown; account?: { id?: unknown; login?: unknown } };
  repository?: { full_name?: unknown; owner?: { id?: unknown; login?: unknown } };
  organization?: { id?: unknown; login?: unknown };
};

/**
 * Routes a hosted relay does not serve: the env tenant's hooks (it has none),
 * and the dashboard, event log, re-drive and operator routes, which read or
 * act across every tenant. The console's own pages stay: they act with the
 * signed-in person's forge token.
 */
function hostedClosed(path: string): boolean {
  const clean = path.replace(/\/+$/, "") || "/";
  return clean === "/hooks/gitlab" || clean === "/hooks/github" ||
    clean === "/debug" || clean === "/api/state" || clean === "/api/events" ||
    clean === REDRIVE_PATH || clean.startsWith("/api/operator");
}

/**
 * A request whose body was already read, readable again: the same method and
 * headers, `url`, and `raw` as its body.
 */
function replayedRequest(
  req: IncomingMessage,
  raw: string,
  url: string,
): IncomingMessage {
  const body = Readable.from([Buffer.from(raw)]) as Readable & Partial<IncomingMessage>;
  return Object.assign(body, {
    method: req.method,
    headers: req.headers,
    url,
    socket: req.socket,
  }) as unknown as IncomingMessage;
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
