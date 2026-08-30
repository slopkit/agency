import { readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

/** Minimal pg Client/Pool surface used by the queue. */
export type QueueDb = {
  query: (
    text: string,
    params?: unknown[],
  ) => Promise<{ rows: Record<string, unknown>[]; rowCount: number | null }>;
};

export type JobMode = "agent" | "split" | "epic-split" | "wipe";

export type JobStatus = "queued" | "running" | "done" | "failed";

export type EnqueueJobInput = {
  projectId: string;
  mrIid: number;
  mrId: number;
  role: string;
  message: string;
  reason: string;
  mode?: JobMode;
  coldStartHint?: boolean;
};

export type Job = {
  id: string;
  projectId: string;
  mrIid: number;
  mrId: number;
  role: string;
  mode: JobMode;
  message: string;
  reason: string;
  coldStartHint: boolean;
  status: JobStatus;
  workerId: string | null;
  error: string | null;
  createdAt: Date;
  startedAt: Date | null;
  finishedAt: Date | null;
};

const schemaSql = readFileSync(
  join(dirname(fileURLToPath(import.meta.url)), "schema.sql"),
  "utf8",
);

/**
 * Apply kit_agent_jobs schema idempotently.
 * Call on worker boot when KIT_QUEUE_MIGRATE=1, or run schema.sql in deploy.
 */
export async function ensureQueueSchema(db: QueueDb): Promise<void> {
  await db.query(schemaSql);
}

export async function enqueueJob(
  db: QueueDb,
  job: EnqueueJobInput,
): Promise<{ id: string }> {
  const mode = job.mode ?? "agent";
  const coldStartHint = job.coldStartHint ?? false;
  const result = await db.query(
    `INSERT INTO kit_agent_jobs (
       project_id, mr_iid, mr_id, role, mode, message, reason, cold_start_hint
     ) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)
     RETURNING id`,
    [
      job.projectId,
      job.mrIid,
      job.mrId,
      job.role,
      mode,
      job.message,
      job.reason,
      coldStartHint,
    ],
  );
  const id = result.rows[0]?.id;
  if (typeof id !== "string") {
    throw new Error("enqueueJob: INSERT did not return id");
  }
  return { id };
}

export async function claimNextJob(
  db: QueueDb,
  workerId: string,
): Promise<Job | null> {
  const result = await db.query(
    `WITH picked AS (
       SELECT j.id
       FROM kit_agent_jobs j
       WHERE j.status = 'queued'
         AND NOT EXISTS (
           SELECT 1
           FROM kit_agent_jobs r
           WHERE r.project_id = j.project_id
             AND r.mr_iid = j.mr_iid
             AND r.role = j.role
             AND r.status = 'running'
         )
       ORDER BY j.created_at ASC
       FOR UPDATE SKIP LOCKED
       LIMIT 1
     )
     UPDATE kit_agent_jobs j
     SET status = 'running',
         worker_id = $1,
         started_at = now()
     FROM picked
     WHERE j.id = picked.id
     RETURNING j.*`,
    [workerId],
  );
  const row = result.rows[0];
  if (!row) return null;
  return rowToJob(row);
}

export async function completeJob(db: QueueDb, id: string): Promise<void> {
  await db.query(
    `UPDATE kit_agent_jobs
     SET status = 'done', finished_at = now(), error = NULL
     WHERE id = $1`,
    [id],
  );
}

export async function failJob(
  db: QueueDb,
  id: string,
  error: string,
): Promise<void> {
  await db.query(
    `UPDATE kit_agent_jobs
     SET status = 'failed', finished_at = now(), error = $2
     WHERE id = $1`,
    [id, error],
  );
}

function rowToJob(row: Record<string, unknown>): Job {
  return {
    id: String(row.id),
    projectId: String(row.project_id),
    mrIid: Number(row.mr_iid),
    mrId: Number(row.mr_id),
    role: String(row.role),
    mode: row.mode as JobMode,
    message: String(row.message),
    reason: String(row.reason),
    coldStartHint: Boolean(row.cold_start_hint),
    status: row.status as JobStatus,
    workerId: row.worker_id == null ? null : String(row.worker_id),
    error: row.error == null ? null : String(row.error),
    createdAt: row.created_at as Date,
    startedAt: (row.started_at as Date | null) ?? null,
    finishedAt: (row.finished_at as Date | null) ?? null,
  };
}
