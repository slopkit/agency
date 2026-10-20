import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:http";
import { pathToFileURL } from "node:url";
import { RuntimeClient, type CreateSessionInput } from "@slopkit/runtime-client";
import {
  gatherPreflightFromGitLab,
  type PreflightDecision,
} from "../src/agent-ci/preflight.ts";
import { resolveDispatchRoles } from "../src/dispatch/resolve-roles.ts";
import { roleFromKitUsername } from "../src/dispatch/previous-agent.ts";
import { isKitAgentUsername } from "../src/agents/identities.ts";
import { markColdStartHint as defaultMarkColdStartHint } from "../src/relay/cold-start.ts";
import { buildSplitModeMessage } from "../src/relay/split-message.ts";
import { buildDocumentModeMessage } from "../src/relay/document-message.ts";
import { createGitLabClient } from "../src/gitlab/client.ts";
import type { AgentWork } from "../src/relay/types.ts";
import {
  buildSubscriptionPrompt,
  matchingSubscriptions,
  subscriptionFacts,
} from "../src/relay/subscription.ts";
import { createSubscriptionStore } from "../src/subscriptions/store.ts";
import type { Subscription } from "../src/subscriptions/types.ts";
import { runPushSync } from "../src/sync/run-push.ts";
import {
  dispatchAgentWork,
  isResumableStatus,
  resolveCloneFromEnv,
  transcriptReaderFromEnv,
  type DispatchDeps,
  type RuntimeApi,
  type TranscriptReader,
  type TriggerInput,
  type TriggerResult,
} from "./dispatch.ts";
import {
  getRelayObservability,
  installRelayConsoleTee,
} from "./observability.ts";
import { renderRelayDashboard } from "./web.ts";
export type TriggerVars = Record<string, string>;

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
  markColdStartHint?: MarkColdStartHintFn;
  createProjectPipeline?: typeof createProjectPipeline;
  ensureWebhook?: (opts: {
    projectId: string;
    hookUrl: string;
  }) => Promise<void>;
  syncPushFromRef?: (opts: {
    projectId: string;
    sha: string;
  }) => Promise<void>;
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
  findMergedMrByCommit?: (opts: {
    projectId: string;
    sha: string;
  }) => Promise<{ id: number; iid: number; title: string } | null>;
  postCommitNote?: (opts: {
    projectId: string;
    sha: string;
    body: string;
  }) => Promise<void>;
  /**
   * Subscriptions for a project, for the subscription branch. Defaults to the
   * operator's store (one indexed query per event).
   */
  readSubscriptions?: (opts: {
    projectId: string;
  }) => Promise<Subscription[]>;
  /**
   * Prompt the operator's conversation session. Resolves `false` when the
   * session does not exist, so the relay only logs the skip.
   */
  promptOperator?: (opts: {
    session: string;
    prompt: string;
  }) => Promise<boolean>;
};

const DELETED_SHA = "0000000000000000000000000000000000000000";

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

const BOT_USERNAME = /(?:^|_)bot(?:_|$)|_bot_|project_\d+_bot|group_\d+_bot/i;

function isBotUsername(username: string | undefined): boolean {
  return !!username &&
    (BOT_USERNAME.test(username) || /^kit-[a-z0-9-]+$/i.test(username));
}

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

/** Stale `next::*` labels from the old CI dispatch path — ignore if alone. */
const LEGACY_NEXT_PREFIX = "next::";

/**
 * True when an MR update's label delta is only legacy next::* add/remove.
 * Those must not enqueue agent work.
 */
export function isOnlyNextLabelChange(event: unknown): boolean {
  const { added, removed } = labelDelta(event);
  const delta = [...added, ...removed];
  if (delta.length === 0) return false;
  return delta.every((l) => l.startsWith(LEGACY_NEXT_PREFIX));
}

/** True when kit:: or status:: labels were added/removed (not next:: alone). */
export function hasKitOrStatusLabelChange(event: unknown): boolean {
  const { added, removed } = labelDelta(event);
  return [...added, ...removed].some(
    (l) => l.startsWith("kit::") || l.startsWith("status::"),
  );
}

