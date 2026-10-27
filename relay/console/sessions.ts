/**
 * Console sessions: a raw id in an HttpOnly cookie, everything else in Postgres.
 *
 * The table is created on first use so a fresh database needs no migration step
 * in the deploy pipeline.
 */
import type { Pool } from "pg";
import {
  decrypt,
  encrypt,
  hashId,
  keyFromSecret,
  newSessionId,
} from "./crypto.ts";

export type ConsoleSession = {
  /** Raw id. Only ever placed in the cookie. */
  id: string;
  userId: number;
  username: string;
  accessToken: string;
  refreshToken?: string;
  accessExpiresAt: number;
};

export type NewSessionInput = {
  userId: number;
  username: string;
  accessToken: string;
  refreshToken?: string;
  accessExpiresAt: number;
};

export type RefreshedTokens = {
  accessToken: string;
  refreshToken?: string;
  accessExpiresAt: number;
};

export type SessionStore = {
  create(input: NewSessionInput): Promise<ConsoleSession>;
  get(rawId: string): Promise<ConsoleSession | null>;
  updateTokens(rawId: string, tokens: RefreshedTokens): Promise<void>;
  touch(rawId: string): Promise<void>;
  destroy(rawId: string): Promise<void>;
};

const CREATE_TABLE = `
create table if not exists kit_console_sessions (
  id_hash text primary key,
  gitlab_user_id integer not null,
  username text not null,
  access_token_enc text not null,
  refresh_token_enc text,
  access_expires_at bigint not null,
  created_at bigint not null,
  last_seen_at bigint not null
)`;

export function createPgSessionStore(
  pool: Pool,
  secret: string,
): SessionStore {
  const key = keyFromSecret(secret);
  let ready: Promise<void> | null = null;
  const ensure = () => {
    ready ||= pool.query(CREATE_TABLE).then(() => undefined);
    return ready;
  };

  return {
    async create(input) {
      await ensure();
      const id = newSessionId();
      const now = Date.now();
      await pool.query(
        `insert into kit_console_sessions
           (id_hash, gitlab_user_id, username, access_token_enc,
            refresh_token_enc, access_expires_at, created_at, last_seen_at)
         values ($1, $2, $3, $4, $5, $6, $7, $7)`,
        [
          hashId(id),
          input.userId,
          input.username,
          encrypt(key, input.accessToken),
          input.refreshToken ? encrypt(key, input.refreshToken) : null,
          input.accessExpiresAt,
          now,
        ],
      );
      return { id, ...input };
    },

    async get(rawId) {
      await ensure();
      const { rows } = await pool.query(
        `select gitlab_user_id, username, access_token_enc, refresh_token_enc,
                access_expires_at
           from kit_console_sessions where id_hash = $1`,
        [hashId(rawId)],
      );
      const row = rows[0];
      if (!row) return null;
      return {
        id: rawId,
        userId: Number(row.gitlab_user_id),
        username: String(row.username),
        accessToken: decrypt(key, String(row.access_token_enc)),
        refreshToken: row.refresh_token_enc
          ? decrypt(key, String(row.refresh_token_enc))
          : undefined,
        accessExpiresAt: Number(row.access_expires_at),
      };
    },

    async updateTokens(rawId, tokens) {
      await ensure();
      await pool.query(
        `update kit_console_sessions
            set access_token_enc = $2, refresh_token_enc = $3,
                access_expires_at = $4, last_seen_at = $5
          where id_hash = $1`,
        [
          hashId(rawId),
          encrypt(key, tokens.accessToken),
          tokens.refreshToken ? encrypt(key, tokens.refreshToken) : null,
          tokens.accessExpiresAt,
          Date.now(),
        ],
      );
    },

    async touch(rawId) {
      await ensure();
      await pool.query(
        "update kit_console_sessions set last_seen_at = $2 where id_hash = $1",
        [hashId(rawId), Date.now()],
      );
    },

    async destroy(rawId) {
      await ensure();
      await pool.query("delete from kit_console_sessions where id_hash = $1", [
        hashId(rawId),
      ]);
    },
  };
}

/** Test double; keeps plaintext in memory and never touches the database. */
export function createMemorySessionStore(): SessionStore {
  const rows = new Map<string, ConsoleSession>();
  return {
    create(input) {
      const id = newSessionId();
      const session = { id, ...input };
      rows.set(hashId(id), session);
      return Promise.resolve(session);
    },
    get(rawId) {
      return Promise.resolve(rows.get(hashId(rawId)) ?? null);
    },
    updateTokens(rawId, tokens) {
      const found = rows.get(hashId(rawId));
      if (!found) return Promise.resolve();
      rows.set(hashId(rawId), {
        ...found,
        accessToken: tokens.accessToken,
        refreshToken: tokens.refreshToken ?? found.refreshToken,
        accessExpiresAt: tokens.accessExpiresAt,
      });
      return Promise.resolve();
    },
    touch() {
      return Promise.resolve();
    },
    destroy(rawId) {
      rows.delete(hashId(rawId));
      return Promise.resolve();
    },
  };
}

/**
 * Used when the console is not configured. Reads always miss, so every API
 * route answers 401: the surface fails closed instead of inventing a session.
 */
export function createNullSessionStore(): SessionStore {
  return {
    create() {
      return Promise.reject(new Error("console sessions are not configured"));
    },
    get() {
      return Promise.resolve(null);
    },
    updateTokens() {
      return Promise.resolve();
    },
    touch() {
      return Promise.resolve();
    },
    destroy() {
      return Promise.resolve();
    },
  };
}
