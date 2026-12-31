/**
 * The relay's production side effects: the defaults `createRelayHandler` wires
 * from this module, the helpers those defaults and the handler share, and the
 * process-lifetime state they keep.
 *
 * What a default needs from outside — the environment, GitLab, the Rig runtime
 * — is read here, never through `relay/server.ts`. Not every export is a
 * `RelayDeps` field: `MISSING_RUNTIME` is the error for a runtime the
 * environment cannot address, `ciCapNotified` is process-lifetime state, and
 * `ciCapKey`, `forgeForProject`, `resolveClient` and `makeTrigger` are helpers
 * (the last two also serve the handler, which is why they live beside the
 * defaults that call them). They live in this module rather than in
 * `relay/server.ts` so that the HTTP boundary answers routing questions and
 * this file answers "what does the relay do in production"; a GitLab endpoint
 * change and a route change no longer share one diff.
 *
 * The handler keeps the wiring (which default fills which deps field) and the
 * per-handler singletons it owns: `ensureWebhookOnce` and the webhook-check
 * TTL stay in `relay/server.ts`, which is wiring only. The event handlers and
 * their helpers live under `relay/agent-dispatch/`: `merge.ts` owns the merge
 * side effects, `wipe.ts` the wipe work close and merge
 * deliver, `reopen.ts` the cold-start mark. Nothing here may import that
 * module.
 */
import type {
  CreateSessionInput,
  RuntimeClient,
  RuntimeSession,
} from "@slopkit/runtime-client";
import { ALL_KIT_ROLES } from "../src/roles.ts";
import {
  namespacedClient,
  namespacedName,
  plainName,
  sessionNamespace,
} from "../src/runtime/session-namespace.ts";
import {
  roleOfAgent,
  roleOfSessionName,
  roleRigToken,
  triggerAuthHeaders,
} from "../src/runtime/rig-tokens.ts";
import {
  adminRuntimeClient,
  roleRuntimeClient,
  type RoleRuntimeClient,
} from "../src/runtime/role-runtime.ts";
import type { PreflightDecision } from "../src/agent-ci/preflight.ts";
import { gatherPreflight } from "../src/agent-ci/wake-context.ts";
import { errorMessage } from "../src/errors.ts";
import { createGitLabClient } from "../src/gitlab/client.ts";
import { forgeKindFromEnv, gitHubRepoOf } from "../src/forge/from-env.ts";
import { gitHubForge } from "../src/forge/github.ts";
import { gitLabForge } from "../src/forge/gitlab.ts";
import { GITHUB_API_URL } from "../src/github/http.ts";
import type { Forge } from "../src/forge/types.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import type { IdentityRole } from "../src/agents/identities.ts";
import { envTokenProvider } from "../src/tenants/env-tenant.ts";
import { preflightIdentities } from "../src/tenants/identities.ts";
import { withRoleMarker } from "../src/forge/note-role.ts";
import type { ForgeConnection } from "../src/tenants/types.ts";
import { recordSessionOnMr } from "../src/relay/session-index.ts";
import type {
  AgentWork,
  ListChangeFilesFn,
  ListDraftTasksFn,
  ReadFileAtRefFn,
  ReadMrFn,
  ReadMrLabelEventsFn,
  ReadMrPipelinesFn,
  ReadProjectPathFn,
  ReadRunJobsFn,
  WriteMrLabelsFn,
} from "../src/relay/types.ts";
import { KIT, STATUS } from "../src/gitlab/labels.ts";
import { refreshOperatorControlToken } from "../src/runtime/rig-mint.ts";
import { isResumableStatus } from "../src/runtime/session.ts";
import { createSubscriptionStore } from "../src/subscriptions/store.ts";
import type { Subscription } from "../src/subscriptions/types.ts";
import { runPushSync } from "../src/sync/run-push.ts";
import type {
  RuntimeApi,
  TriggerInput,
  TriggerResult,
} from "./dispatch.ts";
import {
  getRelayObservability,
  type RelayObservability,
} from "./observability.ts";

