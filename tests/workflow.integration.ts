#!/usr/bin/env node
/**
 * Integration test: create a child project, register the relay webhook, then
 * follow the live agency machine (bot-* sessions — not kit:agent CI jobs).
 *
 * Usage:
 *   GITLAB_TOKEN=… node --experimental-strip-types tests/workflow.integration.ts [--cleanup]
 *
 * Env:
 *   GITLAB_TOKEN | GITLAB_GROUP_ACCESS_TOKEN (required)
 *   GITLAB_HOST (default gitlab.techtailors.net)
 *   CLEANUP_GROUP / org (default slopkit/dev-agency)
 *   CI_COMMIT_SHA | CI_COMMIT_REF_NAME — agency ref the child includes (defaults to main)
 *   KIT_WEBHOOK_URL | PUSH_ENVIRONMENT_URL | CI_COMMIT_REF_SLUG — preview/prod relay
 *   AGENT_WAIT_MS — per-stage wait (default 15m)
 *   AGENT_POLL_MS — how often to re-check notes/labels (default 2s)
 *   AGENT_KICK_MS — re-kick after an observed GitLab outage (default 3m)
 *   AGENT_KICK_FALLBACK_MS — re-kick when no work appears (default 10m)
 *   API_RETRY_MS — how long to retry a transient GitLab API error (default 5m)
 *   RIG_RUNTIME_URL + RIG_RUNTIME_TOKEN — optional session existence checks
 */
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { errorMessage } from "../src/errors.ts";
import {
  KIT,
  LABEL_CATALOG,
  STATUS,
  isStatusLabel,
} from "../src/gitlab/labels.ts";
import {
  isTransientGitLabError,
  isTransientHttpStatus,
  withRetry,
} from "../src/gitlab/retry.ts";
import { parseFrontmatter, serializeFrontmatter } from "../src/sync/frontmatter.ts";
import { agentUsernameForRole } from "../src/agents/role-username.ts";
import { agencySessionName } from "../src/runtime/session.ts";
import {
  didWork,
  probeSessionTurns,
} from "../src/integration/agent-work.ts";
import {
  branchLookupPath,
  branchWaitDecision,
  type BranchLookupAnswer,
  commitFromAgentRole,
  createOnceBranchIsSeen,
  deliveryShape,
  deliveryShapeLogLine,
  HUMAN_QUESTION_LABEL,
  humanQuestionFinding,
  isAgentReportNote,
  labelsIncludeAny,
  pickSplitChildMr,
  missingNamespaceMessage,
  pickNamespace,
  pollUntil,
  PollFinding,
  scaffolderHandedOff,
  settleDelivery,
  type CommitLike,
  type HandoffSnapshot,
  type LabelEventLike,
  type NoteLike,
  type QuestionFinding,
  type SettledDelivery,
} from "../src/integration/workflow-wait.ts";

const __dirname = dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = join(__dirname, "..");

const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_TOKEN ||
  process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
const ORG = process.env.CLEANUP_GROUP || process.env.ORG || "slopkit/dev-agency";
const AGENCY_PROJECT = process.env.AGENCY_PROJECT || "slopkit/agency";
const AGENCY_REF = process.env.CI_COMMIT_SHA ||
  process.env.CI_COMMIT_REF_NAME ||
  process.env.AGENCY_REF ||
  "main";
const CLEANUP = !process.argv.includes("--no-cleanup");
const AGENT_WAIT_MS = Number(process.env.AGENT_WAIT_MS || 15 * 60 * 1000);
const AGENT_POLL_MS = Number(process.env.AGENT_POLL_MS || 2_000);
/** Re-send the label update when a webhook was lost during a GitLab outage. */
const AGENT_KICK_MS = Number(process.env.AGENT_KICK_MS || 3 * 60 * 1000);
const AGENT_KICK_FALLBACK_MS = Number(
  process.env.AGENT_KICK_FALLBACK_MS || 10 * 60 * 1000,
);
const API_RETRY_MS = Number(process.env.API_RETRY_MS || 5 * 60 * 1000);

/** Webhook URL for child projects — MR previews use that MR's kit-relay review app. */
function resolveKitWebhookUrl(): string {
  const explicit = (process.env.KIT_WEBHOOK_URL || "").trim();
  if (explicit) return explicit.replace(/\/?$/, "");
  const preview = (process.env.PUSH_ENVIRONMENT_URL || "").trim();
  if (preview) {
    return `${preview.replace(/\/?$/, "")}/hooks/gitlab`;
  }
  const slug = (process.env.CI_COMMIT_REF_SLUG || "").trim();
  if (slug) {
    return `https://kit-relay-rev-${slug}.slopkit.dev/hooks/gitlab`;
  }
  return "https://relay.slopkit.dev/hooks/gitlab";
}

/**
 * Three outcomes. `[12]` can skip when the deployed agent images predate this
 * MR — a skip is a reason, not a proof, and it is printed as one.
 */
type Outcome = "pass" | "fail" | "skip";
type Check = { name: string; outcome: Outcome; detail?: string };
const checks: Check[] = [];

function record(
  name: string,
  passed: boolean,
  detail?: string,
  outcome: Outcome = passed ? "pass" : "fail",
) {
  checks.push({ name, outcome, detail });
  const mark = outcome === "pass" ? "✓" : outcome === "fail" ? "✗" : "⊘";
  console.log(`${mark} ${name}${detail ? ` (${detail})` : ""}`);
}

function recordSkip(name: string, reason: string) {
  record(name, true, reason, "skip");
}

function checkTotals(list: readonly Check[]) {
  return {
    total: list.length,
    passed: list.filter((c) => c.outcome === "pass").length,
    skipped: list.filter((c) => c.outcome === "skip").length,
    failed: list.filter((c) => c.outcome === "fail").length,
  };
}

function generateProjectName(): string {
  const timestamp = Date.now().toString(36);
  const random = Math.random().toString(36).substring(2, 8);
  return `test-${timestamp}-${random}`;
}

/**
 * GitLab occasionally answers 503 ("no available server") for a few minutes.
 * Retry the request instead of failing the whole workflow.
 */
async function api(
  path: string,
  init: RequestInit = {},
): Promise<Response> {
  const method = (init.method || "GET").toUpperCase();
  return withRetry(
    async () => {
      const headers = new Headers(init.headers);
      if (!headers.has("PRIVATE-TOKEN")) headers.set("PRIVATE-TOKEN", TOKEN);
      if (init.body && !headers.has("Content-Type")) {
        headers.set("Content-Type", "application/json");
      }
      const res = await fetch(`${API}${path}`, { ...init, headers });
      if (isTransientHttpStatus(res.status)) {
        const text = await res.text();
        throw new Error(`${method} ${path} → ${res.status}: ${text.slice(0, 200)}`);
      }
      return res;
    },
    {
      attempts: 40,
      baseDelayMs: 1_000,
      maxDelayMs: 15_000,
      maxElapsedMs: API_RETRY_MS,
      onRetry: (error, attempt, delayMs) => {
        const message = errorMessage(error);
        console.log(
          `  GitLab transient error, retry ${attempt} in ${
            Math.round(delayMs / 1000)
          }s: ${message.slice(0, 160)}`,
        );
      },
    },
  );
}

