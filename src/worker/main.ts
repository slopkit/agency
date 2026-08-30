#!/usr/bin/env node
/**
 * Kit agent worker — claim queue jobs and run Flue inside devenv sandboxes.
 *
 * Env:
 *   FLUE_DATABASE_URL | DATABASE_URL — Postgres (kit_agent_jobs + Flue)
 *   KIT_WORKER_ID — unique worker id (default: hostname-pid)
 *   KIT_WORKER_POLL_MS — idle poll interval (default 5000)
 *   KIT_AGENT_IDLE_MS — sleep warm sandboxes after this idle (default 30m)
 *   KIT_QUEUE_MIGRATE=1 — apply kit_agent_jobs schema on boot
 *   KIT_AGENCY_ROOT — agency package root (agent files)
 *   KIT_AGENT_SANDBOX_ROOT — PVC root (default /var/lib/kit-agent)
 *   KIT_CLONE_URL / KIT_CLONE_BRANCH / GITLAB_TOKEN — optional ensureRepo override
 *   KIT_USE_DEVENV — prefer `devenv shell -- <agency>/.bin/flue` (default 1)
 *   GITLAB_TOKEN | KIT_TOKEN_<ROLE> — preflight + Flue GitLab auth
 *   CI_API_V4_URL | GITLAB_HOST — GitLab API for preflight / clone resolve
 *   KIT_MEMORY_GROUP / KIT_MEMORY_PROJECT — wiki refresh into sandbox wiki/
 */
import { hostname } from "node:os";
import { Pool } from "pg";
import { gatherPreflightFromGitLab } from "../agent-ci/preflight.ts";
import type { PreflightDecision } from "../agent-ci/preflight.ts";
import {
  claimNextJob,
  completeJob,
  ensureQueueSchema,
  failJob,
  type Job,
  type QueueDb,
} from "../queue/jobs.ts";
import type { EnsureRepoOptions } from "../sandbox/git.ts";
import { resolveJobClone } from "./clone.ts";
import { runFlue } from "./flue.ts";
import {
  createWarmEnv,
  runClaimedJob,
  sleepIdleSandboxes,
  type WarmEnv,
} from "./runner.ts";

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

function createDb(): QueueDb {
  const connectionString =
    process.env.FLUE_DATABASE_URL || process.env.DATABASE_URL;
  if (!connectionString) {
    throw new Error("FLUE_DATABASE_URL or DATABASE_URL required");
  }
  return new Pool({ connectionString });
}

function gitlabApiUrl(): string {
  return (
    process.env.CI_API_V4_URL ||
    `https://${process.env.GITLAB_HOST || "gitlab.techtailors.net"}/api/v4`
  );
}

async function defaultPreflight(job: Job): Promise<PreflightDecision> {
  const token =
    process.env[`KIT_TOKEN_${job.role.toUpperCase()}`] ||
    process.env.GITLAB_TOKEN ||
    process.env.GITLAB_GROUP_ACCESS_TOKEN ||
    "";
  const apiUrl = gitlabApiUrl();

  if (!token || !job.projectId || !job.mrIid) {
    return { skip: false, message: job.message, priorSuccessAt: null };
  }

  const decision = await gatherPreflightFromGitLab({
    env: {
      apiUrl,
      token,
      projectId: job.projectId,
      mrIid: job.mrIid,
    },
    role: job.role,
    baseMessage: job.message,
  });

  // Split modes ignore the refine-success latch.
  if (
    (job.mode === "split" || job.mode === "epic-split") &&
    decision.skip
  ) {
    return { skip: false, message: job.message, priorSuccessAt: null };
  }
  return decision;
}

export type ResolveCloneForJob = (
  job: Job,
) => Promise<EnsureRepoOptions | undefined>;