function labelsFrom(source: unknown): string[] {
  if (!source || typeof source !== "object") return [];
  const obj = source as Record<string, unknown>;
  const fromAttr = labelTitles(obj.labels);
  if (fromAttr.length > 0) return fromAttr;
  return [];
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
    return {
      KIT_EVENT: "issue",
      KIT_ACTION: String(attrs.action ?? ""),
      KIT_IID: String(attrs.iid ?? ""),
      KIT_MESSAGE: `Sync issue #${String(attrs.iid)} (${String(attrs.action)})`,
    };
  }

  if (objectKind === "note") {
    if (isBotUsername(user?.username)) return null;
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
    headers: {
      "Content-Type": "application/json",
      "PRIVATE-TOKEN": opts.token,
    },
    body: JSON.stringify({
      ref: opts.ref,
      variables,
    }),
  });
}

/** @deprecated Prefer createProjectPipeline with a group access token. */
export async function triggerPipeline(opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  ref: string;
  variables: TriggerVars;
}): Promise<Response> {
  const url =
    `${opts.gitlabUrl}/api/v4/projects/${
      encodeURIComponent(opts.projectId)
    }/trigger/pipeline`;
  return fetch(url, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({
      token: opts.token,
      ref: opts.ref,
      variables: opts.variables,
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
    headers: { "PRIVATE-TOKEN": opts.token, Accept: "application/json" },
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

function readBody(req: IncomingMessage): Promise<string> {
  return new Promise((resolve, reject) => {
    const chunks: Buffer[] = [];
    req.on("data", (c) => chunks.push(c));
    req.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
    req.on("error", reject);
  });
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

function gitlabApiUrl(env: NodeJS.ProcessEnv): string {
  return (
    env.CI_API_V4_URL ||
    `https://${env.GITLAB_HOST || "gitlab.techtailors.net"}/api/v4`
  );
}

function gitlabToken(env: NodeJS.ProcessEnv): string {
  return env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "";
}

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
 * webhook into a 500 (same failure policy as the push/documenter paths).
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
  opts: { projectId: string; sha: string },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const token = gitlabToken(env);
  if (!token) {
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
  const result = await runPushSync(opts.sha, gitlab);
  console.log(
    `relay: push sync project=${opts.projectId} sha=${opts.sha.slice(0, 8)} ` +
      `updated=${result.updated.length} skipped=${result.skipped.length}`,
  );
}

async function defaultFindMergedMrByCommit(
  opts: { projectId: string; sha: string },
  env: NodeJS.ProcessEnv,
): Promise<{ id: number; iid: number; title: string } | null> {
  const token = gitlabToken(env);
  if (!token) return null;
  const gitlab = createGitLabClient({
    apiUrl: gitlabApiUrl(env),
    projectId: opts.projectId,
    token,
  });
  const mr = await gitlab.findMergedMrByCommit(opts.sha);
  if (!mr) return null;
  return { id: mr.id, iid: mr.iid, title: mr.title };
}

async function defaultPostCommitNote(
  opts: { projectId: string; sha: string; body: string },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const token = (env.KIT_TOKEN_DOCUMENTER || gitlabToken(env)).trim();
  if (!token) {
    console.error(
      `relay: documenter failure note skipped project=${opts.projectId} sha=${opts.sha.slice(0, 8)} (no token)`,
    );
    return;
  }
  const gitlab = createGitLabClient({
    apiUrl: gitlabApiUrl(env),
    projectId: opts.projectId,
    token,
  });
  await gitlab.createCommitComment(opts.sha, opts.body);
}

async function dispatchDocumenterForDirectPush(opts: {
  env: NodeJS.ProcessEnv;
  deps: RelayDeps;
  projectId: string;
  projectPath?: string;
  sha: string;
  defaultBranch: string;
}): Promise<void> {
  const findMerged = opts.deps.findMergedMrByCommit ??
    ((args: { projectId: string; sha: string }) =>
      defaultFindMergedMrByCommit(args, opts.env));
  let merged: { id: number; iid: number; title: string } | null;
  try {
    merged = await findMerged({ projectId: opts.projectId, sha: opts.sha });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `relay: push merge-lookup failed project=${opts.projectId} sha=${opts.sha.slice(0, 8)}: ${message}`,
    );
    return;
  }
  if (merged) {
    console.log(
      `relay: push skip documenter (merged !${merged.iid}) ` +
        `project=${opts.projectId} sha=${opts.sha.slice(0, 8)}`,
    );
    return;
  }

  const client = resolveClient(opts.env, opts.deps);
  if (!client) {
    console.error(
      `relay: push documenter skipped project=${opts.projectId} (${MISSING_RUNTIME})`,
    );
    return;
  }
  const dispatchDeps: DispatchDeps = {
    client,
    preflight: opts.deps.preflight ??
      ((work) => defaultPreflight(work, opts.env)),
    resolveClone: opts.deps.resolveClone ??
      ((work) => resolveCloneFromEnv(work, opts.env)),
    consumeColdStart: opts.deps.consumeColdStart,
    ...(opts.deps.transcripts
      ? { transcripts: opts.deps.transcripts }
      : {}),
  };
  console.log(
    `relay: push → documenter project=${opts.projectId} ` +
      `sha=${opts.sha.slice(0, 8)} branch=${opts.defaultBranch}`,
  );
  try {
    await dispatchAgentWork(
      {
        projectId: opts.projectId,
        projectPath: opts.projectPath,
        mrIid: 0,
        mrId: 0,
        role: "documenter",
        mode: "document",
        message: buildDocumentModeMessage({
          commitSha: opts.sha,
          defaultBranch: opts.defaultBranch,
        }),
        reason: "direct_push",
        commitSha: opts.sha,
        defaultBranch: opts.defaultBranch,
      },
      dispatchDeps,
    );
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(
      `relay: documenter dispatch failed project=${opts.projectId} sha=${opts.sha.slice(0, 8)}: ${message}`,
    );
    const postNote = opts.deps.postCommitNote ??
      ((args: { projectId: string; sha: string; body: string }) =>
        defaultPostCommitNote(args, opts.env));
    await postNote({
      projectId: opts.projectId,
      sha: opts.sha,
      body: `Documenter run failed: ${message}`,
    });
  }
}

/**
 * Post a relay failure note as the role that could not start, so the MR says
 * who stalled without a pod log. The documenter merge path keeps the same
 * function with its default role.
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

async function defaultPreflight(
  work: AgentWork,
  env: NodeJS.ProcessEnv,
): Promise<PreflightDecision> {
  const token = env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "";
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
  const runProjectPipeline = deps.createProjectPipeline ??
    createProjectPipeline;
  const ensureWebhook = deps.ensureWebhook ??
    ((opts) => defaultEnsureWebhook(opts, env));
  const syncPushFromRef = deps.syncPushFromRef ??
    ((opts) => defaultSyncPushFromRef(opts, env));

  return async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url || "/", "http://relay.local");
    const path = url.pathname;

    if (req.method === "GET" && path === "/health") {
      const commit = (env.RELAY_GIT_COMMIT || "").trim();
      const body = commit ? `ok ${commit}\n` : "ok\n";
      res.writeHead(200, { "Content-Type": "text/plain" }).end(body);
      return;
    }

    if (req.method === "GET" && path === "/api/state") {
      const obs = getRelayObservability();
      const runtimeUrl = (env.RIG_RUNTIME_URL || "https://rig-runtime.slopkit.dev")
        .replace(/\/$/, "");
      res.writeHead(200, { "Content-Type": "application/json" }).end(
        JSON.stringify({
          commit: (env.RELAY_GIT_COMMIT || "").trim(),
          runtimeUrl,
          sessions: obs.sessions(),
          events: obs.events(80),
          logs: obs.logs(400),
        }),
      );
      return;
    }

    if (req.method === "GET" && (path === "/" || path === "")) {
      const obs = getRelayObservability();
      const runtimeUrl = (env.RIG_RUNTIME_URL || "https://rig-runtime.slopkit.dev")
        .replace(/\/$/, "");
      const html = renderRelayDashboard({
        commit: (env.RELAY_GIT_COMMIT || "").trim(),
        runtimeUrl,
        sessions: obs.sessions(),
        events: obs.events(40),
        logs: obs.logs(200),
      });
      res.writeHead(200, { "Content-Type": "text/html; charset=utf-8" }).end(
        html,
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
      const gitlabUrl = env.GITLAB_URL ||
        `https://${env.GITLAB_HOST || "gitlab.techtailors.net"}`;
      const fromHook = projectFromWebhook(event);
      const projectId = fromHook?.id || env.GITLAB_PROJECT_ID || "";
      const ref = fromHook?.defaultBranch || env.KIT_TRIGGER_REF || "main";
      const apiToken = env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "";
      const triggerToken = env.PIPELINE_TRIGGER_TOKEN || "";

      if (!projectId) {
        console.error(`relay: project id missing object_kind=${kind}`);
        res.writeHead(500).end("project id missing from webhook");
        return;
      }

      const hookUrl = webhookHookUrl(env, req.headers);
      try {
        await ensureWebhook({ projectId, hookUrl });
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        console.error(
          `relay: ensure-webhook failed project=${projectId}: ${message}`,
        );
      }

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
        try {
          await syncPushFromRef({ projectId, sha: pushSha });
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(
            `relay: push sync failed project=${projectId}: ${message}`,
          );
          res.writeHead(500).end(message);
          return;
        }
        const defaultBranch = fromHook?.defaultBranch ||
          env.KIT_TRIGGER_REF ||
          "main";
        const pushedBranch = String(event.ref ?? "").replace(
          /^refs\/heads\//,
          "",
        );
        // Ack before the (possibly slow) documenter Rig trigger: the trigger
        // can outlive GitLab's ~10s webhook timeout, which is recorded as a
        // delivery failure and can auto-disable the hook.
        res.writeHead(204).end();
        if (pushedBranch === defaultBranch) {
          try {
            await dispatchDocumenterForDirectPush({
              env,
              deps,
              projectId,
              projectPath: fromHook?.pathWithNamespace,
              sha: pushSha,
              defaultBranch,
            });
          } catch (error) {
            const message = error instanceof Error
              ? error.message
              : String(error);
            console.error(
              `relay: documenter dispatch failed project=${projectId}: ${message}`,
            );
          }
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
          if (isBotUsername(facts.actor)) {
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
                  const message = error instanceof Error
                    ? error.message
                    : String(error);
                  console.error(
                    `relay: subscription prompt failed session=${session}: ${message}`,
                  );
                }
              }
              subscriptionLine = prompt;
            }
          }
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.error(
            `relay: subscription dispatch failed project=${projectId}: ${message}`,
          );
        }
        if (kind === "pipeline") return;
        // merge_request: fall through to the agent branch with the extra line.
      }

      // --- Issue sync: still create a project pipeline ---
      const syncVars = mapWebhookToTriggerVars(event);
      if (syncVars) {
        console.log(
          `relay: create sync pipeline project=${projectId} event=${syncVars.KIT_EVENT} action=${syncVars.KIT_ACTION || ""}`,
        );
        let upstream: Response;
        if (apiToken) {
          upstream = await runProjectPipeline({
            gitlabUrl,
            projectId,
            token: apiToken,
            ref,
            variables: syncVars,
          });
        } else if (triggerToken) {
          upstream = await triggerPipeline({
            gitlabUrl,
            projectId,
            token: triggerToken,
            ref,
            variables: syncVars,
          });
        } else {
          console.error("relay: no GITLAB_TOKEN or PIPELINE_TRIGGER_TOKEN");
          res.writeHead(500).end(
            "GITLAB_TOKEN (preferred) or PIPELINE_TRIGGER_TOKEN required",
          );
          return;
        }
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
      const postMrNote = deps.postMrNote ??
        ((opts) => defaultPostRelayNote(opts, env));
      const transcripts = deps.transcripts ?? transcriptReaderFromEnv(env);
      const dispatchDeps: DispatchDeps | null = client
        ? {
          client,
          preflight: deps.preflight ??
            ((work) => defaultPreflight(work, env)),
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
        }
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
          markColdStart,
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
        const message = error instanceof Error ? error.message : String(error);
        console.error(`relay: ${message}`);
      }
    } catch (error) {
      console.error("relay: handler error", error);
      if (!res.headersSent) {
        res.writeHead(400).end(
          error instanceof Error ? error.message : String(error),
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

async function handleAgentWebhook(
  event: Record<string, unknown>,
  ctx: {
    projectId: string;
    projectPath?: string;
    gitlabUrl: string;
    apiToken: string;
    dispatchDeps: DispatchDeps | null;
    fetchPrevNote: FetchPreviousNoteAuthorFn;
    markColdStart: MarkColdStartHintFn;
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
    const user = event.user as { username?: string } | undefined;
    if (isBotUsername(user?.username)) return null;
    const attrs = event.object_attributes as Record<string, unknown> | undefined;
    const mr = event.merge_request as Record<string, unknown> | undefined;
    if (!attrs || !mr) return null;
    if (attrs.system === true) return null;

    if (!ctx.dispatchDeps) return missingRuntime();

    const mrIid = Number(mr.iid);
    const mrId = Number(mr.id ?? 0);
    const noteBody = String(attrs.note ?? attrs.description ?? "").slice(
      0,
      4000,
    );
    const labels = labelsFrom(mr);
    const currentNoteId = typeof attrs.id === "number"
      ? attrs.id
      : Number(attrs.id) || undefined;
    let previousNoteAuthor: string | null = null;
    if (ctx.apiToken) {
      previousNoteAuthor = await ctx.fetchPrevNote({
        gitlabUrl: ctx.gitlabUrl,
        projectId: ctx.projectId,
        token: ctx.apiToken,
        mrIid,
        currentNoteId,
      });
    }
    const roles = resolveDispatchRoles({
      labels,
      noteBody,
      previousNoteAuthor,
      ignoreStateRole: String(mr.state ?? "") === "merged" ||
        String(mr.state ?? "") === "closed",
    });
    console.log(
      `relay: note project=${ctx.projectId} mr=!${mrIid} ` +
        `user=${user?.username ?? "?"} labels=${labels.join(",") || "(none)"} ` +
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
        reason: "human_note",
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

  if (kind === "merge_request") {
    const attrs = event.object_attributes as Record<string, unknown> | undefined;
    if (!attrs) return null;
    const action = String(attrs.action ?? "");
    const mrIid = Number(attrs.iid);
    const mrId = Number(attrs.id ?? 0);
    const labels = labelsFrom(attrs).length > 0
      ? labelsFrom(attrs)
      : labelTitles(event.labels);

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
      if (!ctx.dispatchDeps) return missingRuntime();
      let n = 0;
      const title = String(attrs.title ?? "");
      const defaultBranch = String(
        (event.project as { default_branch?: string } | undefined)
          ?.default_branch ||
          process.env.KIT_TRIGGER_REF ||
          "main",
      );
      if (labels.includes("kit::spec")) {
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
      } else if (labels.includes("kit::epic")) {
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
      } else if (labels.includes("kit::docs")) {
        await run(wipeWork({
          projectId: ctx.projectId,
          mrIid,
          mrId,
          reason: "mr_merged",
        }));
        n += 1;
        console.log(
          `relay: mr merge wipe-only kit::docs project=${ctx.projectId} mr=!${mrIid}`,
        );
      } else {
        await run(wipeWork({
          projectId: ctx.projectId,
          mrIid,
          mrId,
          reason: "mr_merged",
        }));
        n += 1;
        console.log(
          `relay: mr merge wipe then documenter project=${ctx.projectId} mr=!${mrIid}`,
        );
        try {
          await run({
            projectId: ctx.projectId,
            mrIid,
            mrId,
            role: "documenter",
            mode: "document",
            message: buildDocumentModeMessage({
              mrIid,
              title,
              defaultBranch,
            }),
            reason: "mr_merged",
          });
          n += 1;
        } catch (error) {
          // dispatchAgentWork already left a role-named failure note on the MR
          // (SPEC Item 4: one note per undeliverable dispatch); only log here.
          const message = error instanceof Error ? error.message : String(error);
          console.error(
            `relay: documenter dispatch failed project=${ctx.projectId} mr=!${mrIid}: ${message}`,
          );
        }
      }
      return { dispatched: n };
    }

    if (action === "open") {
      // A kit-* agent opens an MR already labelled, so no label-update event
      // follows and the lane role would never wake. Dispatch those; MRs opened
      // by a human stay human-driven (the label kick path keeps coverage).
      // The guardian is `kit-guardian`, so kit::protector self-advance flows
      // through this same path — no separate branch.
      const actor = (event.user as { username?: string } | undefined)?.username;
      if (!isKitAgentUsername(actor)) return null;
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
      if (isOnlyNextLabelChange(event)) {
        console.log(
          `relay: mr update ignored (next::-only) project=${ctx.projectId} mr=!${mrIid}`,
        );
        return null;
      }
      if (!hasKitOrStatusLabelChange(event)) {
        console.log(
          `relay: mr update ignored (no kit/status label change) ` +
            `project=${ctx.projectId} mr=!${mrIid}`,
        );
        return null;
      }
      if (!ctx.dispatchDeps) return missingRuntime();
      const roles = resolveDispatchRoles({ labels });
      console.log(
        `relay: mr label update project=${ctx.projectId} mr=!${mrIid} ` +
          `roles=${roles.join(",") || "(none)"}`,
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
          message: `MR !${mrIid} kit/status labels updated`,
          reason: "label_update",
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