async function apiJson<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await api(path, init);
  const text = await res.text();
  if (!res.ok) {
    throw new Error(`${init?.method || "GET"} ${path} → ${res.status}: ${text}`);
  }
  return text ? JSON.parse(text) as T : undefined as T;
}

function run(
  cmd: string,
  args: string[],
  cwd: string,
  env: Record<string, string> = {},
): Promise<{ ok: boolean; out: string }> {
  return new Promise((resolve) => {
    const child = spawn(cmd, args, {
      cwd,
      env: { ...process.env, ...env },
      stdio: ["ignore", "pipe", "pipe"],
    });
    let out = "";
    child.stdout.on("data", (d) => {
      out += d;
    });
    child.stderr.on("data", (d) => {
      out += d;
    });
    child.on("close", (code) => resolve({ ok: code === 0, out }));
  });
}

async function sleep(ms: number) {
  await new Promise((r) => setTimeout(r, ms));
}

/** One read-only branch lookup, classified for the wait decision. */
async function lookupBranch(path: string): Promise<BranchLookupAnswer> {
  const res = await fetch(`${API}${path}`, {
    headers: { "PRIVATE-TOKEN": TOKEN },
  });
  const text = await res.text();
  if (res.ok) return { kind: "present" };
  const detail = `GET ${path} → ${res.status}: ${text.slice(0, 200)}`;
  return res.status === 404
    ? { kind: "not-found", detail }
    : { kind: "error", detail };
}

/**
 * Wait until GitLab reports the branch `git push` just created before asking
 * for a merge request from it. GitLab's branch list is cached, so a create
 * sent straight after the push can answer `400 source_branch does not exist`
 * while the branch is already in the repository (5.5 to 24 seconds behind in
 * the 2026-12 failures). The lookup is read-only and repeatable. The create can
 * still refuse the branch after it, which `createMergeRequest` waits out.
 */
async function waitForBranchVisible(
  projectId: number,
  branch: string,
): Promise<void> {
  const started = Date.now();
  const path = branchLookupPath(projectId, branch);
  const context = { branch, project: projectId };
  console.log(`  waiting for branch ${branch} via GET ${path}`);
  await waitFor(`branch ${branch} in project ${projectId}`, async () => {
    const answer = await lookupBranch(path);
    const decision = branchWaitDecision(
      answer,
      Date.now() - started,
      AGENT_WAIT_MS,
      context,
    );
    if (decision.verdict === "present") return true;
    if (decision.verdict === "fail") throw new PollFinding(decision.message);
    return null;
  }, AGENT_WAIT_MS);
  console.log(
    `  branch ${branch} visible in project ${projectId} after ${
      Math.round((Date.now() - started) / 1000)
    }s`,
  );
}

async function createMergeRequest(
  projectId: number,
  body: Record<string, unknown>,
): Promise<ListedMr> {
  return await createOnceBranchIsSeen(
    () =>
      apiJson<ListedMr>(`/projects/${projectId}/merge_requests`, {
        method: "POST",
        body: JSON.stringify(body),
      }),
    {
      timeoutMs: 5 * 60_000,
      intervalMs: 15_000,
      label: `merge request from ${String(body.source_branch)}`,
      onError: (error, elapsed) =>
        console.log(`  ${errorMessage(error)} (${Math.round(elapsed / 1000)}s)`),
    },
  );
}

async function ensureLabel(projectId: number, name: string, color: string) {
  const res = await api(`/projects/${projectId}/labels`, {
    method: "POST",
    body: JSON.stringify({ name, color }),
  });
  if (!res.ok && res.status !== 409) {
    const text = await res.text();
    if (!text.includes("already been taken")) {
      console.log(`  label ${name}: ${res.status} ${text}`);
    }
  }
}

/**
 * Human label-click path: agent-opened MRs dispatch on `open` by themselves,
 * but an MR the test identity opens produces no dispatch, so this kick adds
 * status::draft to wake the lane role. If status is already set, strip then
 * restore once — callers should not rely on both events.
 */
async function kickKitStatusDispatch(
  projectId: number,
  mrIid: number,
): Promise<void> {
  const mr = await apiJson<{ labels: string[] }>(
    `/projects/${projectId}/merge_requests/${mrIid}`,
  );
  const kit = mr.labels.filter((l) => !isStatusLabel(l));
  const status = mr.labels.filter(isStatusLabel);
  const restore = status.length > 0 ? status : [STATUS.draft];
  if (status.length > 0) {
    await apiJson(`/projects/${projectId}/merge_requests/${mrIid}`, {
      method: "PUT",
      body: JSON.stringify({ labels: kit.join(",") }),
    });
    await sleep(1500);
  }
  await apiJson(`/projects/${projectId}/merge_requests/${mrIid}`, {
    method: "PUT",
    body: JSON.stringify({ labels: [...kit, ...restore].join(",") }),
  });
}

/** Human design/plan approval: status::draft → status::ready (keep kit::* labels). */
async function approveToReady(projectId: number, mrIid: number): Promise<string[]> {
  const mr = await apiJson<{ labels: string[] }>(
    `/projects/${projectId}/merge_requests/${mrIid}`,
  );
  const next = [
    ...mr.labels.filter((l) => !isStatusLabel(l)),
    STATUS.ready,
  ];
  await apiJson(`/projects/${projectId}/merge_requests/${mrIid}`, {
    method: "PUT",
    body: JSON.stringify({ labels: next.join(",") }),
  });
  const updated = await apiJson<{ labels: string[] }>(
    `/projects/${projectId}/merge_requests/${mrIid}`,
  );
  return updated.labels;
}

type ListedMr = {
  /** Global MR id — what the Flue conversation id is built from. */
  id: number;
  iid: number;
  labels: string[];
  web_url?: string;
  title?: string;
  sha?: string;
  state?: string;
};

/**
 * Deadline dump for a stalled wait: print this project's relay events, whatever
 * their kind, so a red run says what the relay saw and never a bare timeout.
 *
 * Reads `/api/events` — the route the integration job can actually open. The
 * console's `/api/state` is behind a GitLab session the job does not have, and
 * on that path this function used to print `HTTP 401` on every timeout.
 */
async function dumpRelayEvents(projectId: number): Promise<void> {
  let origin: string;
  try {
    origin = new URL(resolveKitWebhookUrl()).origin;
  } catch {
    console.log("  relay state: could not parse KIT_WEBHOOK_URL");
    return;
  }
  if (!origin) return;
  try {
    const res = await fetch(`${origin}/api/events?limit=200`, {
      headers: { "x-gitlab-token": process.env.KIT_WEBHOOK_TOKEN || "" },
    });
    if (!res.ok) {
      console.log(`  relay state: HTTP ${res.status}`);
      return;
    }
    const state = await res.json() as {
      eventSource?: string;
      eventsCaughtUp?: boolean;
      events?: Array<Record<string, unknown>>;
    };
    const events = state.events ?? [];
    const mine = events.filter((e) =>
      String(e.projectId) === String(projectId)
    );
    const shown = mine.length > 0 ? mine : events.slice(0, 10);
    console.log(
      `  relay state source=${state.eventSource || "?"}${
        state.eventsCaughtUp === false ? " (event log behind)" : ""
      } events=${events.length} for #${projectId}=${mine.length}`,
    );
    for (const event of shown) {
      console.log(`    ${JSON.stringify(event)}`);
    }
  } catch (error) {
    const message = errorMessage(error);
    console.log(`  relay state: fetch failed ${message}`);
  }
}