export const MISSING_RUNTIME =
  "RIG_RUNTIME_URL and RIG_RUNTIME_TOKEN are required";

export function resolveClient(
  env: NodeJS.ProcessEnv,
  /** Whatever carries the handler's client seam; `RelayDeps` qualifies. */
  deps: { client?: RuntimeApi },
): RuntimeApi | null {
  if (deps.client) return deps.client;
  const client = runtimeClientOf(env);
  return client ? namespacedRuntime(sessionNamespace(env), client) : null;
}

/**
 * `client` with its session names in `ns` (`src/runtime/session-namespace.ts`),
 * including the trigger's pinned name and the session it answers with.
 */
export function namespacedRuntime(ns: string | undefined, client: RuntimeApi): RuntimeApi {
  if (!ns) return client;
  const named = namespacedClient(ns, client);
  return {
    ...named,
    trigger: async (input) => {
      const result = await client.trigger({
        ...input,
        sessionName: namespacedName(ns, input.sessionName),
      });
      if (!result.session) return result;
      return { ...result, session: plainName(ns, result.session) ?? result.session };
    },
  };
}

function runtimeClientOf(env: NodeJS.ProcessEnv): RuntimeApi | null {
  const admin = adminRuntimeClient(env);
  const childRoles = ALL_KIT_ROLES.filter((role) => roleRigToken(role, env));
  const trigger = makeTrigger(env);
  if (childRoles.length === 0) {
    if (!admin) return null;
    return {
      getByName: (name) => admin.getByName(name),
      list: () => admin.list(),
      create: (input) => admin.create(input as unknown as CreateSessionInput),
      prompt: (session, prompt) => admin.prompt(session, prompt),
      resume: (id) => admin.resume(id),
      delete: (id) => admin.delete(id),
      trigger,
    };
  }
  if (!(env.RIG_RUNTIME_URL || "").trim()) return null;
  return routedRuntime(env, admin, trigger);
}

/**
 * One relay client over every role's: each call goes to the client of the role
 * its session belongs to (`roleRuntimeClient`: the role's child token when it
 * has one, else the administrative token). The role comes off the session name,
 * the agent, or — for a bare id — the record this client last returned for it.
 * Listing and deleting are administrative whatever the role (see
 * `src/runtime/role-runtime.ts`).
 */
function routedRuntime(
  env: NodeJS.ProcessEnv,
  admin: RuntimeClient | null,
  trigger: RuntimeApi["trigger"],
): RuntimeApi {
  const clients = new Map<string, RoleRuntimeClient>();
  const roleOfId = new Map<string, string>();
  const forRole = (role: string | null): RoleRuntimeClient => {
    if (role && roleRigToken(role, env)) {
      let client = clients.get(role);
      if (!client) {
        client = roleRuntimeClient(role, env);
        clients.set(role, client);
      }
      return client;
    }
    if (!admin) throw new Error(MISSING_RUNTIME);
    return admin;
  };
  const remember = <T extends RuntimeSession | null>(session: T): T => {
    if (session) {
      const role = (session.name && roleOfSessionName(session.name)) ??
        roleOfAgent(session.agent);
      if (role) roleOfId.set(session.id, role);
    }
    return session;
  };
  const roleOf = (session: { id: string; name?: string; agent?: string }) =>
    (session.name && roleOfSessionName(session.name)) ||
    (session.agent && roleOfAgent(session.agent)) ||
    roleOfId.get(session.id) || null;
  return {
    getByName: async (name) =>
      remember(await forRole(roleOfSessionName(name)).getByName(name)),
    list: async () => (await forRole(null).list()).map(remember),
    create: async (input) =>
      remember(
        await forRole(roleOfAgent(input.agent)).create(
          input as unknown as CreateSessionInput,
        ),
      ),
    prompt: (session, prompt) => forRole(roleOf(session)).prompt(session, prompt),
    resume: async (id) =>
      remember(await forRole(roleOfId.get(id) ?? roleOfSessionName(id)).resume(id)),
    delete: (id) => forRole(roleOfId.get(id) ?? null).delete(id),
    trigger,
  };
}

