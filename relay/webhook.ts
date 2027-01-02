/**
 * The relay's webhook route: one handler serving the configured forge's hook.
 *
 * The transaction is a list of named stages called in order from
 * `runWebhookTransaction`, so the five ack moments and the two fallthroughs
 * read in one place. GitLab's token is checked before a byte of the body is
 * read; GitHub's signature can only be checked after the raw body is read
 * (bounded at 4 MB) and before it is parsed or dispatched. Both fail closed
 * when the secret is unset, and every refusal goes through
 * `recordWebhookRefusal` without ever naming the presented credential.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { errorMessage } from "../src/errors.ts";
import type { ForgeEvent, EventRepo } from "../src/forge/events.ts";
import { forgeKindFromEnv } from "../src/forge/from-env.ts";
import { gitHubEvent, verifyGitHubSignature } from "../src/forge/github-events.ts";
import { gitLabEvent } from "../src/forge/gitlab-events.ts";
import { gitlabBaseUrl, gitlabToken } from "../src/gitlab/env.ts";
import { GITHUB_WEB_URL } from "../src/github/http.ts";
import { mapWebhookToTriggerVars, type TriggerVars } from "../src/relay/gitlab-payload.ts";
import {
  buildSubscriptionPrompt,
  matchingSubscriptions,
  subscriptionFacts,
} from "../src/relay/subscription.ts";
import type { Subscription } from "../src/subscriptions/types.ts";
import { isMachineActor, serviceIdentity } from "../src/tenants/identities.ts";
import type { ForgeConnection } from "../src/tenants/types.ts";
import { readBody, WEBHOOK_MAX_BODY_BYTES } from "./http-body.ts";
import {
  getRelayObservability,
  type RelayObservability,
} from "./observability.ts";
import { ackOnce, sendBody, sendText } from "./reply.ts";
import { recordWebhookRefusal, webhookTarget } from "./webhook-refusal.ts";
import type { DispatchIntent, DispatchIntents } from "./dispatch-intents.ts";
import { isDraining, trackInflight } from "./shutdown.ts";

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

/**
 * Why a request's `x-gitlab-token` is refused, or `null` when it matches.
 *
 * Three routes are gated by the webhook token: the `/api/events` read, the
 * re-drive write, and the GitLab webhook itself. They answer 401 in their own
 * shapes, but what counts as a match, and that an unconfigured relay fails
 * closed rather than open, is one rule. The answer is the message the route
 * reports, so the wording cannot drift between them either.
 */
export function webhookTokenRefusal(
  req: IncomingMessage,
  env: NodeJS.ProcessEnv,
): "bad or missing x-gitlab-token" | "KIT_WEBHOOK_TOKEN unset" | null {
  const expected = (env.KIT_WEBHOOK_TOKEN || "").trim();
  // Fail closed: no token configured means no anonymous request is accepted.
  if (!expected) return "KIT_WEBHOOK_TOKEN unset";
  const got = String(req.headers["x-gitlab-token"] || "");
  return got === expected ? null : "bad or missing x-gitlab-token";
}

export type AgentHandleResult =
  | null
  | { dispatched: number; error?: undefined }
  | { dispatched: number; error: string };

export type WebhookWiring = {
  env: NodeJS.ProcessEnv;
  connection: ForgeConnection;
  issuePipelines: boolean;
  ensureWebhookOnce: (opts: { projectId: string; hookUrl: string }) => void;
  ensureLabelsOnce: (
    opts: { projectId: string; defaultBranch: string },
    force?: boolean,
  ) => void;
  syncPushFromRef: (opts: {
    projectId: string;
    sha: string | null;
    previousSha: string | null;
    recordEvent?: RelayObservability["recordEvent"];
  }) => Promise<void>;
  runProjectPipeline: (opts: {
    gitlabUrl: string;
    projectId: string;
    token: string;
    ref: string;
    variables: TriggerVars;
  }) => Promise<Response>;
  readSubscriptions: (opts: { projectId: string }) => Promise<Subscription[]>;
  promptOperator: (opts: { session: string; prompt: string }) => Promise<unknown>;
  dispatchAgent: (input: {
    event: ForgeEvent;
    projectId: string;
    projectPath?: string;
    gitlabUrl: string;
    apiToken: string;
    subscriptionLine?: string;
    defaultBranch: string;
  }) => Promise<AgentHandleResult>;
  /**
   * Where a wake is recorded before its dispatch (`dispatch-intents.ts`);
   * null records nothing, as without a database.
   */
  intents?: DispatchIntents | null;
  /** This handler's key in that record: `""` for the env tenant. */
  intentHandler?: string;
};

