/**
 * The console session store, built once from the environment.
 *
 * Uses the same Postgres instance the relay already reads (FLUE_DATABASE_URL):
 * `postgres.enable` and `storage.enable` stay false in deploy.nix, and the
 * table is created on first use.
 */
import { Pool } from "pg";
import {
  createNullSessionStore,
  createPgSessionStore,
  type SessionStore,
} from "./sessions.ts";

let cached: SessionStore | null = null;

export function sessionStoreFromEnv(env: NodeJS.ProcessEnv): SessionStore {
  if (cached) return cached;
  const dsn = (env.FLUE_DATABASE_URL || env.DATABASE_URL || "").trim();
  const secret = (env.KIT_CONSOLE_SECRET || "").trim();
  if (!dsn || !secret) {
    cached = createNullSessionStore();
    return cached;
  }
  const pool = new Pool({
    connectionString: dsn,
    max: Number(env.FLUE_PG_POOL_MAX || "2") || 2,
    idleTimeoutMillis: 10_000,
    connectionTimeoutMillis: 30_000,
  });
  cached = createPgSessionStore(pool, secret);
  return cached;
}

/** Test seam: drop the singleton so a new environment builds a new store. */
export function resetSessionStore(): void {
  cached = null;
}