/**
 * Deadline dump for a stalled push sync: what the relay's event log recorded.
 *
 * `/api/state` is behind a console session the job does not have, so this reads
 * `/api/events`, which the relay gates on the webhook token the job already
 * holds. Best-effort — a relay too old for the route prints that and falls back
 * to the ring.
 */
async function dumpPushSyncLines(projectId: number): Promise<void> {
  let origin: string;
  try {
    origin = new URL(resolveKitWebhookUrl()).origin;
  } catch {
    console.log("  relay events: could not parse KIT_WEBHOOK_URL");
    return;
  }
  if (!origin) return;
  try {
    const res = await fetch(`${origin}/api/events?limit=200`, {
      headers: { "x-gitlab-token": process.env.KIT_WEBHOOK_TOKEN || "" },
    });
    if (!res.ok) {
      console.log(`  relay events: HTTP ${res.status}`);
      await dumpRelayEvents(projectId);
      return;
    }
    const payload = await res.json() as {
      eventSource?: string;
      eventsCaughtUp?: boolean;
      events?: Array<Record<string, unknown>>;
    };
    const all = payload.events ?? [];
    const mine = all.filter((e) =>
      e.kind === "push-sync" && String(e.projectId) === String(projectId)
    );
    // A push on another branch writes a summary of its own, so the newest
    // line for this project is not necessarily this wait's.
    console.log(
      `  relay events: source=${payload.eventSource || "?"}${
        payload.eventsCaughtUp === false ? " (event log behind)" : ""
      } events=${all.length} push-sync=${mine.length}`,
    );
    if (mine.length === 0) {
      console.log(
        `  relay events: no push-sync events for #${projectId} in the relay's record`,
      );
      return;
    }
    for (const event of mine.slice(0, 5)) {
      console.log(`    ${JSON.stringify(event)}`);
    }
  } catch (error) {
    const message = errorMessage(error);
    console.log(`  relay events: fetch failed ${message}`);
    await dumpRelayEvents(projectId);
  }
}

type WaitOptions = {
  onTimeout?: (elapsedMs: number) => Promise<void> | void;
  onTick?: (elapsedMs: number) => Promise<void> | void;
  onTransientError?: (error: unknown, elapsedMs: number) => void;
};

async function waitFor<T>(
  label: string,
  probe: () => Promise<T | null | undefined>,
  timeoutMs = AGENT_WAIT_MS,
  options: WaitOptions = {},
): Promise<T> {
  return pollUntil(probe, {
    timeoutMs,
    intervalMs: AGENT_POLL_MS,
    label,
    isTransient: isTransientGitLabError,
    ...(options.onTimeout ? { onTimeout: options.onTimeout } : {}),
    onTick: (elapsed) => {
      console.log(`  waiting for ${label}… ${Math.round(elapsed / 1000)}s`);
      return options.onTick?.(elapsed);
    },
    onError: (error, elapsed) => {
      const message = errorMessage(error);
      console.log(
        `  ${label}: transient ${message} (${Math.round(elapsed / 1000)}s)`,
      );
      if (isTransientGitLabError(error)) {
        options.onTransientError?.(error, elapsed);
      }
    },
  });
}

/**
 * `[12]`: the developer merges after deploy-approval.
 *
 * No human approval is involved: the tester's deploy-approval is the last
 * signal, and a green pipeline wakes the developer to merge. This is a plain
 * wait, so an MR that never merges is a finding rather than a fixture limit.
 */
/**
 * The refusal wording the previous developer image prints when it still carries
 * the `human::approved` gate. Agent images publish only from `main`, so an MR
 * that removes the gate runs this suite against the old image; that is not a
 * failure of the change, and it is named as a skip rather than a pass. The
 * default-branch suite proves the new lane after `publish-agents`.
 */
function namesHumanApprovalRefusal(body = ""): boolean {
  return body.includes("not_human_approved") ||
    body.includes("human::approved") ||
    /only a human can|approve the MR in GitLab/i.test(body);
}

/** Newest real note from this role's bot-* identity (never a start note), or undefined. */
async function lastAgentNote(
  projectId: number,
  mrIid: number,
  role: string,
): Promise<NoteLike | undefined> {
  const notes = await apiJson<NoteLike[]>(
    `/projects/${projectId}/merge_requests/${mrIid}/notes?per_page=50&sort=desc`,
  ).catch(() => [] as NoteLike[]);
  return notes.find((n) => isAgentReportNote(n, role));
}

async function mergeStep(projectId: number, mr: ListedMr): Promise<void> {
  const name = "bot-developer merged after deploy-approved";
  console.log("\n[12] Waiting for bot-developer to merge…");
  const outcome = await waitFor(
    `developer merged !${mr.iid}`,
    async () => {
      const fresh = await apiJson<ListedMr>(
        `/projects/${projectId}/merge_requests/${mr.iid}`,
      );
      if (fresh.state === "merged") return { kind: "merged" as const, mr: fresh };
      const refusal = await lastAgentNote(projectId, mr.iid, "developer");
      return refusal && namesHumanApprovalRefusal(refusal.body)
        ? { kind: "refusal" as const, body: refusal.body ?? "" }
        : null;
    },
    AGENT_WAIT_MS,
    { onTimeout: () => dumpRelayEvents(projectId) },
  );
  if (outcome.kind === "refusal") {
    recordSkip(
      name,
      `agent images predate this MR: the deployed developer still refuses ` +
        `without human::approved (${outcome.body.slice(0, 160)}). ` +
        "test-integration-main proves the new lane after publish-agents",
    );
    await recordRigSessionIfConfigured(projectId, mr.iid, "developer", mr.id);
    return;
  }
  record(
    name,
    outcome.mr.state === "merged",
    outcome.mr.labels?.join(",") ?? "",
  );
  // No session probe here: the relay wipes an MR's sessions the moment it is
  // merged, so this one is recorded where it was still live — before the
  // developer set `status::ready-for-review`. Probing now races the wipe and
  // reads a working session as absent.
}

/**
 * Has bot-<role> done anything on this MR?
 *
 * A real note (a start note is not one) or a commit settles it. Only when
 * neither exists does the Rig session
 * decide: it is created before the first turn, so "the session answered" is not
 * work — a session with no turn leaves the wait running and lets `onTick`
 * re-kick the label dispatch. With no runtime configured `didWork` keeps the
 * old answer, so this stays the probe it always was.
 */
async function agentDidWork(
  projectId: number,
  mrIid: number,
  role: string,
  mrId: number,
): Promise<boolean> {
  const notes = await apiJson<NoteLike[]>(
    `/projects/${projectId}/merge_requests/${mrIid}/notes?per_page=20`,
  );
  const note = notes.some((n) => isAgentReportNote(n, role));
  const commits = await apiJson<CommitLike[]>(
    `/projects/${projectId}/merge_requests/${mrIid}/commits?per_page=50`,
  );
  const commit = commits.some((c) => commitFromAgentRole(c, role));
  if (note || commit) return true;
  const probe = await probeSessionTurns(
    {
      runtimeUrl: process.env.RIG_RUNTIME_URL || "",
      runtimeToken: process.env.RIG_RUNTIME_TOKEN || "",
      databaseUrl: process.env.FLUE_DATABASE_URL ||
        process.env.DATABASE_URL || "",
      log: (line) => console.log(`  ${line}`),
    },
    {
      name: agencySessionName(String(projectId), mrIid, role),
      agent: role,
      role,
      mrId,
    },
  );
  return didWork({ note, commit, session: probe.session });
}

