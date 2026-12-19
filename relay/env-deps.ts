/**
 * The relay's production side effects: the defaults `createRelayHandler` wires
 * from this module, the helpers those defaults and the handler share, and the
 * process-lifetime state they keep.
 *
 * What a default needs from outside — the environment, GitLab, the Rig runtime
 * — is read here, never through `relay/server.ts`. Not every export is a
 * `RelayDeps` field: `MISSING_RUNTIME` is the error for a runtime the
 * environment cannot address, `ciCapNotified` is process-lifetime state, and
 * `ciCapKey`, `gitlabForProject`, `resolveClient` and `makeTrigger` are helpers
 * (the last two also serve the handler, which is why they live beside the
 * defaults that call them). They live in this module rather than in
 * `relay/server.ts` so that the HTTP boundary answers routing questions and
 * this file answers "what does the relay do in production"; a GitLab endpoint
 * change and a route change no longer share one diff.
 *
 * The handler keeps the wiring (which default fills which deps field) and the
 * decisions that need it: `ensureWebhookOnce`,
 * `maybeSweepJanitorAfterRefactorMerge`, `wipeWork` and `handleAgentWebhook`
 * stay in `relay/server.ts`, as does the webhook-check TTL that wiring owns.
 * Nothing here may import that module.
 */
import { RuntimeClient, type CreateSessionInput } from "@slopkit/runtime-client";
import type { PreflightDecision } from "../src/agent-ci/preflight.ts";
import { gatherPreflightFromGitLab } from "../src/agent-ci/wake-context.ts";
import { errorMessage } from "../src/errors.ts";
import { createGitLabClient } from "../src/gitlab/client.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import type { JanitorLaneMr } from "../src/gitlab/janitor-lane.ts";
import { KIT } from "../src/gitlab/labels.ts";
import type { LaneLabelEvent } from "../src/integration/unstarted-lanes.ts";
import { recordSessionOnMr } from "../src/relay/session-index.ts";
import type { AgentWork } from "../src/relay/types.ts";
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

export async function defaultEnsureWebhook(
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
 */
export async function defaultPromptOperator(
  opts: { session: string; prompt: string },
  env: NodeJS.ProcessEnv,
  /** Whatever carries the handler's client seam; `RelayDeps` qualifies. */
  deps: { client?: RuntimeApi },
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
  const gitlab = createGitLabClient({
    apiUrl: gitlabApiUrl(env),
    projectId: opts.projectId,
    token,
  });
  const result = await runPushSync(
    opts.sha,
    {
      // Explicit bindings: spreading the client would drop its prototype methods.
      listTree: (path, ref) => gitlab.listTree(path, ref),
      getFile: (filePath, ref) => gitlab.getFile(filePath, ref),
      updateMergeRequest: (iid, body) => gitlab.updateMergeRequest(iid, body),
      updateIssue: (iid, body) => gitlab.updateIssue(iid, body),
      // Read before write: with `mr_iid` now on every plan, an unguarded push
      // rewrites every plan MR's description, including the ones nobody touched.
      // The read also carries the target's state so closed/merged targets stay
      // history rather than being projected onto again.
      getMergeRequest: (iid) => gitlab.getMergeRequest(iid),
      compareChanges: (from, to) => gitlab.compareChanges(from, to),
    },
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
export const ciCapNotified = new Set<string>();

export function ciCapKey(projectId: string, mrIid: number): string {
  return `${projectId}:${mrIid}`;
}

export function gitlabForProject(projectId: string, token: string) {
  return createGitLabClient({
    apiUrl: gitlabApiUrl(),
    projectId,
    token,
  });
}

export async function defaultReadMr(opts: {
  projectId: string;
  mrIid: number;
  token: string;
}): Promise<{
  id: number;
  labels: string[];
  state: string;
  title?: string;
  webUrl?: string;
  /**
   * What the merge endpoint would refuse on, from the same read.
   *
   * The re-drive's wake names the refusal the merge reports, and these are the
   * two signals it comes from. Everything else a caller reads this for only
   * needs labels and state, so they are optional rather than a second read.
   */
  hasConflicts?: boolean;
  detailedMergeStatus?: string | null;
} | null> {
  const mr = await gitlabForProject(opts.projectId, opts.token)
    .getMergeRequest(opts.mrIid);
  return {
    id: mr.id,
    labels: mr.labels,
    state: mr.state,
    hasConflicts: mr.has_conflicts === true,
    detailedMergeStatus: mr.detailed_merge_status ?? null,
    ...(mr.title ? { title: mr.title } : {}),
    ...(mr.web_url ? { webUrl: mr.web_url } : {}),
  };
}

export async function defaultReadProjectPath(opts: {
  projectId: string;
  token: string;
}): Promise<string | null> {
  const project = await gitlabForProject(opts.projectId, opts.token)
    .getProject();
  return project.path_with_namespace ?? null;
}

export async function defaultReadMrLabelEvents(opts: {
  projectId: string;
  mrIid: number;
  token: string;
}): Promise<LaneLabelEvent[]> {
  return await gitlabForProject(opts.projectId, opts.token)
    .fetchMrLabelEvents(opts.mrIid);
}

export async function defaultWriteMrLabels(opts: {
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

export async function defaultReadMrPipelines(opts: {
  projectId: string;
  mrIid: number;
  token: string;
}): Promise<Array<{ status: string }>> {
  return await gitlabForProject(opts.projectId, opts.token)
    .listMergeRequestPipelines(opts.mrIid);
}

export async function defaultReadOpenJanitorMrs(opts: {
  projectId: string;
  token: string;
}): Promise<JanitorLaneMr[]> {
  const { mrs } = await gitlabForProject(opts.projectId, opts.token)
    .listMergeRequestsByLabels([KIT.refactor, KIT.spec]);
  return mrs;
}

export async function defaultPreflight(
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
