/**
 * One run per project, job and day, across every relay pod.
 *
 * A pod claims a run by inserting its row; the primary key turns a second
 * pod's insert into a no-op, so two pods ticking at once still start one
 * session. The outcome is written back for `/debug` and the doctor.
 */
import type { Queryable } from "../tenants/store.ts";

const CREATE_TABLE = `
create table if not exists agency_daily_run (
  connection_id text not null,
  project_id text not null,
  job text not null,
  day date not null,
  claimed_at timestamptz not null default now(),
  finished_at timestamptz,
  ok boolean,
  detail text,
  primary key (connection_id, project_id, job, day)
)`;

export type DailyRunKey = {
  connectionId: string;
  projectId: string;
  job: string;
  day: string;
};

export type DailyRunClaims = {
  /** True when this caller owns the run; false when another already does. */
  claim(key: DailyRunKey): Promise<boolean>;
  finish(key: DailyRunKey, outcome: { ok: boolean; detail: string }): Promise<void>;
};

export function createDailyRunClaims(db: Queryable): DailyRunClaims {
  let ready: Promise<void> | null = null;
  const ensure = () => {
    ready ||= db.query(CREATE_TABLE).then(() => undefined, (error: unknown) => {
      ready = null;
      throw error;
    });
    return ready;
  };
  const params = (key: DailyRunKey) =>
    [key.connectionId, key.projectId, key.job, key.day];
  return {
    async claim(key) {
      await ensure();
      const { rows } = await db.query(
        `insert into agency_daily_run (connection_id, project_id, job, day)
         values ($1, $2, $3, $4)
         on conflict do nothing
         returning job`,
        params(key),
      );
      return rows.length > 0;
    },
    async finish(key, outcome) {
      await ensure();
      await db.query(
        `update agency_daily_run set finished_at = now(), ok = $5, detail = $6
          where connection_id = $1 and project_id = $2 and job = $3 and day = $4`,
        [...params(key), outcome.ok, outcome.detail.slice(0, 2000)],
      );
    },
  };
}
