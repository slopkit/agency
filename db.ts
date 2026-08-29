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

  const pool = new Pool({ connectionString });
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
