/**
 * Subscription store: one row per session + project + object + target.
 *
 * Two adapters behind one interface. Postgres when `FLUE_DATABASE_URL` /
 * `DATABASE_URL` is set (the same DSN the Flue ledger uses), otherwise a dev
 * JSON file under `.slopkit/flue/` — the directory `db.ts` uses for its SQLite
 * fallback, so the dev artifacts sit together.
 *
 * Every operation returns `{ ok: true, value } | { ok: false, reason }`. A
 * thrown driver error becomes `{ ok: false, reason }`; an unreachable store is
 * never treated as "no subscriptions".
 */
import { errorMessage } from "../errors.ts";
import { randomUUID } from "node:crypto";
import { mkdir, readFile, rename, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { Pool } from "pg";
import { subscriptionKey, type Subscription } from "./types.ts";

export type StoreResult<T> =
  | { ok: true; value: T }
  | { ok: false; reason: string };

type Key = Pick<
  Subscription,
  "ownerSession" | "projectId" | "object" | "mrIid" | "ref"
>;

export type SubscriptionStore = {
  add(sub: Subscription): Promise<StoreResult<{ created: boolean }>>;
  remove(key: Key): Promise<StoreResult<{ removed: number }>>;
  list(ownerSession: string): Promise<StoreResult<Subscription[]>>;
  listByProject(projectId: string): Promise<StoreResult<Subscription[]>>;
  removeAll(ownerSession: string): Promise<StoreResult<{ removed: number }>>;
};

/** Test seam for the Postgres adapter: build a client-like pool. */
export type PoolLike = {
  query: (
    sql: string,
    params: unknown[],
  ) => Promise<{ rows: Array<Record<string, unknown>>; rowCount?: number | null }>;
  end: () => Promise<void>;
};

export type PoolFactory = (dsn: string) => PoolLike;

export const DEFAULT_JSON_PATH = join(
  ".slopkit",
  "flue",
  "subscriptions.json",
);

const CREATE_TABLE = `
  CREATE TABLE IF NOT EXISTS operator_subscriptions (
    owner_session text NOT NULL,
    conversation_id text NOT NULL,
    project_id text NOT NULL,
    project_path text,
    object text NOT NULL,
    mr_iid integer NOT NULL DEFAULT 0,
    ref text NOT NULL DEFAULT '',
    created_at timestamptz NOT NULL DEFAULT now(),
    UNIQUE (owner_session, project_id, object, mr_iid, ref)
  )
`;

function message(err: unknown): string {
  return errorMessage(err);
}

function ok<T>(value: T): StoreResult<T> {
  return { ok: true, value };
}

function fail<T>(err: unknown): StoreResult<T> {
  return { ok: false, reason: message(err) };
}

/** Postgres row → Subscription, coercing the flat unique-key columns back. */
function fromRow(row: Record<string, unknown>): Subscription {
  const out: Subscription = {
    ownerSession: String(row.owner_session ?? ""),
    conversationId: String(row.conversation_id ?? ""),
    projectId: String(row.project_id ?? ""),
    object: String(row.object ?? "all") as Subscription["object"],
    createdAt: row.created_at == null
      ? new Date().toISOString()
      : new Date(row.created_at as string | number | Date).toISOString(),
  };
  if (row.project_path != null) out.projectPath = String(row.project_path);
  const mrIid = Number(row.mr_iid ?? 0);
  if (mrIid > 0) out.mrIid = mrIid;
  const ref = String(row.ref ?? "");
  if (ref !== "") out.ref = ref;
  return out;
}

function createPostgresStore(
  dsn: string,
  poolFactory: PoolFactory,
): SubscriptionStore {
  // One small pool per operation (max 2, like `db.ts`), closed before returning:
  // the store never holds a pool across a tool call.
  async function withPool<T>(
    fn: (pool: PoolLike) => Promise<T>,
  ): Promise<StoreResult<T>> {
    const pool = poolFactory(dsn);
    try {
      await pool.query(CREATE_TABLE, []);
      return ok(await fn(pool));
    } catch (err) {
      return fail<T>(err);
    } finally {
      try {
        await pool.end();
      } catch {
        // A failed end must not mask the operation's result.
      }
    }
  }

  return {
    add(sub) {
      return withPool(async (pool) => {
        const res = await pool.query(
          `INSERT INTO operator_subscriptions
             (owner_session, conversation_id, project_id, project_path, object, mr_iid, ref)
           VALUES ($1, $2, $3, $4, $5, $6, $7)
           ON CONFLICT DO NOTHING`,
          [
            sub.ownerSession,
            sub.conversationId,
            sub.projectId,
            sub.projectPath ?? null,
            sub.object,
            sub.mrIid ?? 0,
            sub.ref ?? "",
          ],
        );
        return { created: (res.rowCount ?? 0) > 0 };
      });
    },
    remove(key) {
      return withPool(async (pool) => {
        const res = await pool.query(
          `DELETE FROM operator_subscriptions
            WHERE owner_session = $1 AND project_id = $2 AND object = $3
              AND mr_iid = $4 AND ref = $5`,
          [
            key.ownerSession,
            key.projectId,
            key.object,
            key.mrIid ?? 0,
            key.ref ?? "",
          ],
        );
        return { removed: res.rowCount ?? 0 };
      });
    },
    list(ownerSession) {
      return withPool(async (pool) => {
        const res = await pool.query(
          `SELECT * FROM operator_subscriptions WHERE owner_session = $1
            ORDER BY created_at`,
          [ownerSession],
        );
        return res.rows.map(fromRow);
      });
    },
    listByProject(projectId) {
      return withPool(async (pool) => {
        const res = await pool.query(
          `SELECT * FROM operator_subscriptions WHERE project_id = $1
            ORDER BY created_at`,
          [projectId],
        );
        return res.rows.map(fromRow);
      });
    },
    removeAll(ownerSession) {
      return withPool(async (pool) => {
        const res = await pool.query(
          `DELETE FROM operator_subscriptions WHERE owner_session = $1`,
          [ownerSession],
        );
        return { removed: res.rowCount ?? 0 };
      });
    },
  };
}

function createJsonStore(path: string): SubscriptionStore {
  async function readAll(): Promise<Subscription[]> {
    let raw: string;
    try {
      raw = await readFile(path, "utf8");
    } catch (err) {
      if ((err as NodeJS.ErrnoException).code === "ENOENT") return [];
      throw err;
    }
    const parsed = JSON.parse(raw) as { subscriptions?: unknown };
    if (!Array.isArray(parsed.subscriptions)) {
      throw new Error(
        `${path}: expected a { "subscriptions": [...] } object`,
      );
    }
    return parsed.subscriptions as Subscription[];
  }

  /** Write through a temp file + rename so a crash cannot truncate the store. */
  async function writeAll(rows: Subscription[]): Promise<void> {
    await mkdir(dirname(path), { recursive: true });
    // A unique temp name per write: two overlapping writes in one process would
    // otherwise race on a pid-based name and lose a row to ENOENT.
    const tmp = `${path}.${randomUUID()}.tmp`;
    await writeFile(tmp, `${JSON.stringify({ subscriptions: rows }, null, 2)}\n`);
    await rename(tmp, path);
  }

  async function withRows<T>(
    fn: (rows: Subscription[]) => Promise<StoreResult<T>> | StoreResult<T>,
  ): Promise<StoreResult<T>> {
    try {
      return await fn(await readAll());
    } catch (err) {
      return fail<T>(err);
    }
  }

  return {
    add(sub) {
      return withRows(async (rows): Promise<StoreResult<{ created: boolean }>> => {
        const key = subscriptionKey(sub);
        if (rows.some((r) => subscriptionKey(r) === key)) {
          return ok({ created: false });
        }
        const row: Subscription = { ...sub };
        if (sub.mrIid === undefined) delete row.mrIid;
        if (sub.ref === undefined) delete row.ref;
        if (sub.projectPath === undefined) delete row.projectPath;
        rows.push(row);
        await writeAll(rows);
        return ok({ created: true });
      });
    },
    remove(key) {
      return withRows(async (rows) => {
        const wanted = subscriptionKey(key);
        const kept = rows.filter((r) => subscriptionKey(r) !== wanted);
        const removed = rows.length - kept.length;
        if (removed > 0) await writeAll(kept);
        return ok({ removed });
      });
    },
    list(ownerSession) {
      return withRows((rows) =>
        ok(rows.filter((r) => r.ownerSession === ownerSession))
      );
    },
    listByProject(projectId) {
      return withRows((rows) => ok(rows.filter((r) => r.projectId === projectId)));
    },
    removeAll(ownerSession) {
      return withRows(async (rows) => {
        const kept = rows.filter((r) => r.ownerSession !== ownerSession);
        const removed = rows.length - kept.length;
        if (removed > 0) await writeAll(kept);
        return ok({ removed });
      });
    },
  };
}

export function createSubscriptionStore(
  env: NodeJS.ProcessEnv = process.env,
  opts: { jsonPath?: string; poolFactory?: PoolFactory } = {},
): SubscriptionStore {
  const dsn = (env.FLUE_DATABASE_URL || env.DATABASE_URL || "").trim();
  if (dsn) {
    const factory: PoolFactory = opts.poolFactory ??
      ((connectionString) => {
        const pool = new Pool({ connectionString, max: 2 });
        return pool as unknown as PoolLike;
      });
    return createPostgresStore(dsn, factory);
  }
  return createJsonStore(opts.jsonPath ?? DEFAULT_JSON_PATH);
}