type WebhookRun = {
  req: IncomingMessage;
  res: ServerResponse;
  onGitHub: boolean;
  gitlabEvent: string;
  bodyBytes: number | null;
  parsed: Record<string, unknown> | null;
  event?: ForgeEvent;
  kind?: string;
  projectId?: string;
  ref?: string;
  gitlabUrl?: string;
  apiToken?: string;
  fromHook?: EventRepo | null;
  subscriptionLine?: string;
};

function refuse(
  run: WebhookRun,
  status: number,
  reason: string,
): void {
  recordWebhookRefusal({
    status,
    reason,
    gitlabEvent: run.gitlabEvent,
    bytes: run.bodyBytes,
    ...webhookTarget(run.parsed),
  });
}

/** GitLab's token is checked before the body; GitHub's signature waits for it. */
function authenticate(
  run: WebhookRun,
  wiring: WebhookWiring,
): boolean {
  if (run.onGitHub) return true;
  const refusal = webhookTokenRefusal(run.req, wiring.env);
  // Fail closed: no token configured means no anonymous webhook is accepted.
  if (refusal) {
    refuse(run, 401, refusal);
    sendText(run.res, 401, "unauthorized");
    return false;
  }
  return true;
}

async function readEvent(
  run: WebhookRun,
  wiring: WebhookWiring,
): Promise<boolean> {
  const raw = await readBody(run.req, WEBHOOK_MAX_BODY_BYTES);
  run.bodyBytes = Buffer.byteLength(raw);
  if (run.onGitHub) {
    const secret = (wiring.env.KIT_WEBHOOK_TOKEN || "").trim();
    const signature = String(run.req.headers["x-hub-signature-256"] ?? "");
    if (!verifyGitHubSignature(secret, raw, signature)) {
      refuse(
        run,
        401,
        secret
          ? "bad or missing x-hub-signature-256"
          : "KIT_WEBHOOK_TOKEN unset",
      );
      sendText(run.res, 401, "unauthorized");
      return false;
    }
  }
  const payload = JSON.parse(raw) as Record<string, unknown>;
  if (!describeEvent(run, wiring, payload)) {
    refuse(run, 500, `project id missing object_kind=${run.kind}`);
    sendBody(run.res, 500, "project id missing from webhook");
    return false;
  }
  return true;
}

/** The event, project and forge a payload names; false when it names no project. */
function describeEvent(
  run: WebhookRun,
  wiring: WebhookWiring,
  payload: Record<string, unknown>,
): boolean {
  run.parsed = payload;
  const event = run.onGitHub
    ? gitHubEvent(run.gitlabEvent, payload)
    : gitLabEvent(payload);
  const kind = event.hostKind;
  const gitlabUrl = run.onGitHub
    ? (wiring.env.KIT_FORGE_WEB_URL || GITHUB_WEB_URL).replace(/\/+$/, "")
    : gitlabBaseUrl(wiring.env);
  const fromHook = event.repo;
  const projectId = fromHook?.id || wiring.env.GITLAB_PROJECT_ID || "";
  // A payload with a project block defaults its branch to main; only one
  // with none falls back to the configured trigger ref.
  const ref = fromHook
    ? fromHook.defaultBranch || "main"
    : wiring.env.KIT_TRIGGER_REF || "main";
  run.event = event;
  run.kind = kind;
  run.gitlabUrl = gitlabUrl;
  run.fromHook = fromHook;
  run.projectId = projectId;
  run.ref = ref;
  run.apiToken = gitlabToken(wiring.env);
  return Boolean(projectId);
}

/**
 * Off the hot path: the hook that delivered this event exists, so the check
 * only repairs drift (URL, token, triggers). A GitHub App delivers through the
 * App's own webhook, so a repository hook as well would deliver every event
 * twice.
 */