/**
 * Wait options shared by the per-role waits: dump the relay's events at the
 * deadline, and re-send the label update after an outage or a long silence in
 * case the webhook that should have woken the role was lost.
 */
function roleWaitOptions(
  projectId: number,
  mrIid: number,
  role: string,
  waitingFor: string,
): WaitOptions {
  let lastKickAt = Date.now();
  let sawTransient = false;
  return {
    onTimeout: () => dumpRelayEvents(projectId),
    onTransientError: () => {
      sawTransient = true;
    },
    // After an outage the webhook may already be lost (the relay acks
    // before dispatch), so resend the label update. Without an outage,
    // wait longer to avoid prompting a working agent twice.
    onTick: async () => {
      const waitMs = sawTransient ? AGENT_KICK_MS : AGENT_KICK_FALLBACK_MS;
      if (Date.now() - lastKickAt < waitMs) return;
      lastKickAt = Date.now();
      sawTransient = false;
      console.log(
        `  re-kicking label dispatch for bot-${role} on !${mrIid} ` +
          `(no ${waitingFor} yet)`,
      );
      try {
        await kickKitStatusDispatch(projectId, mrIid);
      } catch (error) {
        const message = errorMessage(error);
        console.log(`  re-kick failed: ${message.slice(0, 160)}`);
      }
    },
  };
}

async function waitForAgent(
  projectId: number,
  mrIid: number,
  role: string,
  mrId: number,
): Promise<void> {
  await waitFor(
    `bot-${role} on !${mrIid}`,
    async () => (await agentDidWork(projectId, mrIid, role, mrId)) ? true : null,
    AGENT_WAIT_MS,
    roleWaitOptions(projectId, mrIid, role, "agent work"),
  );
  await recordRigSessionIfConfigured(projectId, mrIid, role, mrId);
}

/**
 * Wait for the scaffolder's handoff on a draft spec.
 *
 * A session with turns, a commit, or a start note all appear before the
 * scaffolder has decided the spec's shape; approving on any of them merged a
 * merge request the scaffolder then retyped (project 1160). Only its report
 * note or a label change under its own identity ends the wait. A failed
 * label-event read is logged and yields no evidence, so the wait continues.
 */
async function waitForScaffolderHandoff(
  projectId: number,
  mrIid: number,
  mrId: number,
): Promise<void> {
  let snapshot: HandoffSnapshot | null = null;
  await waitFor(
    `bot-scaffolder handoff on !${mrIid}`,
    async () => {
      const notes = await apiJson<NoteLike[]>(
        `/projects/${projectId}/merge_requests/${mrIid}/notes?per_page=100&sort=desc`,
      );
      const labelEvents = await readLabelEvents(projectId, mrIid);
      if (snapshot === null) {
        // The first answer is the baseline: history already on the merge
        // request predates this wait.
        if (labelEvents === null) return null;
        snapshot = {
          noteId: notes.reduce((max, note) => Math.max(max, note.id ?? 0), 0),
          labelEventCount: labelEvents.length,
        };
        return null;
      }
      return scaffolderHandedOff(notes, labelEvents, snapshot) ? true : null;
    },
    AGENT_WAIT_MS,
    roleWaitOptions(projectId, mrIid, "scaffolder", "handoff"),
  );
  await recordRigSessionIfConfigured(projectId, mrIid, "scaffolder", mrId);
}

/** Time a retype's kind label gets to land after the handoff note. */
const SHAPE_GRACE_MS = 30_000;

/**
 * Wait for the handoff merge request's delivery shape to settle.
 *
 * The labels are read after the handoff, so a retype's kind label is normally
 * already there. A merge request still on `kit::spec` waits a bounded grace
 * for the kind label to trail in before it is taken as the split path, which
 * approves, merges and waits for the child as before because the scaffolder
 * opens split children only after the spec merges.
 */
async function waitForDeliveryShape(
  projectId: number,
  mrIid: number,
): Promise<SettledDelivery> {
  let lastLabels: string[] = [];
  let specSeenAt: number | null = null;
  try {
    return await waitFor(
      `delivery shape of !${mrIid}`,
      async () => {
        const mr = await apiJson<ListedMr>(
          `/projects/${projectId}/merge_requests/${mrIid}`,
        );
        lastLabels = mr.labels ?? [];
        const shape = deliveryShape(lastLabels);
        if (shape?.kind === "split") specSeenAt ??= Date.now();
        return settleDelivery(shape, {
          splitChild: shape?.kind === "split"
            ? pickSplitChildMr(await listOpenedMrs(projectId), mrIid)
            : null,
          specWaitMs: specSeenAt === null ? 0 : Date.now() - specSeenAt,
          graceMs: SHAPE_GRACE_MS,
        });
      },
      AGENT_WAIT_MS,
      { onTimeout: () => dumpRelayEvents(projectId) },
    );
  } catch (error) {
    throw new Error(
      `${errorMessage(error)} (last labels: ${
        lastLabels.join(",") || "(none)"
      })`,
    );
  }
}

/**
 * The epic stage, shared by a split epic merge request and a spec the
 * scaffolder retyped to `kit::epic`: planner works the epic, the suite
 * approves and merges it, then the task merge request the epic split opened is
 * the one the task stage follows.
 */
async function epicStage(
  projectId: number,
  epicMr: ListedMr,
): Promise<ListedMr> {
  console.log(`\n[8-epic] Waiting for bot-planner on epic !${epicMr.iid}, then merge…`);
  await waitForAgent(projectId, epicMr.iid, "planner", epicMr.id);
  record("bot-planner worked on epic", true);
  const epicLabels = await approveToReady(projectId, epicMr.iid);
  record(
    "Epic MR approved to status::ready",
    epicLabels.includes(STATUS.ready),
    epicLabels.join(","),
  );
  await mergeMr(projectId, epicMr.iid);
  record("Epic MR merged", true);
  const taskMr = await waitFor(
    "task MR after epic split",
    async () => {
      const mrs = await listOpenedMrs(projectId);
      return mrs.find(
        (mr) => mr.iid !== epicMr.iid && mr.labels.includes(KIT.task),
      ) ?? null;
    },
    AGENT_WAIT_MS,
    { onTimeout: () => dumpRelayEvents(projectId) },
  );
  record(
    "Scaffolder/planner opened kit::task after epic",
    true,
    `!${taskMr.iid}`,
  );
  return taskMr;
}

/**
 * What a merge-gating label wait found.
 *
 * `question` is set when the wait ended on `human::question`: the verdict it
 * was waiting for cannot arrive while that label is on the MR, so the caller
 * records the finding and stops that lane instead of polling out the deadline.
 */
