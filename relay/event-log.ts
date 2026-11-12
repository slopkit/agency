/**
 * The relay's event ring, on disk instead of in the process.
 *
 * The in-memory ring in `observability.ts` clears on every deploy, and the
 * relay deploys itself — so "what did the relay do at 03:00" was answered by a
 * pod that no longer exists. This table is the same rows, written on the way in
 * and read back by `/debug`, `/api/state` and `/api/events`.
 *
 * The table is created on first use so a fresh database needs no migration
 * step, exactly like `console/sessions.ts`.
 */
import { Pool } from "pg";
import type { RelayEvent } from "./observability.ts";

export type RelayEventLog = {
  append(row: RelayEvent): Promise<void>;
  recent(limit: number): Promise<RelayEvent[]>;
};

const CREATE_TABLE = `
create table if not exists relay_event (
  at timestamptz not null,
  kind text not null,
  project_id text,
  mr_iid int,
  role text,
  action text,
  reason text,
  session_name text,
  ok boolean,
  detail text
);
create index if not exists relay_event_at on relay_event (at desc);
alter table relay_event add column if not exists reason text`;

const INSERT = `
insert into relay_event
  (at, kind, project_id, mr_iid, role, action, reason, session_name, ok, detail)
values ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`;

/** Thirty days is enough to explain a nightly run, and small enough to sweep. */
const PRUNE = "delete from relay_event where at < now() - interval '30 days'";

type Row = {
  at: Date | string;
  kind: string;
  project_id: string | null;
  mr_iid: number | null;
  role: string | null;
  action: string | null;
  reason: string | null;
  session_name: string | null;
  ok: boolean | null;
  detail: string | null;
};

function toEvent(row: Row): RelayEvent {
  const event: RelayEvent = {
    at: new Date(row.at).toISOString(),
    kind: row.kind,
  };
  if (row.project_id != null) event.projectId = row.project_id;
  if (row.mr_iid != null) event.mrIid = Number(row.mr_iid);
  if (row.role != null) event.role = row.role;
  if (row.action != null) event.action = row.action;
  if (row.reason != null) event.reason = row.reason;
  if (row.session_name != null) event.sessionName = row.session_name;
  if (row.ok != null) event.ok = row.ok;
  if (row.detail != null) event.detail = row.detail;
  return event;
}

export function createEventLog(pool: Pool): RelayEventLog {
  let ready: Promise<void> | null = null;
  const ensure = () => {
    ready ||= pool.query(CREATE_TABLE).then(() => undefined);
    return ready;
  };

  return {
    async append(event) {
      await ensure();
      await pool.query(INSERT, [
        event.at,
        event.kind,
        event.projectId ?? null,
        event.mrIid ?? null,
        event.role ?? null,
        event.action ?? null,
        event.reason ?? null,
        event.sessionName ?? null,
        event.ok ?? null,
        event.detail ?? null,
      ]);
      // Retention rides the writer: no cron, no migration step. Not awaited —
      // a slow sweep must not hold up the webhook that just answered.
      pool.query(PRUNE).catch(() => {});
    },

    async recent(limit) {
      await ensure();
      const { rows } = await pool.query<Row>(
        `select at, kind, project_id, mr_iid, role, action, reason,
                session_name, ok, detail
           from relay_event
          order by at desc
          limit $1`,
        [Math.max(1, Math.min(Math.trunc(limit), 1000))],
      );
      return rows.map(toEvent);
    },
  };
}

/**
 * A dedicated pool, not `dispatch.ts`'s private `relayPool`.
 *
 * The transcript detector holds that pool for its own reads; handing a
 * fire-and-forget writer on every webhook the same two connections would let a
 * logging burst starve the silent-wake detector. Two connections with a short
 * connect timeout mean a database that is down costs one logged line, not a
 * pending ack: a saturated pool fails the append instead of queueing it.
 *
 * Two is part of the relay's Postgres budget (~8 per pod across the three
 * pools), so it is not a knob: `FLUE_PG_POOL_MAX` sizes the console store, and
 * raising this one is a decision about the database, not a tuning tweak.
 */
export function eventLogFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): RelayEventLog | null {
  const dsn = (env.FLUE_DATABASE_URL || env.DATABASE_URL || "").trim();
  if (!dsn) return null;
  return createEventLog(
    new Pool({ connectionString: dsn, max: 2, connectionTimeoutMillis: 5_000 }),
  );
}
