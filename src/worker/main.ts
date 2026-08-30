#!/usr/bin/env node
/**
 * Kit agent worker — claim queue jobs and run Flue inside devenv sandboxes.
 *
 * Env:
 *   FLUE_DATABASE_URL | DATABASE_URL — Postgres (kit_agent_jobs + Flue)
 *   KIT_WORKER_ID — unique worker id (default: hostname-pid)
 *   KIT_WORKER_POLL_MS — idle poll interval (default 5000)
 *   KIT_QUEUE_MIGRATE=1 — apply kit_agent_jobs schema on boot
 *   KIT_AGENCY_ROOT — agency package root (agent files)
 *   KIT_AGENT_SANDBOX_ROOT — PVC root (default /var/lib/kit-agent)
 *   KIT_CLONE_URL / KIT_CLONE_BRANCH / GITLAB_TOKEN — optional ensureRepo
 *   GITLAB_TOKEN | KIT_TOKEN_<ROLE> — preflight + Flue GitLab auth
 *   CI_API_V4_URL | GITLAB_HOST — GitLab API for preflight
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
import { runFlue } from "./flue.ts";
import { createWarmEnv, runClaimedJob } from "./runner.ts";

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

async function defaultPreflight(job: Job): Promise<PreflightDecision> {
  const token =
    process.env[`KIT_TOKEN_${job.role.toUpperCase()}`] ||
    process.env.GITLAB_TOKEN ||
    process.env.GITLAB_GROUP_ACCESS_TOKEN ||
    "";
  const apiUrl =
    process.env.CI_API_V4_URL ||
    `https://${process.env.GITLAB_HOST || "gitlab.techtailors.net"}/api/v4`;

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

  // Split modes ignore the refine-success latch (same as CI agent-run).
  if (
    (job.mode === "split" || job.mode === "epic-split") &&
    decision.skip
  ) {
    return { skip: false, message: job.message, priorSuccessAt: null };
  }
  return decision;
}

export async function workerLoop(opts: {
  db: QueueDb;
  workerId: string;
  pollMs: number;
  agencyRoot: string;
  sandboxBase?: string;
  warm?: ReturnType<typeof createWarmEnv>;
  preflight?: (job: Job) => Promise<PreflightDecision>;
  shouldContinue?: () => boolean;
}): Promise<void> {
  const warm = opts.warm ?? createWarmEnv();
  const preflight = opts.preflight ?? defaultPreflight;
  const cloneUrl = process.env.KIT_CLONE_URL?.trim();
  const cloneBranch = process.env.KIT_CLONE_BRANCH?.trim() || "main";
  const gitToken =
    process.env.GITLAB_TOKEN ||
    process.env.GITLAB_GROUP_ACCESS_TOKEN ||
    "";

  while (opts.shouldContinue?.() ?? true) {
    const job = await claimNextJob(opts.db, opts.workerId);
    if (!job) {
      await sleep(opts.pollMs);
      continue;
    }

    const roleToken =
      process.env[`KIT_TOKEN_${job.role.toUpperCase()}`] || "";
    const flueEnv = { ...process.env };
    if (roleToken) {
      flueEnv.GITLAB_TOKEN = roleToken;
    }

    await runClaimedJob(job, {
      agencyRoot: opts.agencyRoot,
      sandboxBase: opts.sandboxBase,
      clone: cloneUrl && gitToken
        ? { cloneUrl, branch: cloneBranch, token: gitToken }
        : undefined,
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

  console.log(
    `kit-agent-worker: id=${workerId} pollMs=${pollMs} sandbox=${sandboxBase ?? "(default)"}`,
  );

  await workerLoop({
    db,
    workerId,
    pollMs: Number.isFinite(pollMs) && pollMs > 0 ? pollMs : 5000,
    agencyRoot,
    sandboxBase,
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
