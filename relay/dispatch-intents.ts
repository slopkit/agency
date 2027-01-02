/**
 * The relay's record of the wakes it has taken and not yet finished.
 *
 * The webhook route acks before it dispatches (preflight, clone and the Rig
 * trigger outlive GitLab's ~10 s timeout), so once the hook has its 204 the
 * wake lives only in this process. A deploy that replaced the pod mid-dispatch
 * used to take it along: no `relay_event` row, no note, no session, and the MR
 * sat until a person noticed (rig!282 for 17 h). This table is written before
 * the dispatch starts and finished when it settles, so a relay that starts
 * after one that died can send what the dead one never finished.
 *
 * A row belongs to the process that wrote it (`owner`). Recovery claims only
 * rows of another process, each once (`resumed_at`), and sends them through
 * the ordinary dispatch path, so the preflight still decides whether the wake
 * is still wanted.
 *
 * The stored payload is the webhook body the forge sent. It carries no
 * credential: GitLab's token and GitHub's signature are headers, and the
 * dispatch's forge token is read from the handler's env again on resume.
 *
 * The table is created on first use, like `relay_event`.
 */
import { randomUUID } from "node:crypto";
import { hostname } from "node:os";
import { Pool } from "pg";

/** A wake the relay took: enough to send it again through the same handler. */
export type DispatchIntent = {
  id: string;
  /** ISO time the wake was taken. */
  at: string;
  /** The process that took it. */
  owner: string;
  /** Which handler took it: `""` for the env tenant, else the connection key. */
  handler: string;
  onGitHub: boolean;
  /** `x-gitlab-event` or `x-github-event`, as delivered. */
  gitlabEvent: string;
  payload: Record<string, unknown>;
  subscriptionLine?: string;
};

export type DispatchIntentInput = Omit<DispatchIntent, "id" | "at" | "owner">;

export type DispatchIntents = {
  /** Record a wake before its dispatch; resolves to the row's id. */
  begin(input: DispatchIntentInput): Promise<string>;
  /** The dispatch settled: triggered, skipped, ignored or failed with a note. */
  finish(id: string, outcome: string): Promise<void>;
  /**
   * Claim every unfinished, unclaimed row of another process that is older
   * than `minAgeMs` and younger than `maxAgeMs`. A claimed row is never
   * claimed again, so a wake is resent at most once.
   */
  claimUnfinished(opts: { minAgeMs: number; maxAgeMs: number }): Promise<DispatchIntent[]>;
};

/** One id per process: a restarted container is a new owner. */
export const PROCESS_OWNER = `${hostname()}:${process.pid}:${randomUUID().slice(0, 8)}`;

/** Finished rows explain a week of restarts and are small enough to sweep. */
const RETENTION = "7 days";

const CREATE_TABLE = `
create table if not exists relay_dispatch_intent (
  id text primary key,
  at timestamptz not null,
  owner text not null,
  handler text not null,
  on_github boolean not null,
  gitlab_event text not null,
  payload jsonb not null,
  subscription_line text,
  finished_at timestamptz,
  outcome text,
  resumed_at timestamptz
);
create index if not exists relay_dispatch_intent_open
  on relay_dispatch_intent (at) where finished_at is null and resumed_at is null`;

type Row = {
  id: string;
  at: Date | string;
  owner: string;
  handler: string;
  on_github: boolean;
  gitlab_event: string;
  payload: Record<string, unknown>;
  subscription_line: string | null;
};

function toIntent(row: Row): DispatchIntent {
  return {
    id: row.id,
    at: new Date(row.at).toISOString(),
    owner: row.owner,
    handler: row.handler,
    onGitHub: row.on_github,
    gitlabEvent: row.gitlab_event,
    payload: row.payload,
    ...(row.subscription_line != null ? { subscriptionLine: row.subscription_line } : {}),
  };
}