async function defaultResolveClone(
  job: Job,
  fetchFn: typeof fetch = fetch,
): Promise<EnsureRepoOptions | undefined> {
  const gitToken =
    process.env.GITLAB_TOKEN ||
    process.env.GITLAB_GROUP_ACCESS_TOKEN ||
    "";
  if (!gitToken) return undefined;

  const cloneUrlEnv = process.env.KIT_CLONE_URL?.trim();
  if (cloneUrlEnv) {
    return {
      cloneUrl: cloneUrlEnv,
      branch: process.env.KIT_CLONE_BRANCH?.trim() || "main",
      token: gitToken,
    };
  }

  if (job.mode === "wipe" || !job.projectId || !job.mrIid) return undefined;

  try {
    const resolved = await resolveJobClone({
      projectId: job.projectId,
      mrIid: job.mrIid,
      apiUrl: gitlabApiUrl(),
      token: gitToken,
      fetchFn,
    });
    return {
      cloneUrl: resolved.cloneUrl,
      branch: resolved.branch,
      token: gitToken,
    };
  } catch (err) {
    const text = err instanceof Error ? err.message : String(err);
    console.warn(`clone resolve failed (continuing without repo): ${text}`);
    return undefined;
  }
}

export async function workerLoop(opts: {
  db: QueueDb;
  workerId: string;
  pollMs: number;
  agencyRoot: string;
  sandboxBase?: string;
  idleMs?: number;
  warm?: WarmEnv;
  preflight?: (job: Job) => Promise<PreflightDecision>;
  resolveClone?: ResolveCloneForJob;
  shouldContinue?: () => boolean;
}): Promise<void> {
  const warm = opts.warm ?? createWarmEnv();
  const preflight = opts.preflight ?? defaultPreflight;
  const resolveClone = opts.resolveClone ??
    ((job: Job) => defaultResolveClone(job));
  const idleMs = opts.idleMs ??
    Number(process.env.KIT_AGENT_IDLE_MS || String(30 * 60 * 1000));

  while (opts.shouldContinue?.() ?? true) {
    const job = await claimNextJob(opts.db, opts.workerId);
    if (!job) {
      if (Number.isFinite(idleMs) && idleMs > 0) {
        const slept = sleepIdleSandboxes(warm, idleMs);
        if (slept.length > 0) {
          console.log(
            `kit-agent-worker: idle-slept ${slept.length} sandbox(es): ${
              slept.join(", ")
            }`,
          );
        }
      }
      await sleep(opts.pollMs);
      continue;
    }

    const roleToken =
      process.env[`KIT_TOKEN_${job.role.toUpperCase()}`] || "";
    const flueEnv = { ...process.env };
    if (roleToken) {
      flueEnv.GITLAB_TOKEN = roleToken;
    }

    const clone = await resolveClone(job);

    await runClaimedJob(job, {
      agencyRoot: opts.agencyRoot,
      sandboxBase: opts.sandboxBase,
      clone,
      warm,
      completeJob: (id) => completeJob(opts.db, id),
      failJob: (id, error) => failJob(opts.db, id, error),
      preflight,
      runFlue,
      flueEnv,
    });
  }
}

async function main(): Promise<void> {
  const agencyRoot = process.env.KIT_AGENCY_ROOT;
  if (!agencyRoot) throw new Error("KIT_AGENCY_ROOT required");

  const db = createDb();
  if (process.env.KIT_QUEUE_MIGRATE === "1") {
    await ensureQueueSchema(db);
    console.log("kit-agent-worker: queue schema ensured");
  }

  const workerId =
    process.env.KIT_WORKER_ID || `${hostname()}-${process.pid}`;
  const pollMs = Number(process.env.KIT_WORKER_POLL_MS || "5000");
  const sandboxBase = process.env.KIT_AGENT_SANDBOX_ROOT;
  const idleMs = Number(
    process.env.KIT_AGENT_IDLE_MS || String(30 * 60 * 1000),
  );

  console.log(
    `kit-agent-worker: id=${workerId} pollMs=${pollMs} idleMs=${idleMs} sandbox=${sandboxBase ?? "(default)"}`,
  );

  await workerLoop({
    db,
    workerId,
    pollMs: Number.isFinite(pollMs) && pollMs > 0 ? pollMs : 5000,
    agencyRoot,
    sandboxBase,
    idleMs: Number.isFinite(idleMs) && idleMs > 0 ? idleMs : 30 * 60 * 1000,
  });
}

const isMain = process.argv[1]?.endsWith("main.ts") ||
  process.argv[1]?.endsWith("worker/main.ts");

if (isMain) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
