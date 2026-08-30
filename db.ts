/**
 * Flue persistence adapter.
 *
 * Prefer Postgres via FLUE_DATABASE_URL (or DATABASE_URL) for shared CI/agent
 * state across MR rounds. Fall back to a local SQLite file for offline/dev.
 */
import { postgres } from "@flue/postgres";
import { sqlite } from "@flue/runtime/node";
import type { PersistenceAdapter } from "@flue/runtime/adapter";
import { Pool } from "pg";

function createAdapter(): PersistenceAdapter {
  const connectionString = process.env.FLUE_DATABASE_URL ||
    process.env.DATABASE_URL;

  if (!connectionString) {
    return sqlite("./.slopkit/flue/run.db");
  }

  // CI / workers can run many Flue sessions at once; default Pool max (10) exhausts
  // small Postgres instances ("remaining connection slots are reserved for
  // roles with the SUPERUSER attribute"). One/two clients per job is enough.
  const max = Number(process.env.FLUE_PG_POOL_MAX || "2");
  const pool = new Pool({
    connectionString,
    max: Number.isFinite(max) && max > 0 ? max : 2,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 30_000,
  });
  return postgres({
    query: async (text, params) => (await pool.query(text, params)).rows,
    transaction: async (fn) => {
      const client = await pool.connect();
      try {
        await client.query("BEGIN");
        const result = await fn({
          query: async (text, params) =>
            (await client.query(text, params)).rows,
        });
        await client.query("COMMIT");
        return result;
      } catch (error) {
        await client.query("ROLLBACK");
        throw error;
      } finally {
        client.release();
      }
    },
    close: () => pool.end(),
  });
}

export default createAdapter();
