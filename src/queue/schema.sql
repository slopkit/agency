-- kit_agent_jobs: durable agent worker queue (SKIP LOCKED claim).
-- Apply via ensureQueueSchema(client) on worker boot (e.g. KIT_QUEUE_MIGRATE=1)
-- or run this file in deploy. Statements are idempotent (IF NOT EXISTS).

CREATE TABLE IF NOT EXISTS kit_agent_jobs (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  project_id text NOT NULL,
  mr_iid int NOT NULL,
  mr_id bigint NOT NULL,
  role text NOT NULL,
  mode text NOT NULL DEFAULT 'agent',
  message text NOT NULL,
  reason text NOT NULL,
  cold_start_hint boolean NOT NULL DEFAULT false,
  status text NOT NULL DEFAULT 'queued', -- queued|running|done|failed
  worker_id text,
  error text,
  created_at timestamptz NOT NULL DEFAULT now(),
  started_at timestamptz,
  finished_at timestamptz
);

CREATE INDEX IF NOT EXISTS kit_agent_jobs_claim
  ON kit_agent_jobs (status, created_at)
  WHERE status = 'queued';

-- At most one running job per (project, MR, role) for worker serialization.
CREATE UNIQUE INDEX IF NOT EXISTS kit_agent_jobs_running_uniq
  ON kit_agent_jobs (project_id, mr_iid, role)
  WHERE status = 'running';