type LabelWaitResult = {
  labels: string[];
  question?: QuestionFinding;
  /**
   * Why a wait for the new flow's label found only the previous flow's: the
   * images this pipeline pulled predate the change. On an MR pipeline that is a
   * skip — agent images publish from `main` only — while the same finding on
   * `main` is left to time out and fail.
   */
  staleImage?: string;
  /**
   * True when this run cannot judge the finding: agent images publish only
   * from `main` (`RIG_PUBLISH_DRY_RUN` on MR pipelines), so an MR's suite
   * drives the previously published planner prompt and an ask it no longer
   * contains says nothing about this change.
   */
  previousImages?: boolean;
};

/**
 * A label only the previously published images set.
 *
 * `newFlowLabel` is what the current images set first on the same walk: if the
 * MR's label history never carried it, the previous images drove the MR.
 */
type StaleImageFinding = {
  label: string;
  newFlowLabel: string;
  /** Why the old label names the old images, in the words the skip carries. */
  reason: string;
};

/**
 * Whether a question is one this run can judge.
 *
 * The confirmation ask this change removes lives in the planner prompt, and an
 * MR pipeline cannot carry it: images are published from `main` only. So a
 * planner's question on an MR pipeline is a skip, while the same question on
 * `main` — where the new prompt is deployed before the suite runs — is a
 * failure. Any other role's question is a genuine block on either ref.
 */
function questionFromPreviousImages(question: QuestionFinding): boolean {
  return question.asker === agentUsernameForRole("planner") &&
    process.env.CI_PIPELINE_SOURCE === "merge_request_event";
}

/** The asker and time of an open question, or null when the read failed. */
async function readLabelEvents(
  projectId: number,
  mrIid: number,
): Promise<LabelEventLike[] | null> {
  try {
    return await apiJson<LabelEventLike[]>(
      `/projects/${projectId}/merge_requests/${mrIid}/resource_label_events?per_page=100`,
    );
  } catch (error) {
    // The finding survives a failed read: it names no asker rather than
    // swallowing the label that makes the merge impossible.
    const message = errorMessage(error);
    console.log(`  label events unreadable: ${message.slice(0, 160)}`);
    return null;
  }
}

async function waitForMrLabels(
  projectId: number,
  mrIid: number,
  wanted: readonly string[],
  label: string,
  staleImage?: StaleImageFinding,
): Promise<LabelWaitResult> {
  let question: QuestionFinding | undefined;
  let stale: string | undefined;
  try {
    const labels = await waitFor(
      label,
      async () => {
        const mr = await apiJson<ListedMr>(
          `/projects/${projectId}/merge_requests/${mrIid}`,
        );
        if (labelsIncludeAny(mr.labels, wanted)) return mr.labels;
        // The MR carries the previous flow's label, or it was merged without
        // ever walking the new one. Its history decides: a current image sets
        // `newFlowLabel` first and the label is removed on the way, so the
        // label's absence is what names the old images.
        if (
          staleImage &&
          (mr.labels.includes(staleImage.label) || mr.state === "merged")
        ) {
          const events = await readLabelEvents(projectId, mrIid);
          const walkedNewFlow = events === null
            ? true
            : events.some((event) =>
              event.action === "add" &&
              event.label?.name === staleImage.newFlowLabel
            );
          if (
            !walkedNewFlow &&
            process.env.CI_PIPELINE_SOURCE === "merge_request_event"
          ) {
            stale = staleImage.reason;
            throw new PollFinding(staleImage.reason);
          }
        }
        // `wanted` has not arrived, and the same read carries the one label
        // that makes it unreachable — so this poll can answer it.
        question = humanQuestionFinding(
          mr.labels,
          mr.labels.includes(HUMAN_QUESTION_LABEL)
            ? await readLabelEvents(projectId, mrIid)
            : null,
        ) ?? undefined;
        if (question) throw new PollFinding(question.message);
        return null;
      },
      AGENT_WAIT_MS,
      { onTimeout: () => dumpRelayEvents(projectId) },
    );
    return { labels };
  } catch (error) {
    if (!(error instanceof PollFinding)) throw error;
    if (stale) {
      console.log(`  ${label}: ${stale}`);
      await dumpRelayEvents(projectId);
      return { labels: [], staleImage: stale, previousImages: true };
    }
    if (!question) throw error;
    console.log(`  ${label}: ${question.message}`);
    await dumpRelayEvents(projectId);
    return {
      labels: [],
      question,
      ...(questionFromPreviousImages(question) ? { previousImages: true } : {}),
    };
  }
}

/**
 * Record one gated stage's verdict, naming an open question rather than a
 * label set when the wait ended on one. A question this run cannot judge is a
 * skip — a reason, not a proof — and nothing behind it is attempted.
 */
function recordLabelWait(
  name: string,
  result: LabelWaitResult,
  passed: boolean,
): void {
  if (result.previousImages) {
    const why = result.staleImage ?? result.question?.message ??
      result.labels.join(",");
    recordSkip(
      name,
      `agent images predate this MR: ${why}. ` +
        "test-integration-main proves it after publish-agents",
    );
    return;
  }
  record(name, passed, result.question?.message ?? result.labels.join(","));
}

async function listOpenedMrs(projectId: number): Promise<ListedMr[]> {
  return apiJson(
    `/projects/${projectId}/merge_requests?state=opened&per_page=50`,
  );
}

async function mergeMr(projectId: number, mrIid: number): Promise<void> {
  const start = Date.now();
  const timeoutMs = 10 * 60 * 1000;
  while (Date.now() - start < timeoutMs) {
    try {
      const latest = await apiJson<ListedMr>(
        `/projects/${projectId}/merge_requests/${mrIid}`,
      );
      if (latest.state === "merged") return;
      const res = await api(
        `/projects/${projectId}/merge_requests/${mrIid}/merge`,
        {
          method: "PUT",
          body: JSON.stringify({
            should_remove_source_branch: false,
            sha: latest.sha,
          }),
        },
      );
      const text = await res.text();
      if (res.ok) {
        const merged = JSON.parse(text) as { state?: string };
        if (merged.state === "merged") return;
      }
      const retryable = res.status === 405 || res.status === 406 ||
        res.status === 409 || res.status === 422;
      if (retryable || text.toLowerCase().includes("merge_when_pipeline")) {
        console.log(
          `  merge !${mrIid} ${res.status} — waiting… ${text.slice(0, 160)}`,
        );
        await sleep(5000);
        continue;
      }
      throw new Error(`merge !${mrIid}: ${res.status} ${text}`);
    } catch (error) {
      if (!isTransientGitLabError(error)) throw error;
      const message = errorMessage(error);
      console.log(`  merge !${mrIid} transient — waiting… ${message.slice(0, 160)}`);
      await sleep(5000);
    }
  }
  const final = await apiJson<ListedMr>(
    `/projects/${projectId}/merge_requests/${mrIid}`,
  );
  if (final.state === "merged") return;
  throw new Error(`merge !${mrIid} timed out (state=${final.state})`);
}

/**
 * What the report says about the Rig session, in two claims.
 *
 * "Answered by-name" is what a /v1/sessions/by-name lookup proves and nothing
 * more. "Has turns" comes from the same reader `agentDidWork` consults, so the
 * report cannot be read as "the agent worked" when the session never ran.
 */