export function createDispatchIntents(
  pool: Pool,
  owner: string = PROCESS_OWNER,
): DispatchIntents {
  let ready: Promise<void> | null = null;
  const ensure = () => {
    // A database that was down at the first wake is asked again at the next.
    ready ||= pool.query(CREATE_TABLE).then(() => undefined, (error: unknown) => {
      ready = null;
      throw error;
    });
    return ready;
  };
  return {
    async begin(input) {
      await ensure();
      const id = randomUUID();
      await pool.query(
        `insert into relay_dispatch_intent
           (id, at, owner, handler, on_github, gitlab_event, payload, subscription_line)
         values ($1, now(), $2, $3, $4, $5, $6, $7)`,
        [
          id,
          owner,
          input.handler,
          input.onGitHub,
          input.gitlabEvent,
          JSON.stringify(input.payload),
          input.subscriptionLine ?? null,
        ],
      );
      pool.query(
        `delete from relay_dispatch_intent where at < now() - interval '${RETENTION}'`,
      ).catch(() => {});
      return id;
    },

    async finish(id, outcome) {
      await ensure();
      await pool.query(
        `update relay_dispatch_intent set finished_at = now(), outcome = $2
          where id = $1 and finished_at is null`,
        [id, outcome.slice(0, 500)],
      );
    },

    async claimUnfinished({ minAgeMs, maxAgeMs }) {
      await ensure();
      const { rows } = await pool.query<Row>(
        `update relay_dispatch_intent set resumed_at = now()
          where id in (
            select id from relay_dispatch_intent
             where finished_at is null and resumed_at is null and owner <> $1
               and at < now() - make_interval(secs => $2)
               and at > now() - make_interval(secs => $3)
             for update skip locked)
          returning id, at, owner, handler, on_github, gitlab_event, payload,
                    subscription_line`,
        [owner, minAgeMs / 1000, maxAgeMs / 1000],
      );
      return rows.map(toIntent).sort((a, b) => a.at.localeCompare(b.at));
    },
  };
}

/** A row of the in-memory store, shared between two "processes" in tests. */
export type MemoryIntentRow = DispatchIntent & {
  finishedAt?: string;
  outcome?: string;
  resumedAt?: string;
};

/** The same contract without a database, for tests. */
export function createMemoryDispatchIntents(opts: {
  owner: string;
  rows?: MemoryIntentRow[];
  now?: () => number;
}): DispatchIntents & { rows: MemoryIntentRow[] } {
  const rows = opts.rows ?? [];
  const now = opts.now ?? Date.now;
  let seq = 0;
  return {
    rows,
    begin(input) {
      seq += 1;
      const id = `${opts.owner}-${seq}`;
      rows.push({ ...input, id, at: new Date(now()).toISOString(), owner: opts.owner });
      return Promise.resolve(id);
    },
    finish(id, outcome) {
      const row = rows.find((r) => r.id === id);
      if (row && !row.finishedAt) {
        row.finishedAt = new Date(now()).toISOString();
        row.outcome = outcome;
      }
      return Promise.resolve();
    },
    claimUnfinished({ minAgeMs, maxAgeMs }) {
      const at = now();
      const claimed = rows.filter((row) => {
        const age = at - Date.parse(row.at);
        return !row.finishedAt && !row.resumedAt && row.owner !== opts.owner &&
          age > minAgeMs && age < maxAgeMs;
      });
      for (const row of claimed) row.resumedAt = new Date(at).toISOString();
      return Promise.resolve(
        claimed.map(({ finishedAt: _f, outcome: _o, resumedAt: _r, ...intent }) => intent),
      );
    },
  };
}

let shared: { dsn: string; intents: DispatchIntents } | null = null;

/**
 * The process's store, or null without a database. One per DSN, so every
 * connection handler writes through the same two connections instead of a
 * pool each. Two is part of the relay's Postgres budget, beside the event
 * log's two (see `eventLogFromEnv`).
 */
export function dispatchIntentsFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): DispatchIntents | null {
  const dsn = (env.FLUE_DATABASE_URL || env.DATABASE_URL || "").trim();
  if (!dsn) return null;
  if (shared?.dsn !== dsn) {
    shared = {
      dsn,
      intents: createDispatchIntents(
        new Pool({ connectionString: dsn, max: 2, connectionTimeoutMillis: 5_000 }),
      ),
    };
  }
  return shared.intents;
}
