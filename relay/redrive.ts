import type { IncomingMessage, ServerResponse } from "node:http";
import { roleFromLabels } from "../src/agents/identities.ts";
import { errorMessage } from "../src/errors.ts";
import {
  APPROVAL_LABELS,
  mergeRefusal,
  newestPipelineStatus,
  type StalledReason,
} from "../src/integration/approved-merge-latency.ts";
import {
  newestAddOf,
  statusClock,
  waitsOnAPerson,
  type LaneLabelEvent,
} from "../src/integration/unstarted-lanes.ts";
import { parseMrStatus } from "../src/gitlab/labels.ts";
import { gitlabToken } from "../src/gitlab/env.ts";
import { redriveWakeMessage } from "../src/relay/redrive-message.ts";
import type { AgentWork } from "../src/relay/types.ts";
import { isAgentRole } from "../src/roles.ts";
import { agencySessionName, isWorkingStatus } from "../src/runtime/session.ts";
import {
  dispatchAgentWork,
  type DispatchDeps,
  type RuntimeApi,
} from "./dispatch.ts";
import { MISSING_RUNTIME } from "./env-deps.ts";
import { bodyOr413 } from "./http-body.ts";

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
 * wake. An approval status on the labels makes it a *stall* wake — the merge
 * step stopped rather than the role never being asked — and the refusal it names
 * is recomputed here from the merge request's own fields and newest pipeline.
 *
 * It writes no label, merges nothing, undrafts nothing and applies no
 * `human::question`. The wake's markers land on the merge request, because no
 * comment carried it.
 */
export async function serveRedriveRequest(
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
      hasConflicts?: boolean;
      detailedMergeStatus?: string | null;
    } | null>;
    readMrLabelEvents: (args: {
      projectId: string;
      mrIid: number;
      token: string;
    }) => Promise<LaneLabelEvent[]>;
    /** The MR's pipelines, for the refusal a stall wake names. */
    readMrPipelines: (args: {
      projectId: string;
      mrIid: number;
      token: string;
    }) => Promise<Array<{ id?: number; status: string }>>;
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

  // A wake on an approval is a *stall*: the merge step stopped after a sign-off,
  // so the role usually wrote and then stopped, and the lane sentence about
  // silence would be false. The labels are what the relay already validated, so
  // an approval status on them is enough to know which sentence to compose.
  const approvalLabel =
    APPROVAL_LABELS.find((label) => mr.labels.includes(label)) ?? null;
  const stall = approvalLabel !== null;
  // The waiting period the wake names: the status label the MR carries and its
  // newest `add`. A history nobody can read costs the prompt its timestamp, not
  // the wake — the role still has the MR and its notes. For a stall the label is
  // the approval label and the clock is *its* newest add: a sentence pairing
  // `status::approved` with another status label's timestamp would be the same
  // class of wrong fact the wake exists to stop.
  const statusLabel = approvalLabel ??
    parseMrStatus(mr.labels) ??
    mr.labels.find((label) => label.startsWith("status::")) ?? "status";
  let clockAt: string | null = null;
  try {
    const events = await opts.readMrLabelEvents({
      projectId,
      mrIid,
      token: apiToken,
    });
    clockAt = (stall
      ? newestAddOf(events, statusLabel)
      : statusClock(mr.labels, events)?.at) ?? null;
  } catch (error) {
    log(
      `clock unreadable project=${projectId} mr=!${mrIid} ` +
        `(${errorMessage(error).slice(0, 120)})`,
    );
  }
  // The refusal is recomputed from this read, never taken from the request: the
  // night's finding and this read are minutes apart and may disagree, and the
  // route accepts no text so a token holder cannot put words in a role's mouth.
  // A read that cannot place the newest pipeline, or whose fields say nothing
  // blocking, names no refusal rather than inventing one.
  let refusal: StalledReason | null = null;
  if (stall) {
    let pipelineStatus: string | null = null;
    try {
      const pipelines = await opts.readMrPipelines({
        projectId,
        mrIid,
        token: apiToken,
      });
      pipelineStatus = newestPipelineStatus(pipelines);
    } catch (error) {
      log(
        `pipelines unreadable project=${projectId} mr=!${mrIid} ` +
          `(${errorMessage(error).slice(0, 120)})`,
      );
    }
    refusal = mergeRefusal({
      hasConflicts: mr.hasConflicts,
      detailedMergeStatus: mr.detailedMergeStatus,
      latestPipelineStatus: pipelineStatus,
    });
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
      ...(stall ? { stall: true } : {}),
      ...(refusal ? { refusal } : {}),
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