async function recordRigSessionIfConfigured(
  projectId: number,
  mrIid: number,
  role: string,
  mrId: number,
): Promise<void> {
  const base = (process.env.RIG_RUNTIME_URL || "").trim();
  const token = (process.env.RIG_RUNTIME_TOKEN || "").trim();
  if (!base || !token) return;
  const name = agencySessionName(String(projectId), mrIid, role);
  const answer = await probeSessionTurns(
    {
      runtimeUrl: base,
      runtimeToken: token,
      databaseUrl: process.env.FLUE_DATABASE_URL ||
        process.env.DATABASE_URL || "",
      log: (line) => console.log(`  ${line}`),
    },
    { name, agent: role, role, mrId },
  );
  record(
    `Rig session ${name} answered by-name`,
    answer.session === "turns" || answer.session === "empty",
  );
  record(
    `Rig session ${name} has turns`,
    answer.session === "turns",
    answer.noEvidence ? "no evidence source; treated as worked" : undefined,
  );
}

async function resolveCleanupNamespace(): Promise<{
  id: number;
  path: string;
  full_path?: string;
}> {
  const encoded = encodeURIComponent(ORG);
  const byPath = await api(`/namespaces/${encoded}`);
  if (byPath.ok) {
    const ns = await byPath.json() as {
      id: number;
      path: string;
      full_path?: string;
    };
    if (ns.full_path === ORG || ns.path === ORG) return ns;
  }
  const namespaces = await apiJson<
    Array<{ id: number; path: string; full_path?: string }>
  >(`/namespaces?search=${encoded}`);
  const ns = pickNamespace(ORG, namespaces);
  if (!ns) throw new Error(missingNamespaceMessage(ORG));
  return ns;
}

