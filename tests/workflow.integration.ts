#!/usr/bin/env node
/**
 * Integration test: create a child project, register the relay webhook, then
 * follow the live agency machine (kit-* sessions — not kit:agent CI jobs).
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
 *   KIT_INTEGRATION_HUMAN_MERGE — "0" skips [12] instead of approving the MR
 *     (default 1: the run issues the human approval, because a skip proves
 *     no merge); the token's role must be allowed to approve
 *   KIT_INTEGRATION_APPROVER — a person's impersonation token for the approve
 *     call; the relay mirrors an approval only when approved_by holds a person
 */
import { spawn } from "node:child_process";
import { cp, mkdir, mkdtemp, rm, writeFile, readFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { HUMAN, LABEL_CATALOG, STATUS } from "../src/gitlab/labels.ts";
import {
  isTransientGitLabError,
  isTransientHttpStatus,
  withRetry,
} from "../src/gitlab/retry.ts";
import { parseFrontmatter, serializeFrontmatter } from "../src/sync/frontmatter.ts";
import {
  didWork,
  probeSessionTurns,
} from "../src/integration/agent-work.ts";
import {
  describeBlockers,
  hasHumanApprover,
  mergeGateBlockers,
  mergeRoute,
  namesHumanApprovalRefusal,
} from "../src/integration/merge-gate.ts";
import {
  commitFromKitRole,
  isKitAgentNote,
  labelsIncludeAny,
  pickSplitChildMr,
  missingNamespaceMessage,
  noteAfter,
  pickNamespace,
  pollUntil,
  type CommitLike,
  type NoteLike,
} from "../src/integration/workflow-wait.ts";
function agencySessionName(
  projectId: string,
  mrIid: number,
  role: string,
): string {
  return `agency-${projectId}-${mrIid}-${role}`;
}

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
/**
 * How long a check waits for an agent note it reads back. Short on purpose: the
 * agent is dispatched *because* this check ran, so its answer lands a session
 * later (tens of seconds to minutes), never inside a merge wait.
 */
const AGENT_ANSWER_WAIT_MS = Number(
  process.env.AGENT_ANSWER_WAIT_MS || 5 * 60 * 1000,
);
/**
 * Issue the human approval during the run. A skip is not a proof, so the
 * default is the real gate; `0` is for a run that must not approve anything.
 */
const HUMAN_MERGE = process.env.KIT_INTEGRATION_HUMAN_MERGE !== "0";
/**
 * The token the approval is issued with. The relay mirrors an approval only
 * when `approved_by` holds a person, and an impersonation token's POST /approve
 * records that person — so a machine-user `GITLAB_GROUP_ACCESS_TOKEN` needs this
 * to make the route real. Unset, the suite approves as itself.
 */
const APPROVER_TOKEN = (process.env.KIT_INTEGRATION_APPROVER || "").trim();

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
 * Three outcomes, not two. `[12]` can skip when this fixture cannot create a
 * human approval, and a skip recorded as a pass would read as a proven merge.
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
      // The suite token is the default, not an override: the approve call runs
      // as KIT_INTEGRATION_APPROVER when that token is set.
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
        const message = error instanceof Error ? error.message : String(error);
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
  const kit = mr.labels.filter((l) => !l.startsWith("status::"));
  const status = mr.labels.filter((l) => l.startsWith("status::"));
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
    ...mr.labels.filter((l) => !l.startsWith("status::")),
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
    const message = error instanceof Error ? error.message : String(error);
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
    const message = error instanceof Error ? error.message : String(error);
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
      const message = error instanceof Error ? error.message : String(error);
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
 * `[12]`: get the merge gate open instead of waiting for an approval nothing
 * in a test fixture will ever cast.
 *
 * `mr_merge` needs `human::approved`, which the relay mirrors only from an
 * approval cast by a person; in a `test-*` project nobody does, so the old
 * unconditional wait burned `AGENT_WAIT_MS` on a gate that could not open. The
 * suite now asks the project what would block the gate, issues the approval
 * itself when that is the only blocker, and skips with the reason when this
 * run cannot create one.
 *
 * The suite approving is deliberate and narrow: the policy that matters is that
 * no *agent tool* exposes Approve. This is the harness, and the whole point of
 * the route is to test the gate rather than skip it.
 */
async function mergeStep(projectId: number, mr: ListedMr): Promise<void> {
  const name = "kit-developer merged after deploy-approved";

  const project = await apiJson<ProjectSettings>(`/projects/${projectId}`);
  // A 404 means the instance has no approval rules; the project's own
  // `approvals_before_merge` is then the only word on whether one is needed.
  const rules = await apiJson<ApprovalRule[]>(
    `/projects/${projectId}/approval_rules`,
  ).catch(() => null);
  const inputs = {
    approvalsRequired: rules !== null
      ? rules.length ? rules.length : "none" as const
      : project.approvals_before_merge
      ? project.approvals_before_merge
      : "unknown" as const,
    settingsReadable: project.only_allow_merge_if_pipeline_succeeds !== undefined,
  };

  // Ordering matters: an approval before the deploy-approved wake is recorded
  // but dispatches nothing, so this runs only after [11] saw deploy-approved.
  let approval: ApproveResult = { ok: true };
  let blockers = mergeGateBlockers({ ...inputs, humanApprovalPossible: true });
  if (!HUMAN_MERGE) {
    // Every blocker still counts, including the approval one: this run turned
    // approval off, so the gate provably cannot open in it.
    blockers = [
      "KIT_INTEGRATION_HUMAN_MERGE=0 — this run issues no approval",
      ...mergeGateBlockers({ ...inputs, humanApprovalPossible: false }),
    ];
  } else if (!rules && !project.approvals_before_merge) {
    // No rule can carry the approval, so the approve call would record one that
    // satisfies nothing: name the instance setting and skip.
    blockers = [
      "the instance answered 404 for /approval_rules and the project requires " +
        "no approval — there is no rule to carry one",
    ];
  } else if (blockers.length === 0) {
    approval = await issueApproval(projectId, mr.iid);
    if (approval.ok) {
      const mirror = await awaitMirror(projectId, mr.iid);
      if (mirror.mirrored) {
        record(
          "relay mirrored human::approved",
          true,
          `${mergeRoute("issued-approval")} ${mirror.labels.join(",")}`,
        );
      } else if (mirror.readError) {
        // The approval may well have counted; the read that would say so did
        // not answer. Red, and named — not the no-person skip.
        record(
          "relay mirrored human::approved",
          false,
          `${mirror.readError} — cannot tell whether the approval counted`,
        );
      } else if (!hasHumanApprover(mirror.approvedBy)) {
        // Recorded, but nobody the relay counts: the mirror can never come, so
        // name the pair now instead of spending AGENT_WAIT_MS on it.
        blockers = [
          `the approval did not count: approved_by=[${
            mirror.approvedBy.join(",") || "none"
          }] holds no person, so the relay will not mirror human::approved — ` +
            "set KIT_INTEGRATION_APPROVER to a person's impersonation token",
        ];
      } else {
        record(
          "relay mirrored human::approved",
          false,
          `issued by ${mirror.approvedBy.join(",")}, not mirrored after ` +
            `${MIRROR_WAIT_MS / 1000}s`,
        );
      }
    } else if (approval.status === 401 || approval.status === 403) {
      // A grant is a human action. Under GitLab's default
      // approvals_before_merge=0 this is an authorization limit, not a
      // regression, and the line says so rather than accusing the run.
      blockers = [
        `the token may not approve this MR (${approval.status})${
          APPROVER_TOKEN ? " via KIT_INTEGRATION_APPROVER" : ""
        }, and no approval was recorded`,
      ];
    } else {
      // Anything else is a broken approve call, and calling it a skip would
      // hide a regression behind "not testable here".
      record(
        "kit-developer merged after deploy-approved",
        false,
        `approve answered ${approval.status}: ${approval.text}`,
      );
      return;
    }
  }

  if (blockers.length) {
    for (const blocker of blockers) console.log(`  not testable here: ${blocker}`);
    recordSkip(
      name,
      `${mergeRoute("skipped")} — ${describeBlockers(blockers)}`,
    );
    await recordDeveloperAnswer(projectId, mr.iid);
    return;
  }

  console.log("\n[12] Waiting for kit-developer to merge (approval issued)…");
  const merged = await waitFor(
    `developer merged !${mr.iid}`,
    async () => {
      const fresh = await apiJson<ListedMr>(
        `/projects/${projectId}/merge_requests/${mr.iid}`,
      );
      return fresh.state === "merged" ? fresh : null;
    },
    AGENT_WAIT_MS,
    // Not `dumpPushSyncLines`: a merge gate that refused is one event of its
    // own, not a push sync, so the wider dump is the right one here.
    { onTimeout: () => dumpRelayEvents(projectId) },
  );
  const detail = `${mergeRoute("issued-approval")} ${merged.labels?.join(",")}`;
  // The approval was issued by this run, so the gate refusing it is a broken
  // route, not a fixture limit: red, and named before the wait times out.
  const refused = await lastAgentNote(projectId, mr.iid, "developer");
  const refusedAfterApproval = namesHumanApprovalRefusal(refused?.body)
    ? `; developer answered not_human_approved: ${
      (refused?.body ?? "").slice(0, 200)
    }`
    : "";
  record(name, merged.state === "merged", detail + refusedAfterApproval);
  await recordRigSessionIfConfigured(projectId, mr.iid, "developer", mr.id);
}

type ApproveResult =
  | { ok: true }
  | { ok: false; status: number; text: string };

/**
 * Cast the approval. With `KIT_INTEGRATION_APPROVER` set the request carries
 * that person's impersonation token, which is what makes `approved_by` name
 * someone the relay will mirror; without it the suite approves as itself.
 */
async function issueApproval(
  projectId: number,
  mrIid: number,
): Promise<ApproveResult> {
  console.log(
    `  approving !${mrIid}${
      APPROVER_TOKEN ? " with KIT_INTEGRATION_APPROVER" : " as the suite token"
    }…`,
  );
  try {
    const res = await api(
      `/projects/${projectId}/merge_requests/${mrIid}/approve`,
      {
        method: "POST",
        ...(APPROVER_TOKEN
          ? { headers: { "PRIVATE-TOKEN": APPROVER_TOKEN } }
          : {}),
      },
    );
    if (res.ok) return { ok: true };
    return { ok: false, status: res.status, text: (await res.text()).slice(0, 200) };
  } catch (e) {
    // `api()` throws only after its transient-error retries are spent. A status
    // of 0 keeps that apart from a refusal GitLab actually answered.
    return { ok: false, status: 0, text: e instanceof Error ? e.message : String(e) };
  }
}

/** How long the relay gets to mirror an approval it should have seen. */
const MIRROR_WAIT_MS = 60_000;

/**
 * Wait for the relay's mirror, bounded. The approval is already recorded, so
 * `approved_by` answers "did it count" on the first poll: no person in it means
 * the mirror will never come, and the caller names that instead of waiting.
 */
type MirrorResult = {
  mirrored: boolean;
  labels: string[];
  approvedBy: string[];
  /** Set when `/approvals` could not be read; `approvedBy` is then empty. */
  readError?: string;
};

async function awaitMirror(
  projectId: number,
  mrIid: number,
): Promise<MirrorResult> {
  const start = Date.now();
  let labels: string[] = [];
  let approvers: string[] = [];
  while (Date.now() - start < MIRROR_WAIT_MS) {
    const fresh = await apiJson<ListedMr>(
      `/projects/${projectId}/merge_requests/${mrIid}`,
    );
    labels = fresh.labels ?? [];
    if (labels.includes(HUMAN.approved)) {
      return { mirrored: true, labels, approvedBy: [] };
    }
    const read = await approvedBy(projectId, mrIid);
    if (read === null) {
      // A failed read is not "nobody approved"; say which it was.
      return {
        mirrored: false,
        labels,
        approvedBy: [],
        readError: `GET /merge_requests/${mrIid}/approvals failed`,
      };
    }
    approvers = read;
    if (!hasHumanApprover(approvers)) {
      return { mirrored: false, labels, approvedBy: approvers };
    }
    await sleep(AGENT_POLL_MS);
  }
  return { mirrored: false, labels, approvedBy: approvers };
}

/**
 * The names GitLab has recorded approving this MR, or `null` when the read
 * failed. `null` and `[]` are different answers — an unreadable approval is
 * not an approval nobody cast — and the caller must not fold one into the other.
 */
async function approvedBy(
  projectId: number,
  mrIid: number,
): Promise<string[] | null> {
  try {
    const read = await apiJson<{
      approved_by?: Array<{ user?: { username?: string } }>;
    }>(`/projects/${projectId}/merge_requests/${mrIid}/approvals`);
    return (read.approved_by ?? [])
      .map((entry) => entry.user?.username ?? "")
      .filter(Boolean);
  } catch {
    return null;
  }
}

async function lastAgentNote(
  projectId: number,
  mrIid: number,
  role: string,
): Promise<NoteLike | undefined> {
  // `sort=desc` so the first match is the newest answer, not the first one.
  const notes = await apiJson<NoteLike[]>(
    `/projects/${projectId}/merge_requests/${mrIid}/notes?per_page=50&sort=desc`,
  ).catch(() => [] as NoteLike[]);
  return notes.find((n) => isKitAgentNote(n, role));
}

/**
 * After a skip, read the developer's own answer: reporting the human-approval
 * gate is the documented refusal, and anything else means the developer never
 * got there — a finding, not a pass.
 *
 * The answer arrives in a *later* session: the skip itself is what dispatches
 * the developer's merge wake, and that session has to be created (image pull,
 * clone) and start before it can note anything. So this waits, bounded by
 * `AGENT_ANSWER_WAIT_MS`, and only a note written *after* the snapshot taken
 * here counts: every note already on the MR predates the gate this check asks
 * about, including the one that implemented the branch (jobs 79927, 79939,
 * 79943, 79955, 79990 each judged such a note).
 *
 * The snapshot is taken here rather than before the skip because this is the
 * oldest it can be — an answer written between the skip and this read is
 * judged, not missed. Moving it earlier would need the skip to be predictable,
 * and a note that lands before the skip exists is not an answer to it.
 */
async function recordDeveloperAnswer(
  projectId: number,
  mrIid: number,
): Promise<void> {
  const before = (await lastAgentNote(projectId, mrIid, "developer"))?.id ?? 0;
  const note = await waitFor(
    `kit-developer's answer on !${mrIid} (after note ${before})`,
    async () =>
      noteAfter(await lastAgentNote(projectId, mrIid, "developer"), before),
    AGENT_ANSWER_WAIT_MS,
  ).catch(() => undefined);
  const name = "developer answered not_human_approved";
  if (!note) {
    // A skip standing in for a silent agent would read as a proof. The gate was
    // never reached, and that is a finding.
    record(name, false, `no kit-developer note newer than ${before}`);
    return;
  }
  // The tool answers `reason: "not_human_approved"` as output, so a developer
  // usually writes the gate's name in its own words; any of that is the refusal.
  const body = note.body ?? "";
  if (!namesHumanApprovalRefusal(body)) {
    // Newer, but not the answer: a push note written after the snapshot is a
    // finding of its own, and it is named rather than blamed on the stale note.
    record(
      name,
      false,
      `newer note without refusal wording: ${body.slice(0, 200)}`,
    );
    return;
  }
  const quoted = ["not_human_approved", "human::approved"].find((token) =>
    body.includes(token)
  );
  record(
    name,
    true,
    `refusal wording: ${quoted ?? "approve the MR in GitLab"}`,
  );
}

type ProjectSettings = {
  only_allow_merge_if_pipeline_succeeds?: boolean;
  approvals_before_merge?: number;
};

type ApprovalRule = { id: number; approvals_required?: number };

/**
 * Has kit-<role> done anything on this MR?
 *
 * A note or a commit settles it. Only when neither exists does the Rig session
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
  const note = notes.some((n) => isKitAgentNote(n, role));
  const commits = await apiJson<CommitLike[]>(
    `/projects/${projectId}/merge_requests/${mrIid}/commits?per_page=50`,
  );
  const commit = commits.some((c) => commitFromKitRole(c, role));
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

async function waitForAgent(
  projectId: number,
  mrIid: number,
  role: string,
  mrId: number,
): Promise<void> {
  let lastKickAt = Date.now();
  let sawTransient = false;
  await waitFor(
    `kit-${role} on !${mrIid}`,
    async () => (await agentDidWork(projectId, mrIid, role, mrId)) ? true : null,
    AGENT_WAIT_MS,
    {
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
          `  re-kicking label dispatch for kit-${role} on !${mrIid} ` +
            "(no agent work yet)",
        );
        try {
          await kickKitStatusDispatch(projectId, mrIid);
        } catch (error) {
          const message = error instanceof Error ? error.message : String(error);
          console.log(`  re-kick failed: ${message.slice(0, 160)}`);
        }
      },
    },
  );
  await recordRigSessionIfConfigured(projectId, mrIid, role, mrId);
}

async function waitForMrLabels(
  projectId: number,
  mrIid: number,
  wanted: readonly string[],
  label: string,
): Promise<string[]> {
  return waitFor(
    label,
    async () => {
      const mr = await apiJson<ListedMr>(
        `/projects/${projectId}/merge_requests/${mrIid}`,
      );
      return labelsIncludeAny(mr.labels, wanted) ? mr.labels : null;
    },
    AGENT_WAIT_MS,
    { onTimeout: () => dumpRelayEvents(projectId) },
  );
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
      const message = error instanceof Error ? error.message : String(error);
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

    console.log("\n[2c] Ensuring kit-* members on child…");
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
      "Ensure kit-* members on child",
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

    const specMr = await apiJson<{ id: number; iid: number; web_url: string }>(
      `/projects/${projectId}/merge_requests`,
      {
        method: "POST",
        body: JSON.stringify({
          source_branch: "spec/demo",
          target_branch: "main",
          title: "SPEC: demo",
          // Opened by the test identity, so the relay stays silent on open;
          // the kick below adds status::draft to wake the scaffolder.
          labels: "kit::spec",
        }),
      },
    );
    record("Create kit::spec MR", true);
    console.log(`  !${specMr.iid} ${specMr.web_url}`);

    console.log("\n[6b] Pushing SPEC.md with mr_iid to exercise webhook upsert…");
    const syncMark = `kit-push-sync-${Date.now()}`;
    const specPath = join(work, ".slopkit", "specs", "demo", "SPEC.md");
    const specParsed = parseFrontmatter(await readFile(specPath, "utf8"));
    await writeFile(
      specPath,
      serializeFrontmatter(
        { ...specParsed.frontmatter, mr_iid: specMr.iid },
        `${specParsed.body.trimEnd()}\n\n${syncMark}\n`,
      ),
    );
    await run("git", ["add", "-A"], work);
    r = await run("git", ["commit", "-m", "docs: stamp spec mr_iid for push sync"], work);
    if (!r.ok) throw new Error(`commit spec sync mark: ${r.out}`);
    r = await run("git", ["push", "origin", "spec/demo"], work);
    if (!r.ok) throw new Error(`push spec sync mark: ${r.out}`);
    await waitFor(
      "push webhook upserted spec MR description",
      async () => {
        const mr = await apiJson<{ description?: string }>(
          `/projects/${projectId}/merge_requests/${specMr.iid}`,
        );
        return (mr.description ?? "").includes(syncMark) ? true : null;
      },
      180_000,
      { onTimeout: () => dumpPushSyncLines(projectId) },
    );
    record("Push webhook upserted spec MR from .slopkit", true, syncMark);

    console.log("  kicking label dispatch (spec MR is test-opened)…");
    await kickKitStatusDispatch(projectId, specMr.iid);

    console.log("\n[7] Waiting for kit-scaffolder on the draft spec…");
    await waitForAgent(projectId, specMr.iid, "scaffolder", specMr.id);
    record("kit-scaffolder worked on draft spec", true);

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

    console.log("\n[8] Waiting for scaffolder to open a split MR…");
    const split = await waitFor("scaffolder split MR", async () => {
      return pickSplitChildMr(await listOpenedMrs(projectId), specMr.iid);
    });
    record(
      "Scaffolder opened kit::task or kit::epic (test did not create it)",
      true,
      `!${split.iid} ${(split.labels || []).join(",")}`,
    );
    console.log(`  !${split.iid} ${split.web_url ?? ""} ${split.title ?? ""}`);
    // Agent-opened: the relay dispatched the lane role on `open` (no kick).

    let taskMr = split;
    if (split.labels.includes("kit::epic") && !split.labels.includes("kit::task")) {
      console.log("\n[8-epic] Waiting for kit-planner on epic, then merge…");
      await waitForAgent(projectId, split.iid, "planner", split.id);
      record("kit-planner worked on epic", true);
      const epicLabels = await approveToReady(projectId, split.iid);
      record(
        "Epic MR approved to status::ready",
        epicLabels.includes(STATUS.ready),
        epicLabels.join(","),
      );
      await mergeMr(projectId, split.iid);
      record("Epic MR merged", true);
      taskMr = await waitFor(
        "task MR after epic split",
        async () => {
          const mrs = await listOpenedMrs(projectId);
          return mrs.find((mr) => mr.labels.includes("kit::task")) ?? null;
        },
        AGENT_WAIT_MS,
        { onTimeout: () => dumpRelayEvents(projectId) },
      );
      record(
        "Scaffolder/planner opened kit::task after epic",
        true,
        `!${taskMr.iid}`,
      );
      // Agent-opened: the relay dispatched the planner on `open` (no kick).
    }

    console.log("\n[8b] Waiting for kit-planner on the draft task…");
    await waitForAgent(projectId, taskMr.iid, "planner", taskMr.id);
    record("kit-planner worked on draft task", true);

    console.log("\n[8d] Approving kit::task plan → status::ready…");
    const taskLabels = await approveToReady(projectId, taskMr.iid);
    record(
      "Task MR approved to status::ready",
      taskLabels.includes(STATUS.ready) && !taskLabels.includes(STATUS.draft),
      taskLabels.join(","),
    );

    console.log("\n[9] Waiting for kit-developer → status::ready-for-review…");
    const afterDev = await waitForMrLabels(
      projectId,
      taskMr.iid,
      [STATUS.readyForReview],
      `developer ${STATUS.readyForReview} on !${taskMr.iid}`,
    );
    record(
      "kit-developer set status::ready-for-review",
      afterDev.includes(STATUS.readyForReview),
      afterDev.join(","),
    );
    await recordRigSessionIfConfigured(projectId, taskMr.iid, "developer", taskMr.id);

    console.log("\n[10] Waiting for kit-reviewer…");
    const afterReview = await waitForMrLabels(
      projectId,
      taskMr.iid,
      [STATUS.approved, STATUS.changesRequested],
      `reviewer resolution on !${taskMr.iid}`,
    );
    record(
      "kit-reviewer set approved or changes-requested",
      labelsIncludeAny(afterReview, [STATUS.approved, STATUS.changesRequested]),
      afterReview.join(","),
    );
    await recordRigSessionIfConfigured(projectId, taskMr.iid, "reviewer", taskMr.id);

    if (afterReview.includes(STATUS.approved)) {
      console.log("\n[11] Waiting for kit-tester…");
      const afterTest = await waitForMrLabels(
        projectId,
        taskMr.iid,
        [STATUS.deployApproved, STATUS.changesRequested],
        `tester resolution on !${taskMr.iid}`,
      );
      record(
        "kit-tester set deploy-approved or changes-requested",
        labelsIncludeAny(afterTest, [
          STATUS.deployApproved,
          STATUS.changesRequested,
        ]),
        afterTest.join(","),
      );
      await recordRigSessionIfConfigured(projectId, taskMr.iid, "tester", taskMr.id);
      if (afterTest.includes(STATUS.deployApproved)) {
        await mergeStep(projectId, taskMr);
      }
    } else {
      record(
        "kit-tester skipped (reviewer requested changes)",
        true,
        afterReview.join(","),
      );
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
          e instanceof Error ? e.message : String(e),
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
    // A skip is a reason, not a proof. Say so where the reader looks for green.
    console.log(
      `✓ checks ran, ${totals.skipped} skipped — a skip is not a proof`,
    );
    for (const c of checks.filter((c) => c.outcome === "skip")) {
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