function ensureHook(
  run: WebhookRun,
  wiring: WebhookWiring,
): boolean {
  if (!(run.onGitHub && serviceIdentity(wiring.connection)?.appId)) {
    wiring.ensureWebhookOnce({
      projectId: run.projectId as string,
      hookUrl: webhookHookUrl(wiring.env, run.req.headers),
    });
  }
  return true;
}

/** A push to the default branch may be the one that enrols the project. */
function ensureLabels(
  run: WebhookRun,
  wiring: WebhookWiring,
): boolean {
  const event = run.event as ForgeEvent;
  wiring.ensureLabelsOnce(
    { projectId: run.projectId as string, defaultBranch: run.ref as string },
    event.kind === "push" && event.ref === `refs/heads/${run.ref}`,
  );
  return true;
}

async function handlePush(
  run: WebhookRun,
  wiring: WebhookWiring,
): Promise<boolean> {
  const event = run.event as ForgeEvent;
  if (event.kind !== "push") return true;
  const projectId = run.projectId as string;
  const pushSha = event.sha;
  if (!pushSha && !event.deleted) {
    console.log(`relay: ignore push project=${projectId} ref=${event.ref}`);
    ackOnce(run.res);
    return false;
  }
  // Ack before the (possibly slow) sync: it reads and writes the MR, and a
  // handler that outlives GitLab's ~10s webhook timeout is recorded as a
  // delivery failure (four in a row auto-disable the hook). A webhook worker
  // held for the whole sync also delays every hook queued behind it, mentions
  // included. GitLab does not retry a 500, so a failed sync is only logged.
  ackOnce(run.res);
  try {
    await wiring.syncPushFromRef({
      projectId,
      sha: pushSha,
      previousSha: event.previousSha,
      recordEvent: (event) => getRelayObservability().recordEvent(event),
    });
  } catch (error) {
    const message = errorMessage(error);
    console.error(`relay: push sync failed project=${projectId}: ${message}`);
    return false;
  }
  const defaultBranch = run.ref as string;
  const pushedBranch = event.ref.replace(/^refs\/heads\//, "");
  // A direct push to the default branch starts nothing. Documentation happens
  // on a merge request before its merge; a commit that skipped one is found by
  // the daily sweep, which opens a docs MR with the evidence in front of a
  // reviewer.
  if (pushedBranch === defaultBranch) {
    console.log(
      `relay: push to ${defaultBranch} project=${projectId} sha=${
        pushSha?.slice(0, 8) ?? "deleted"
      } (no dispatch)`,
    );
  }
  return false;
}

async function promptSubscriptions(
  run: WebhookRun,
  wiring: WebhookWiring,
): Promise<boolean> {
  const event = run.event as ForgeEvent;
  const projectId = run.projectId as string;
  const kind = run.kind as string;
  // A `merge_request` matched by a subscription still rides the agent branch
  // below (one dispatch table, no second dispatcher); only the `pipeline`
  // kind goes no further.
  const facts = subscriptionFacts(event, projectId);
  if (!facts) return true;
  // Ack before the store read and the prompt: both are network calls that can
  // outlive GitLab's ~10s webhook timeout, and four timeouts in a row
  // auto-disable the hook (same reason as the push branch above).
  ackOnce(run.res);
  try {
    // Not redundant with the note path: a pipeline the operator pushed
    // re-delivers with the operator as actor; prompting would loop it on its
    // own work.
    if (isMachineActor(wiring.connection, { username: facts.actor })) {
      console.log(
        `relay: subscription ignored (bot actor ${facts.actor}) project=${projectId}`,
      );
    } else {
      const subscriptions = await wiring.readSubscriptions({ projectId });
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
          projectPath: run.fromHook?.path,
          projectId,
          object: facts.object,
          status: facts.status,
          url: facts.url,
          ref: facts.ref,
        });
        // One prompt per matched subscription's own session. The line is also
        // reused to enrich the MR dispatch below, so a subscribed MR is
        // reported once, not twice.
        const sessions = new Set(matched.map((sub) => sub.ownerSession));
        for (const session of sessions) {
          try {
            await wiring.promptOperator({ session, prompt });
          } catch (error) {
            // One unreachable session must not swallow the others.
            const message = errorMessage(error);
            console.error(
              `relay: subscription prompt failed session=${session}: ${message}`,
            );
          }
        }
        run.subscriptionLine = prompt;
      }
    }
  } catch (error) {
    const message = errorMessage(error);
    console.error(
      `relay: subscription dispatch failed project=${projectId}: ${message}`,
    );
  }
  // A pipeline falls through too: the operator prompt above is one consumer of
  // the event, and the CI wake below is the other.
  return true;
}