/**
 * The trigger POST. The webhook secret is its credential; a role with a child
 * token also sends that token as `Authorization: Bearer`, so a session the
 * trigger creates belongs to it and gets its secret bag (the role's PAT), and
 * `input.env` carries no PAT (`roleCreateEnv`).
 */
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
        ...triggerAuthHeaders(input.agent, env),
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

export async function defaultEnsureWebhook(
  opts: { projectId: string; hookUrl: string },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const token = gitlabToken(env);
  if (!token || !opts.hookUrl) return;
  const result = await forgeForProject(opts.projectId, token, env)
    .ensureWebhook({
      url: opts.hookUrl,
      ...(env.KIT_WEBHOOK_TOKEN ? { secret: env.KIT_WEBHOOK_TOKEN } : {}),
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
export async function defaultReadSubscriptions(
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
 *
 * A subscription hit is an operator turn no wake starts, so it hands the
 * session a fresh control token first (`refreshOperatorControlToken`), as a
 * wake does: an operator kept busy by its subscriptions alone keeps a live
 * `session_stop`.
 */
export async function defaultPromptOperator(
  opts: { session: string; prompt: string },
  env: NodeJS.ProcessEnv,
  /** Whatever carries the handler's client seam; `RelayDeps` qualifies. */
  deps: {
    client?: RuntimeApi;
    refreshControlToken?: (env: NodeJS.ProcessEnv, session: { id: string; name: string }) => Promise<unknown>;
  },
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
  await (deps.refreshControlToken ?? refreshOperatorControlToken)(env, { id: existing.id, name: opts.session });
  await client.prompt(existing, opts.prompt);
  return true;
}

function pushSyncSummary(result: Awaited<ReturnType<typeof runPushSync>>): string {
  const summary = `updated=${result.updated.length} unchanged=${
    result.unchanged.length
  } skipped=${result.skipped.length} duplicate=${
    result.duplicates.length
  } closed=${result.closed.length} failed=${result.failed.length}`;
  return result.unresolvedRange
    ? `${summary} range=${result.unresolvedRange}`
    : summary;
}

export async function defaultSyncPushFromRef(
  opts: {
    projectId: string;
    sha: string | null;
    previousSha?: string | null;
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
  const result = await runPushSync(
    opts.sha,
    // Read before write: with `mr_iid` on every plan, an unguarded push would
    // rewrite every plan MR's description, including the ones nobody touched.
    // The read also carries the target's state so closed/merged targets stay
    // history rather than being projected onto again.
    forgeForProject(opts.projectId, token, env),
    { previousSha: opts.previousSha ?? null },
  );
  const summary = pushSyncSummary(result);
  const shortSha = opts.sha?.slice(0, 8) || "deleted";
  console.log(
    `relay: push sync project=${opts.projectId} sha=${shortSha} ${summary}`,
  );
  const ok = result.failed.length === 0 &&
    !result.unresolvedRange?.startsWith("comparison failed");
  recordEvent({
    kind: "push-sync",
    projectId: opts.projectId,
    action: "sync",
    ok,
    detail: summary,
  });
  for (const duplicate of result.duplicates) {
    console.warn(
      `relay: push sync duplicate ${duplicate.kind} ${duplicate.iid} paths=${
        duplicate.paths.join(",")
      }`,
    );
  }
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
export async function defaultPostRelayNote(
  opts: {
    projectId: string;
    mrIid: number;
    body: string;
    role?: string;
  },
  env: NodeJS.ProcessEnv,
): Promise<void> {
  const role = (opts.role || "documenter").trim();
  const tokens = envTokenProvider(env);
  const read = (name: string) =>
    tokens.forRole(name as IdentityRole).catch(() => null);
  const token = (await read(role)) || (await read("documenter")) ||
    gitlabToken(env).trim();
  if (!token) {
    console.error(
      `relay: ${role} failure note skipped project=${opts.projectId} mr=!${opts.mrIid} (no token)`,
    );
    return;
  }
  await forgeForProject(opts.projectId, token, env)
    .addChangeNote(opts.mrIid, withRoleMarker(opts.body, role));
}

/**
 * MRs whose CI-failure cap wake was already delivered. Module-lifetime, like
 * the silent-wake keys: one process, one relay pod, reset on restart.
 */
export const ciCapNotified = new Set<string>();

export function ciCapKey(projectId: string, mrIid: number): string {
  return `${projectId}:${mrIid}`;
}

/**
 * The forge of one repository, as `token`. `KIT_FORGE=github` in the env makes
 * it GitHub (`projectId` is the repository id or `owner/repo`, see
 * `gitHubRepoOf`, and `GITHUB_API_URL` the API); otherwise GitLab, its host from `GITLAB_HOST` or `CI_API_V4_URL`.
 */
export function forgeForProject(
  projectId: string,
  token: string,
  env: NodeJS.ProcessEnv = process.env,
): Forge {
  if (forgeKindFromEnv(env) === "github") {
    return gitHubForge({
      apiUrl: env.GITHUB_API_URL?.trim() || GITHUB_API_URL,
      repo: gitHubRepoOf(projectId, env),
      token,
    });
  }
  return gitLabForge(createGitLabClient({
    apiUrl: gitlabApiUrl(env),
    projectId,
    token,
  }));
}

export async function defaultReadMr(
  opts: Parameters<ReadMrFn>[0] & {
    /** The handler's env: which forge and host; the process env when absent. */
    env?: NodeJS.ProcessEnv;
  },
): ReturnType<ReadMrFn> {
  const mr = await forgeForProject(opts.projectId, opts.token, opts.env)
    .getChange(opts.mrIid);
  return {
    id: mr.id,
    labels: mr.labels,
    state: mr.state,
    hasConflicts: mr.hasConflicts === true,
    detailedMergeStatus: mr.mergeStatus ?? null,
    ...(mr.title ? { title: mr.title } : {}),
    ...(mr.url ? { webUrl: mr.url } : {}),
  };
}

export async function defaultReadProjectPath(
  opts: Parameters<ReadProjectPathFn>[0] & {
    /** The handler's env: which forge and host; the process env when absent. */
    env?: NodeJS.ProcessEnv;
  },
): ReturnType<ReadProjectPathFn> {
  return await forgeForProject(opts.projectId, opts.token, opts.env).getRepoPath();
}

export async function defaultReadMrLabelEvents(
  opts: Parameters<ReadMrLabelEventsFn>[0] & {
    /** The handler's env: which forge and host; the process env when absent. */
    env?: NodeJS.ProcessEnv;
  },
): ReturnType<ReadMrLabelEventsFn> {
  return await forgeForProject(opts.projectId, opts.token, opts.env)
    .listLabelEvents(opts.mrIid);
}

export async function defaultWriteMrLabels(
  opts: Parameters<WriteMrLabelsFn>[0] & {
    /** The handler's env: which forge and host; the process env when absent. */
    env?: NodeJS.ProcessEnv;
  },
): ReturnType<WriteMrLabelsFn> {
  await forgeForProject(opts.projectId, opts.token, opts.env).updateChange(
    opts.mrIid,
    { labels: opts.labels },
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
  try {
    const result = await recordSessionOnMr({
      forge: forgeForProject(opts.projectId, token, env),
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

/**
 * The dependency scan's candidate list: open `kit::task` merge requests
 * carrying `status::draft` in the project. `listOpenChangesByLabels` unions
 * labels, so the status filter is applied here with the kind.
 */
export async function defaultListDraftTasks(
  opts: Parameters<ListDraftTasksFn>[0] & {
    /** The handler's env: which forge and host; the process env when absent. */
    env?: NodeJS.ProcessEnv;
  },
): ReturnType<ListDraftTasksFn> {
  const changes = await forgeForProject(opts.projectId, opts.token, opts.env)
    .listOpenChangesByLabels([KIT.task]);
  return changes
    .filter((change) =>
      change.labels.includes(KIT.task) && change.labels.includes(STATUS.draft)
    )
    .map((change) => ({
      iid: change.number,
      id: change.id,
      title: change.title,
      ...(change.url ? { url: change.url } : {}),
      labels: change.labels,
      ...(change.headSha ? { headSha: change.headSha } : {}),
      ...(change.sourceBranch ? { sourceBranch: change.sourceBranch } : {}),
    }));
}

/** The changed paths of one merge request, without files it deleted. */
export async function defaultListChangeFiles(
  opts: Parameters<ListChangeFilesFn>[0] & {
    /** The handler's env: which forge and host; the process env when absent. */
    env?: NodeJS.ProcessEnv;
  },
): ReturnType<ListChangeFilesFn> {
  const diffs = await forgeForProject(opts.projectId, opts.token, opts.env)
    .listChangeDiffs(opts.mrIid);
  return diffs
    .filter((diff) => !diff.deletedFile)
    .map((diff) => diff.newPath || diff.oldPath);
}

/** A repository file's text at one ref, or null when it is absent there. */
export async function defaultReadFileAtRef(
  opts: Parameters<ReadFileAtRefFn>[0] & {
    /** The handler's env: which forge and host; the process env when absent. */
    env?: NodeJS.ProcessEnv;
  },
): ReturnType<ReadFileAtRefFn> {
  return await forgeForProject(opts.projectId, opts.token, opts.env)
    .getFile(opts.path, opts.ref);
}

export async function defaultReadMrPipelines(
  opts: Parameters<ReadMrPipelinesFn>[0] & {
    /** The handler's env: which forge and host; the process env when absent. */
    env?: NodeJS.ProcessEnv;
  },
): ReturnType<ReadMrPipelinesFn> {
  return await forgeForProject(opts.projectId, opts.token, opts.env)
    .listCiRuns(opts.mrIid);
}

/**
 * One run's job statuses. A forge without a job listing answers null, as does
 * any failed read: the caller treats both as an unknown judgement.
 */
export async function defaultReadRunJobs(
  opts: Parameters<ReadRunJobsFn>[0] & {
    /** The handler's env: which forge and host; the process env when absent. */
    env?: NodeJS.ProcessEnv;
  },
): ReturnType<ReadRunJobsFn> {
  try {
    const jobs = await forgeForProject(opts.projectId, opts.token, opts.env)
      .listCiRunJobs?.(opts.runId);
    return jobs ? jobs.map((job) => ({ status: job.status })) : null;
  } catch {
    return null;
  }
}

export async function defaultPreflight(
  work: AgentWork,
  env: NodeJS.ProcessEnv,
  connection?: ForgeConnection,
): Promise<PreflightDecision> {
  const token = gitlabToken(env);
  if (!token || !work.projectId || !work.mrIid) {
    return { skip: false, message: work.message, priorSuccessAt: null };
  }
  return gatherPreflight({
    forge: forgeForProject(work.projectId, token, env),
    mrIid: work.mrIid,
    role: work.role,
    baseMessage: work.message,
    ...(work.requestedByOperator ? { requestedByOperator: true } : {}),
    ...(work.pipelineResult ? { pipelineResult: true } : {}),
    ...(work.redrive ? { redrive: work.redrive } : {}),
    ...(work.dependencyWake ? { dependencyWake: work.dependencyWake } : {}),
    ...(connection ? { identities: preflightIdentities(connection) } : {}),
  });
}