async function main() {
  if (!TOKEN) {
    throw new Error("GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN required");
  }

  const projectName = generateProjectName();
  const kitWebhookUrl = resolveKitWebhookUrl();
  console.log("=".repeat(60));
  console.log(`SlopKit agency workflow integration: ${projectName}`);
  console.log(`Host: ${HOST}  Org: ${ORG}  Agency ref: ${AGENCY_REF}`);
  console.log(`KIT_WEBHOOK_URL: ${kitWebhookUrl}`);
  console.log(`AGENT_WAIT_MS: ${AGENT_WAIT_MS}`);
  console.log(`Cleanup: ${CLEANUP}`);
  console.log("=".repeat(60));

  let projectId = 0;
  let projectPath: string | undefined;
  const work = await mkdtemp(join(tmpdir(), "slopkit-wf-"));

  try {
    const ns = await resolveCleanupNamespace();

    console.log(`\n[1] Creating project in ${ns.path}…`);
    const created = await apiJson<{
      id: number;
      path_with_namespace: string;
      http_url_to_repo: string;
      default_branch: string;
    }>("/projects", {
      method: "POST",
      body: JSON.stringify({
        name: projectName,
        path: projectName,
        namespace_id: ns.id,
        visibility: "private",
        initialize_with_readme: false,
        default_branch: "main",
      }),
    });
    projectId = created.id;
    projectPath = created.path_with_namespace;
    record("Create GitLab project", true);
    console.log(`  ${projectPath} (#${projectId})`);

    console.log("\n[2] Setting CI variables on child…");
    for (const [key, value] of [
      ["GITLAB_TOKEN", TOKEN],
      ["GITLAB_GROUP_ACCESS_TOKEN", TOKEN],
      ["KIT_WEBHOOK_URL", kitWebhookUrl],
      ["FLUE_MODEL", process.env.FLUE_MODEL || "deepseek/deepseek-v4-flash"],
      ...(process.env.FLUE_DATABASE_URL
        ? [["FLUE_DATABASE_URL", process.env.FLUE_DATABASE_URL] as const]
        : []),
      ...(process.env.DEEPSEEK_API_KEY
        ? [["DEEPSEEK_API_KEY", process.env.DEEPSEEK_API_KEY] as const]
        : []),
    ]) {
      await api(`/projects/${projectId}/variables`, {
        method: "POST",
        body: JSON.stringify({
          key,
          value,
          masked: key.includes("TOKEN") || key.includes("KEY"),
          protected: false,
        }),
      });
    }
    record("Set child CI variables", true);
    record(
      "Child KIT_WEBHOOK_URL points at preview/prod relay",
      kitWebhookUrl.includes("/hooks/gitlab"),
      kitWebhookUrl,
    );

    console.log("\n[2b] Registering relay webhook immediately…");
    const hook = await run(
      "node",
      [
        "--experimental-strip-types",
        join(REPO_ROOT, "src/cli/ensure-webhook.ts"),
        `--project-id=${projectId}`,
      ],
      REPO_ROOT,
      {
        // Child project — do not inherit this job's CI_PROJECT_ID (agency).
        CI_PROJECT_ID: String(projectId),
        KIT_WEBHOOK_URL: kitWebhookUrl,
        GITLAB_TOKEN: TOKEN,
        GITLAB_HOST: HOST,
        ...(process.env.KIT_WEBHOOK_TOKEN
          ? { KIT_WEBHOOK_TOKEN: process.env.KIT_WEBHOOK_TOKEN }
          : {}),
      },
    );
    if (!hook.ok) throw new Error(`ensure-webhook: ${hook.out}`);
    record("Register relay webhook on child", true, hook.out.trim());
    const hooks = await apiJson<
      Array<{ url: string; push_events?: boolean; pipeline_events?: boolean }>
    >(`/projects/${projectId}/hooks`);
    const relayHook = hooks.find((h) => h.url.includes("/hooks/gitlab"));
    record(
      "Relay hook listens for push_events",
      !!relayHook?.push_events,
      relayHook
        ? `url=${relayHook.url} push_events=${relayHook.push_events}`
        : "hook missing",
    );
    // The operator prompt itself stays a manual step; the real hook's event set
    // is what a pipeline subscription depends on, so prove it here.
    record(
      "Relay hook listens for pipeline_events",
      !!relayHook?.pipeline_events,
      relayHook
        ? `url=${relayHook.url} pipeline_events=${relayHook.pipeline_events}`
        : "hook missing",
    );

    console.log("\n[2c] Ensuring bot-* members on child…");
    const members = await run(
      "node",
      [
        "--experimental-strip-types",
        join(REPO_ROOT, "scripts/ensure-agent-members.ts"),
      ],
      REPO_ROOT,
      {
        CI_PROJECT_ID: String(projectId),
        GITLAB_TOKEN: TOKEN,
        GITLAB_HOST: HOST,
      },
    );
    record(
      "Ensure bot-* members on child",
      members.ok,
      members.ok ? members.out.trim().slice(-200) : members.out.slice(-400),
    );

    console.log("\n[3] Scaffolding child from project-template…");
    const templateDir = join(REPO_ROOT, "project-template");
    await cp(templateDir, work, { recursive: true });

    const gitlabCi = `include:
  - project: '${AGENCY_PROJECT}'
    ref: '${AGENCY_REF}'
    file: '/templates/gitlab-ci/agentic.yml'
    inputs:
      node_image: 'node:26'
      agency_ref: '${AGENCY_REF}'
      agency_project: '${AGENCY_PROJECT}'
`;
    await writeFile(join(work, ".gitlab-ci.yml"), gitlabCi);

    await mkdir(join(work, ".slopkit", "specs", "demo"), { recursive: true });
    await mkdir(join(work, ".slopkit", "plans", "epics"), { recursive: true });
    await writeFile(
      join(work, ".slopkit", "specs", "demo", "SPEC.md"),
      `---
title: Demo Spec
status: draft
---

# Demo Spec

Add \`hello.txt\` at the repository root with the exact contents \`hello\`.

## Acceptance

- [ ] \`hello.txt\` exists and contains \`hello\`
`,
    );
    await writeFile(
      join(work, "package.json"),
      JSON.stringify(
        {
          name: projectName,
          private: true,
          type: "module",
          scripts: {
            "sync:push":
              "node --experimental-strip-types ./node_modules/@slopkit/agency/src/cli/sync-push.ts",
          },
        },
        null,
        2,
      ),
    );
    await writeFile(
      join(work, "README.md"),
      `# ${projectName}\n\nSlopKit agency integration test project.\n`,
    );

    console.log("\n[4] Pushing initial commit to main…");
    const remote = `https://oauth2:${TOKEN}@${HOST}/${projectPath}.git`;
    let r = await run("git", ["init", "-b", "main"], work);
    if (!r.ok) throw new Error(`git init: ${r.out}`);
    await run("git", ["config", "user.email", "agent@slopkit.local"], work);
    await run("git", ["config", "user.name", "SlopKit Integration"], work);
    r = await run("git", ["add", "-A"], work);
    r = await run("git", ["commit", "-m", "chore: scaffold SlopKit child"], work);
    if (!r.ok) throw new Error(`git commit: ${r.out}`);
    r = await run("git", ["remote", "add", "origin", remote], work);
    r = await run("git", ["push", "-u", "origin", "main"], work);
    if (!r.ok) throw new Error(`git push: ${r.out}`);
    record("Push scaffold to main", true);

    console.log(
      "\n[5] fs→GitLab sync is the relay push webhook (no kit:sync-push job)…",
    );

    for (const label of LABEL_CATALOG) {
      await ensureLabel(projectId, label.name, label.color);
    }

    console.log("\n[6] Creating kit::spec MR (scaffolder)…");
    r = await run("git", ["checkout", "-b", "spec/demo"], work);
    await writeFile(
      join(work, ".slopkit", "specs", "demo", "SPEC.md"),
      await readFile(join(work, ".slopkit", "specs", "demo", "SPEC.md"), "utf8") +
        "\n\nKeep this spec to a single task.\n",
    );
    await run("git", ["add", "-A"], work);
    await run("git", ["commit", "-m", "docs: expand demo spec"], work);
    r = await run("git", ["push", "-u", "origin", "spec/demo"], work);
    if (!r.ok) throw new Error(`push spec branch: ${r.out}`);

    await waitForBranchVisible(projectId, "spec/demo");
    const specMr = await createMergeRequest(projectId, {
      source_branch: "spec/demo",
      target_branch: "main",
      title: "SPEC: demo",
      // Opened by the test identity, so the relay stays silent on open;
      // the kick below adds status::draft to wake the scaffolder.
      labels: "kit::spec",
    });
    record("Create kit::spec MR", true);
    console.log(`  !${specMr.iid} ${specMr.web_url}`);

    console.log("\n[6b] Pushing SPEC.md with mr_iid to exercise push sync…");
    // Push sync mirrors the file's title and leaves the description alone, so
    // one mark goes in each: the title must arrive and the body must not.
    const syncMark = `kit-push-sync-${Date.now()}`;
    const specPath = join(work, ".slopkit", "specs", "demo", "SPEC.md");
    const specParsed = parseFrontmatter(await readFile(specPath, "utf8"));
    await writeFile(
      specPath,
      serializeFrontmatter(
        {
          ...specParsed.frontmatter,
          mr_iid: specMr.iid,
          title: `SPEC: demo ${syncMark}`,
        },
        `${specParsed.body.trimEnd()}\n\n${syncMark}\n`,
      ),
    );
    await run("git", ["add", "-A"], work);
    r = await run("git", ["commit", "-m", "docs: stamp spec mr_iid for push sync"], work);
    if (!r.ok) throw new Error(`commit spec sync mark: ${r.out}`);
    r = await run("git", ["push", "origin", "spec/demo"], work);
    if (!r.ok) throw new Error(`push spec sync mark: ${r.out}`);
    const synced = await waitFor(
      "push webhook mirrored the spec title to its MR",
      async () => {
        const mr = await apiJson<{ title?: string; description?: string }>(
          `/projects/${projectId}/merge_requests/${specMr.iid}`,
        );
        return (mr.title ?? "").includes(syncMark) ? mr : null;
      },
      180_000,
      { onTimeout: () => dumpPushSyncLines(projectId) },
    );
    record("Push webhook mirrored the spec title from .slopkit", true, syncMark);
    if ((synced.description ?? "").includes(syncMark)) {
      throw new Error("push sync copied the spec body into the MR description");
    }
    record("Push sync left the spec body out of the description", true);

    console.log("  kicking label dispatch (spec MR is test-opened)…");
    await kickKitStatusDispatch(projectId, specMr.iid);

    console.log("\n[7] Waiting for the scaffolder's handoff on the draft spec…");
    await waitForScaffolderHandoff(projectId, specMr.iid, specMr.id);
    record("bot-scaffolder handed off the draft spec", true);

    console.log("\n[7b] Settling the delivery shape after the handoff…");
    const shape = await waitForDeliveryShape(projectId, specMr.iid);
    console.log(
      `  ${
        deliveryShapeLogLine(
          shape,
          shape.kind === "split" && shape.child
            ? shape.child.iid
            : specMr.iid,
        )
      }`,
    );

    let taskMr: ListedMr;
    if (shape.kind === "task") {
      // Retyped in place: this MR is the task MR; no spec merge, no child.
      taskMr = specMr;
    } else if (shape.kind === "epic") {
      // Retyped in place: this MR is the epic MR; no spec merge before it.
      taskMr = await epicStage(projectId, specMr);
    } else {
      console.log("\n[7c] Approving kit::spec plan → status::ready…");
      const specLabels = await approveToReady(projectId, specMr.iid);
      record(
        "Spec MR approved to status::ready",
        specLabels.includes(STATUS.ready) && !specLabels.includes(STATUS.draft),
        specLabels.join(","),
      );

      console.log("\n[7d] Merging spec MR…");
      await mergeMr(projectId, specMr.iid);
      record("Spec MR merged", true);

      console.log("\n[8] Waiting for the scaffolder's split MR…");
      const split = await waitFor(
        "scaffolder split MR",
        async () => {
          return pickSplitChildMr(await listOpenedMrs(projectId), specMr.iid);
        },
        AGENT_WAIT_MS,
        { onTimeout: () => dumpRelayEvents(projectId) },
      );
      record(
        "Scaffolder opened kit::task or kit::epic (test did not create it)",
        true,
        `!${split.iid} ${(split.labels || []).join(",")}`,
      );
      console.log(`  !${split.iid} ${split.web_url ?? ""} ${split.title ?? ""}`);
      // Agent-opened: the relay dispatched the lane role on `open` (no kick).

      taskMr = deliveryShape(split.labels)?.kind === "epic"
        ? await epicStage(projectId, split)
        : split;
    }

    console.log("\n[8b] Waiting for bot-planner on the draft task…");
    await waitForAgent(projectId, taskMr.iid, "planner", taskMr.id);
    record("bot-planner worked on draft task", true);

    console.log("\n[8d] Approving kit::task plan → status::ready…");
    const taskLabels = await approveToReady(projectId, taskMr.iid);
    record(
      "Task MR approved to status::ready",
      taskLabels.includes(STATUS.ready) && !taskLabels.includes(STATUS.draft),
      taskLabels.join(","),
    );

    console.log("\n[9] Waiting for bot-developer → status::ready-for-review…");
    const afterDev = await waitForMrLabels(
      projectId,
      taskMr.iid,
      [STATUS.readyForReview],
      `developer ${STATUS.readyForReview} on !${taskMr.iid}`,
    );
    recordLabelWait(
      "bot-developer set status::ready-for-review",
      afterDev,
      afterDev.labels.includes(STATUS.readyForReview),
    );
    await recordRigSessionIfConfigured(projectId, taskMr.iid, "developer", taskMr.id);

    if (afterDev.question) {
      // A lane held at a human question does not move again on its own, so the
      // stages behind it are reported as blocked, not polled to their deadlines.
      recordSkip(
        "bot-reviewer, bot-tester, and merge",
        `not attempted: ${afterDev.question.message}`,
      );
    } else {
      console.log("\n[10] Waiting for bot-reviewer…");
      const afterReview = await waitForMrLabels(
        projectId,
        taskMr.iid,
        [STATUS.approved, STATUS.changesRequested],
        `reviewer resolution on !${taskMr.iid}`,
      );
      recordLabelWait(
        "bot-reviewer set approved or changes-requested",
        afterReview,
        labelsIncludeAny(afterReview.labels, [
          STATUS.approved,
          STATUS.changesRequested,
        ]),
      );
      await recordRigSessionIfConfigured(
        projectId,
        taskMr.iid,
        "reviewer",
        taskMr.id,
      );

      if (afterReview.question) {
        recordSkip(
          "bot-tester and merge",
          `not attempted: ${afterReview.question.message}`,
        );
      } else if (afterReview.labels.includes(STATUS.approved)) {
        console.log("\n[11] Waiting for bot-tester…");
        const afterTest = await waitForMrLabels(
          projectId,
          taskMr.iid,
          [STATUS.testingDone, STATUS.changesRequested],
          `tester resolution on !${taskMr.iid}`,
          // The tester the published images carry took `approved`/`testing`
          // straight to deploy-approved, skipping the documentation step the
          // current status machine refuses. That label without `testing-done`
          // in the MR's history is those images, not this change.
          {
            label: STATUS.deployApproved,
            newFlowLabel: STATUS.testingDone,
            reason:
              `bot-tester set ${STATUS.deployApproved} without ${STATUS.testingDone}`,
          },
        );
        recordLabelWait(
          "bot-tester set testing-done or changes-requested",
          afterTest,
          labelsIncludeAny(afterTest.labels, [
            STATUS.testingDone,
            STATUS.changesRequested,
          ]),
        );
        await recordRigSessionIfConfigured(
          projectId,
          taskMr.iid,
          "tester",
          taskMr.id,
        );
        if (afterTest.question) {
          recordSkip("documenter", `not attempted: ${afterTest.question.message}`);
        } else if (afterTest.previousImages) {
          recordSkip(
            "bot-documenter, docs review, and merge",
            `not attempted: ${afterTest.staleImage}`,
          );
        } else if (afterTest.labels.includes(STATUS.testingDone)) {
          console.log("\n[11a] Waiting for bot-documenter…");
          const afterDocs = await waitForMrLabels(
            projectId,
            taskMr.iid,
            [STATUS.documented, STATUS.changesRequested],
            `documenter resolution on !${taskMr.iid}`,
          );
          recordLabelWait(
            "bot-documenter set documented or changes-requested",
            afterDocs,
            labelsIncludeAny(afterDocs.labels, [
              STATUS.documented,
              STATUS.changesRequested,
            ]),
          );
          await recordRigSessionIfConfigured(
            projectId,
            taskMr.iid,
            "documenter",
            taskMr.id,
          );
          if (afterDocs.question) {
            recordSkip("merge", `not attempted: ${afterDocs.question.message}`);
          } else if (afterDocs.labels.includes(STATUS.documented)) {
            console.log("\n[11b] Waiting for the docs review…");
            const afterDocsReview = await waitForMrLabels(
              projectId,
              taskMr.iid,
              [STATUS.deployApproved, STATUS.changesRequested],
              `docs review on !${taskMr.iid}`,
            );
            recordLabelWait(
              "bot-reviewer set deploy-approved or changes-requested after the docs",
              afterDocsReview,
              labelsIncludeAny(afterDocsReview.labels, [
                STATUS.deployApproved,
                STATUS.changesRequested,
              ]),
            );
            if (afterDocsReview.question) {
              recordSkip(
                "merge",
                `not attempted: ${afterDocsReview.question.message}`,
              );
            } else if (afterDocsReview.labels.includes(STATUS.deployApproved)) {
              await mergeStep(projectId, taskMr);
            }
          }
        }
      } else {
        recordSkip(
          "bot-tester",
          `reviewer requested changes: ${afterReview.labels.join(",")}`,
        );
      }
    }

    console.log("\n[13] Local sync:push collect smoke…");
    const sync = await run(
      "node",
      ["--experimental-strip-types", join(REPO_ROOT, "src/cli/sync-push.ts")],
      work,
    );
    record(
      "Local sync:push CLI exits 0",
      sync.ok,
      sync.ok ? undefined : sync.out.slice(-400),
    );
  } finally {
    if (CLEANUP && projectId) {
      console.log("\n[cleanup] Archiving project…");
      try {
        await api(`/projects/${projectId}/archive`, { method: "POST" });
        record("Archive test project", true);
      } catch (e) {
        record(
          "Archive test project",
          false,
          errorMessage(e),
        );
      }
    }
    await rm(work, { recursive: true, force: true }).catch(() => undefined);
  }

  console.log("\n" + "=".repeat(60));
  console.log("INTEGRATION RESULTS");
  const totals = checkTotals(checks);
  const failed = checks.filter((c) => c.outcome === "fail");
  console.log(
    `Total: ${totals.total} | Passed: ${totals.passed} | Skipped: ${totals.skipped} | Failed: ${totals.failed}`,
  );
  console.log("=".repeat(60));
  if (failed.length) {
    for (const f of failed) console.log(`✗ ${f.name}: ${f.detail || ""}`);
    process.exit(1);
  }
  if (totals.skipped) {
    console.log(
      `✓ checks ran, ${totals.skipped} skipped — a skip is not a proof`,
    );
    for (const c of checks.filter((entry) => entry.outcome === "skip")) {
      console.log(`  ⊘ ${c.name} (${c.detail || ""})`);
    }
  } else {
    console.log("✓ All integration checks passed");
  }
}

main().catch((err) => {
  console.error(err);
  process.exit(1);
});