async function handleIssueSync(
  run: WebhookRun,
  wiring: WebhookWiring,
): Promise<boolean> {
  const event = run.event as ForgeEvent;
  const projectId = run.projectId as string;
  // --- Issue sync: still create a project pipeline ---
  const syncVars = wiring.issuePipelines
    ? mapWebhookToTriggerVars(event)
    : null;
  if (!wiring.issuePipelines && event.kind === "issue") {
    console.log(
      `relay: issue event project=${projectId} (no sync pipeline on this connection)`,
    );
    ackOnce(run.res);
    return false;
  }
  if (!syncVars) return true;
  console.log(
    `relay: create sync pipeline project=${projectId} event=${syncVars.KIT_EVENT} action=${syncVars.KIT_ACTION || ""}`,
  );
  const apiToken = run.apiToken as string;
  if (!apiToken) {
    console.error("relay: no GITLAB_TOKEN");
    sendBody(run.res, 500, "GITLAB_TOKEN required");
    return false;
  }
  const upstream = await wiring.runProjectPipeline({
    gitlabUrl: run.gitlabUrl as string,
    projectId,
    token: apiToken,
    ref: run.ref as string,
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
  sendBody(run.res, upstream.status, text, {
    "Content-Type": "application/json",
  });
  return false;
}

async function handleAgentEvent(
  run: WebhookRun,
  wiring: WebhookWiring,
): Promise<boolean> {
  // --- Agent / lifecycle: Rig create / prompt / wipe (no MR pipelines) ---
  // Ack before the dispatch: preflight + clone + the Rig trigger routinely
  // outlive GitLab's ~10s webhook timeout, which is recorded as a delivery
  // failure (and can auto-disable the hook after 4 in a row). The handler
  // still awaits the dispatch so the promise resolves after the work.
  // A matched `merge_request` subscription already acked above.
  //
  // From the ack on, the forge will not send this event again, so the wake is
  // recorded first. The write starts before the ack and is awaited after it:
  // the ack never waits on the database, and a stopping relay waits for this
  // handler, write included (`shutdown.ts`).
  const intent = beginIntent(run, wiring);
  ackOnce(run.res);
  await dispatchRecorded(run, wiring, await intent);
  return false;
}

/** The wake's row, or null when there is no record or it could not be written. */
async function beginIntent(
  run: WebhookRun,
  wiring: WebhookWiring,
): Promise<string | null> {
  if (!wiring.intents || !run.parsed) return null;
  try {
    return await wiring.intents.begin({
      handler: wiring.intentHandler ?? "",
      onGitHub: run.onGitHub,
      gitlabEvent: run.gitlabEvent,
      payload: run.parsed,
      ...(run.subscriptionLine ? { subscriptionLine: run.subscriptionLine } : {}),
    });
  } catch (error) {
    // No record costs this wake its second chance, not the wake itself.
    console.error(`relay: dispatch intent not recorded: ${errorMessage(error)}`);
    return null;
  }
}

/** Dispatch the agent stage and finish its row with what happened. */
async function dispatchRecorded(
  run: WebhookRun,
  wiring: WebhookWiring,
  intentId: string | null,
): Promise<void> {
  const event = run.event as ForgeEvent;
  const projectId = run.projectId as string;
  const kind = run.kind as string;
  let outcome = "failed";
  try {
    const handled = await wiring.dispatchAgent({
      event,
      projectId,
      projectPath: run.fromHook?.path,
      gitlabUrl: run.gitlabUrl as string,
      apiToken: run.apiToken as string,
      subscriptionLine: run.subscriptionLine,
      defaultBranch: run.ref as string,
    });
    if (!handled) {
      outcome = "ignored";
      console.log(`relay: ignore object_kind=${kind}`);
    } else if (handled.error) {
      outcome = `failed: ${handled.error}`;
      console.error(`relay: ${handled.error}`);
    } else {
      outcome = `dispatched ${handled.dispatched}`;
      console.log(
        `relay: dispatched ${handled.dispatched} session(s) project=${projectId} kind=${kind}`,
      );
    }
  } catch (error) {
    const message = errorMessage(error);
    outcome = `failed: ${message}`;
    console.error(`relay: ${message}`);
  } finally {
    if (intentId && wiring.intents) {
      try {
        await wiring.intents.finish(intentId, outcome);
      } catch (error) {
        // An unfinished row is resent once by the next relay, and the
        // preflight answers for a wake that already ran.
        console.error(`relay: dispatch intent not finished: ${errorMessage(error)}`);
      }
    }
  }
}

/**
 * Send again a wake another relay process took and never finished.
 *
 * Only the agent stage runs: the hook, the labels, the push sync and the
 * subscription prompts were the first delivery's business, and the
 * subscription line it composed rides in the row.
 */
export async function resumeWebhookDispatch(
  intent: DispatchIntent,
  wiring: WebhookWiring,
): Promise<void> {
  const run: WebhookRun = {
    req: null as unknown as IncomingMessage,
    res: null as unknown as ServerResponse,
    onGitHub: intent.onGitHub,
    gitlabEvent: intent.gitlabEvent,
    bodyBytes: null,
    parsed: null,
    ...(intent.subscriptionLine ? { subscriptionLine: intent.subscriptionLine } : {}),
  };
  let described = false;
  try {
    described = describeEvent(run, wiring, intent.payload);
  } catch (error) {
    console.error(`relay: resume ${intent.id} unreadable: ${errorMessage(error)}`);
  }
  if (!described) {
    await wiring.intents?.finish(intent.id, "failed: payload names no project");
    return;
  }
  console.log(
    `relay: resume dispatch ${intent.id} taken ${intent.at} by ${intent.owner} ` +
      `project=${run.projectId} kind=${run.kind}`,
  );
  await trackInflight(dispatchRecorded(run, wiring, intent.id));
}

/**
 * One event through every stage, in order. A stage returns whether the event
 * continues; only push, issue sync and the stored-connection issue event end it
 * before the agent stage.
 */
async function runWebhookTransaction(
  req: IncomingMessage,
  res: ServerResponse,
  wiring: WebhookWiring,
  onGitHub: boolean,
): Promise<void> {
  const gitlabEvent = String(
    req.headers[onGitHub ? "x-github-event" : "x-gitlab-event"] ?? "",
  );
  const declaredBytes = Number(req.headers["content-length"] ?? "");
  const run: WebhookRun = {
    req,
    res,
    onGitHub,
    gitlabEvent,
    bodyBytes: Number.isFinite(declaredBytes) && declaredBytes > 0
      ? declaredBytes
      : null,
    parsed: null,
  };
  try {
    if (!authenticate(run, wiring)) return;
    if (!(await readEvent(run, wiring))) return;
    if (!ensureHook(run, wiring)) return;
    if (!ensureLabels(run, wiring)) return;
    if (!(await handlePush(run, wiring))) return;
    if (!(await promptSubscriptions(run, wiring))) return;
    if (!(await handleIssueSync(run, wiring))) return;
    await handleAgentEvent(run, wiring);
  } catch (error) {
    console.error("relay: handler error", error);
    if (!res.headersSent) {
      refuse(run, 400, errorMessage(error));
      sendBody(res, 400, errorMessage(error));
    }
  }
}

export function createWebhookHandler(wiring: WebhookWiring) {
  const onGitHub = forgeKindFromEnv(wiring.env) === "github";
  const path = onGitHub ? "/hooks/github" : "/hooks/gitlab";
  const handle = async (
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<boolean> => {
    if (req.method !== "POST" || url.pathname !== path) return false;
    if (isDraining()) {
      // A stopping relay takes no new wake: the forge delivers this one again,
      // and the pod that replaces this one takes it.
      sendText(res, 503, "relay restarting");
      return true;
    }
    await trackInflight(runWebhookTransaction(req, res, wiring, onGitHub));
    return true;
  };
  return Object.assign(handle, {
    resume: (intent: DispatchIntent) => resumeWebhookDispatch(intent, wiring),
  });
}
