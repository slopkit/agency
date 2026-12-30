#!/usr/bin/env node
/**
 * Move the hosted relay's tenants from login ids (`gh-<login>`) to account
 * ids (`gh-<account id>`), and give waitlist rows their account id. Run it
 * with the hosted relay scaled to 0, before deploying the relay that keys on
 * ids: that relay finds no `gh-<login>` tenant, and admits no row or invite
 * without an id. See `docs/ops/post-incident-rotation.md` in rig.
 *
 *   node --experimental-strip-types scripts/migrate-hosted-tenants.ts            dry run (the default)
 *   node --experimental-strip-types scripts/migrate-hosted-tenants.ts --write    do it
 *   … --map gh-<login>=<installation id>   pick the installation of a skipped tenant
 *
 * The dry run reads in a read-only transaction and changes nothing: no table,
 * column or row (it mints a short-lived installation token per candidate to
 * ask GitHub when the account was made). `--write` adds the two columns the
 * migration fills and its journal table, nothing the running relay depends
 * on, then moves each tenant: see `src/tenants/migrate-hosted.ts`. A run that
 * stops part way is run again and finishes from the journal.
 *
 * Exit 0 when nothing is left to do or skip, 1 when something was skipped, 2
 * on an error.
 *
 * Env: FLUE_DATABASE_URL (or DATABASE_URL); the App's settings the relay has
 * (`KIT_GITHUB_APP_ID`, `KIT_GITHUB_APP_SLUG`, `KIT_GITHUB_APP_KEY_REF`,
 * `KIT_GITHUB_APP_WEBHOOK_SECRET_REF`, `GITHUB_API_URL`); `KIT_HOSTED_RUNTIMES`;
 * BAO_ADDR and BAO_TOKEN with read and write on `secret/data/tenant/…`,
 * delete on `secret/metadata/tenant/…`, and read on the runtimes' admin tokens.
 */
import { Pool } from "pg";
import { errorMessage } from "../src/errors.ts";
import type { FetchImpl } from "../src/util/fetch.ts";
import { appJwt, mintInstallationToken, type GitHubAppCredentials } from "../src/github/app-auth.ts";
import { githubPages, githubRequest } from "../src/github/http.ts";
import {
  deleteRigToken,
  listRigTokens,
  type RigAdminCall,
  type RigTokenView,
} from "../src/runtime/rig-admin.ts";
import { hostedAppFromEnv, hostedRuntimesFromEnv, type HostedApp } from "../src/tenants/hosted.ts";
import {
  accountsToLookUp,
  applyMigration,
  describePlan,
  planChanges,
  planMigration,
  type AccountFacts,
  type Installation,
  type JournalEntry,
  type LegacyInvite,
  type LegacyWaitlistRow,
  type SignIn,
} from "../src/tenants/migrate-hosted.ts";
import { resolveEnvRefs, secretStoreFromEnv, type SecretStore } from "../src/tenants/secrets.ts";
import { createTenantStore, MIGRATION_COLUMNS, type Queryable } from "../src/tenants/store.ts";
import type { Tenant } from "../src/tenants/types.ts";

const USAGE = "usage: migrate-hosted-tenants.ts [--write] [--map gh-<login>=<installation id> …] [--forget gh-<login> …]";

export type Args = { write: boolean; map: Map<string, number>; forget?: Set<string> };

export function parseArgs(argv: string[]): Args {
  const map = new Map<string, number>();
  const forget = new Set<string>();
  let write = false;
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i]!;
    if (arg === "--write") {
      write = true;
    } else if (arg === "--map") {
      const match = /^(gh-[a-z0-9][a-z0-9-]*)=([1-9][0-9]*)$/.exec(argv[++i] ?? "");
      if (!match) throw new Error(`--map takes gh-<login>=<installation id>\n${USAGE}`);
      map.set(match[1]!, Number(match[2]));
    } else if (arg === "--forget") {
      const id = argv[++i] ?? "";
      if (!/^gh-[a-z0-9][a-z0-9-]*$/.test(id)) throw new Error(`--forget takes gh-<login>\n${USAGE}`);
      forget.add(id);
    } else {
      throw new Error(`unknown argument ${arg}\n${USAGE}`);
    }
  }
  return { write, map, ...(forget.size ? { forget } : {}) };
}

/** Every installation of the App, page by page, with its JWT. */
export async function appInstallations(
  apiUrl: string,
  jwt: string,
  fetchFn: typeof fetch = fetch,
): Promise<Installation[]> {
  const pages = await githubPages<Installation>({ apiUrl, token: jwt, fetchFn }, "/app/installations");
  return pages
    .filter((i) => Number.isSafeInteger(i.id) && Number.isSafeInteger(i.account?.id) && typeof i.account?.login === "string")
    .map((i) => ({
      id: i.id,
      account: { id: i.account.id, login: i.account.login, ...(i.account.type ? { type: i.account.type } : {}) },
      created_at: i.created_at,
    }));
}

/**
 * When each installation's account was made, asked by account id with a
 * token of that installation. An account GitHub does not answer for is left
 * out, which skips its tenant.
 */
export async function accountFacts(
  apiUrl: string,
  app: GitHubAppCredentials,
  installations: Installation[],
  fetchFn: typeof fetch = fetch,
): Promise<Map<number, AccountFacts>> {
  const facts = new Map<number, AccountFacts>();
  for (const installation of installations) {
    try {
      const { token } = await mintInstallationToken({ apiUrl, fetchFn }, app, installation.id);
      const path = installation.account.type === "Organization"
        ? `/organizations/${installation.account.id}`
        : `/user/${installation.account.id}`;
      const body = await githubRequest<{ id?: number; created_at?: string }>({ apiUrl, token, fetchFn }, { path });
      if (body.id === installation.account.id && typeof body.created_at === "string") {
        facts.set(installation.account.id, { createdAt: body.created_at });
      }
    } catch (error) {
      console.error(`account ${installation.account.id}: ${errorMessage(error)}`);
    }
  }
  return facts;
}

/** Revoke tokens by label or id on every SlopKit runtime. */
export function runtimeRevoker(env: NodeJS.ProcessEnv, secrets: SecretStore, fetchFn: FetchImpl = fetch) {
  return async (labels: string[], ids: string[]): Promise<string[]> => {
    const revoked: string[] = [];
    for (const runtime of hostedRuntimesFromEnv(env)) {
      const admin = await secrets.get(runtime.tokenRef);
      if (!admin) throw new Error(`${runtime.name}: ${runtime.tokenRef} is unset`);
      const call: RigAdminCall = {
        baseUrl: runtime.url.replace(/\/+$/, ""),
        bearer: admin,
        fetchFn,
      };
      let tokens: RigTokenView[];
      try {
        tokens = await listRigTokens(call);
      } catch (error) {
        throw new Error(`${runtime.name}: ${errorMessage(error)}`);
      }
      for (const t of tokens) {
        if (t.revoked || !(labels.includes(t.label) || ids.includes(t.id))) continue;
        try {
          await deleteRigToken(call, t.id, { allowMissing: true });
        } catch (error) {
          throw new Error(`${runtime.name}: revoke ${t.id}: ${errorMessage(error)}`);
        }
        revoked.push(`${runtime.name}:${t.id}`);
      }
    }
    return revoked;
  };
}

/** The journal of moves a run started; see `applyMigration`. */
export const JOURNAL_TABLE = `
create table if not exists agency_hosted_migration (
  legacy_id text primary key,
  tenant_id text not null,
  installation_id bigint not null,
  started_at timestamptz not null default now()
);
alter table agency_hosted_migration add column if not exists target_written boolean not null default false`;

export type State = {
  tenants: Tenant[];
  waitlist: LegacyWaitlistRow[];
  invites: LegacyInvite[];
  signIns: SignIn[];
  journal: JournalEntry[];
};

/**
 * Everything the plan needs, read with selects only: which tables and
 * columns exist is asked of `information_schema`, so a schema from before
 * account ids (or a missing table) is read as it is, not created.
 */
export async function readState(db: Queryable): Promise<State> {
  const { rows } = await db.query<{ table_name: string; column_name: string }>(
    `select table_name, column_name from information_schema.columns
      where table_schema = current_schema() and table_name = any($1)`,
    [["agency_tenant", "agency_hosted_waitlist", "agency_hosted_invite", "kit_console_sessions", "agency_hosted_migration"]],
  );
  const has = (table: string, column?: string) =>
    rows.some((r) => r.table_name === table && (column === undefined || r.column_name === column));
  const state: State = { tenants: [], waitlist: [], invites: [], signIns: [], journal: [] };
  if (!has("agency_tenant")) return state;
  for (const column of ["created_at", "suspended_at"]) {
    if (!has("agency_tenant", column)) throw new Error(`agency_tenant has no ${column}: this is not a relay database the migration knows`);
  }
  state.tenants = await createTenantStore(db, { schema: false }).list();
  if (has("agency_hosted_waitlist")) {
    const id = has("agency_hosted_waitlist", "account_id") ? "account_id" : "null::bigint as account_id";
    const waitlist = await db.query<{ login: string; installation_id: string | number; account_id: string | number | null; created_at: Date | string }>(
      `select login, installation_id, ${id}, created_at from agency_hosted_waitlist order by created_at, login`,
    );
    state.waitlist = waitlist.rows.map((r) => ({
      login: r.login,
      installationId: Number(r.installation_id),
      ...(r.account_id ? { accountId: Number(r.account_id) } : {}),
      createdAt: r.created_at instanceof Date ? r.created_at.toISOString() : String(r.created_at),
    }));
  }
  if (has("agency_hosted_invite")) {
    const id = has("agency_hosted_invite", "account_id") ? "account_id" : "null::bigint as account_id";
    const invites = await db.query<{ login: string; account_id: string | number | null }>(
      `select login, ${id} from agency_hosted_invite order by login`,
    );
    state.invites = invites.rows.map((r) => ({ login: r.login, ...(r.account_id ? { accountId: Number(r.account_id) } : {}) }));
  }
  if (has("kit_console_sessions")) {
    const signIns = await db.query<{ user_id: string | number; username: string }>(
      "select distinct gitlab_user_id as user_id, username from kit_console_sessions",
    );
    state.signIns = signIns.rows.map((r) => ({ userId: Number(r.user_id), username: String(r.username) }));
  }
  if (has("agency_hosted_migration")) {
    const written = has("agency_hosted_migration", "target_written") ? "target_written" : "false as target_written";
    const journal = await db.query<{ legacy_id: string; tenant_id: string; installation_id: string | number; target_written: boolean }>(
      `select legacy_id, tenant_id, installation_id, ${written} from agency_hosted_migration order by legacy_id`,
    );
    state.journal = journal.rows.map((r) => ({
      legacyId: r.legacy_id,
      tenantId: r.tenant_id,
      installationId: Number(r.installation_id),
      ...(r.target_written ? { targetWritten: true } : {}),
    }));
  }
  return state;
}

export type RunDeps = {
  /** One connection: the dry run holds a read-only transaction on it. */
  db: Queryable;
  secrets: SecretStore;
  app: HostedApp;
  installations(): Promise<Installation[]>;
  accounts(installations: Installation[]): Promise<Map<number, AccountFacts>>;
  revoke(labels: string[], ids: string[]): Promise<string[]>;
  log?: (line: string) => void;
  warn?: (line: string) => void;
};

/**
 * The dry run or the write; answers the exit code. `--forget` drops a
 * tenant's journal entry first (planned without it in the dry run), so a
 * move an earlier run started can be mapped anew.
 */
export async function runMigration(args: Args, deps: RunDeps): Promise<number> {
  const log = deps.log ?? console.log;
  const warn = deps.warn ?? console.error;
  const { db } = deps;
  const installations = await deps.installations();
  let state: State;
  if (args.write) {
    await db.query(MIGRATION_COLUMNS);
    await db.query(JOURNAL_TABLE);
    state = await readState(db);
  } else {
    await db.query("begin transaction read only");
    try {
      state = await readState(db);
    } finally {
      await db.query("rollback");
    }
  }
  for (const legacyId of args.forget ?? []) {
    const entry = state.journal.find((j) => j.legacyId === legacyId);
    if (!entry) {
      warn(`--forget ${legacyId}: no journal entry`);
      continue;
    }
    if (args.write) await db.query("delete from agency_hosted_migration where legacy_id = $1", [legacyId]);
    log(`forget ${legacyId}: the move to ${entry.tenantId} an earlier run started${args.write ? "" : " (dry run: planned without it)"}`);
  }
  state.journal = state.journal.filter((j) => !args.forget?.has(j.legacyId));
  const accounts = await deps.accounts(accountsToLookUp({ tenants: state.tenants, installations, map: args.map }));
  const plan = planMigration({ ...state, installations, accounts, map: args.map });
  for (const line of describePlan(plan)) log(line);
  const changes = planChanges(plan);
  warn(`${changes} change(s), ${plan.skips.length} skip(s)${args.write ? "" : "; dry run, nothing written; pass --write to apply"}`);
  if (args.write && changes) {
    await applyMigration(plan, {
      store: createTenantStore(db, { schema: false }),
      secrets: deps.secrets,
      app: deps.app,
      revoke: (labels, ids) => deps.revoke(labels, ids),
      log,
      journalStart: async (e) => {
        await db.query(
          "insert into agency_hosted_migration (legacy_id, tenant_id, installation_id) values ($1, $2, $3) on conflict (legacy_id) do nothing",
          [e.legacyId, e.tenantId, e.installationId],
        );
      },
      journalTargetWritten: async (legacyId) => {
        await db.query("update agency_hosted_migration set target_written = true where legacy_id = $1", [legacyId]);
      },
      journalEnd: async (legacyId) => {
        await db.query("delete from agency_hosted_migration where legacy_id = $1", [legacyId]);
      },
      fixWaitlist: async (fix) => {
        await db.query(
          "update agency_hosted_waitlist set account_id = $1 where login = $2 and installation_id = $3 and account_id is null",
          [fix.accountId, fix.login, fix.installationId],
        );
      },
      dropWaitlist: async (drop) => {
        await db.query(
          "delete from agency_hosted_waitlist where login = $1 and installation_id = $2 and account_id is null",
          [drop.login, drop.installationId],
        );
      },
    });
  }
  return plan.skips.length ? 1 : 0;
}

/**
 * One connection, one query at a time: the dry run's reads must share its
 * read-only transaction, and `pg` refuses (from v9) a query on a busy client.
 */
export function serialQueries(db: Queryable): Queryable {
  let last: Promise<unknown> = Promise.resolve();
  return {
    query<R = Record<string, unknown>>(sql: string, params?: unknown[]) {
      const next = last.then(() => db.query<R>(sql, params));
      last = next.catch(() => undefined);
      return next;
    },
  };
}

async function main(argv: string[]): Promise<number> {
  const args = parseArgs(argv);
  const dsn = (process.env.FLUE_DATABASE_URL || process.env.DATABASE_URL || "").trim();
  if (!dsn) throw new Error("set FLUE_DATABASE_URL (or DATABASE_URL) to the relay's database");
  const env = { ...process.env };
  const secrets = secretStoreFromEnv(env);
  await resolveEnvRefs(env, secrets, ["KIT_GITHUB_APP_ID", "KIT_GITHUB_APP_SLUG"]);
  const app = hostedAppFromEnv(env);
  if ("missing" in app) throw new Error(`set ${app.missing.join(", ")}`);
  const privateKey = await secrets.get(app.keyRef);
  if (!privateKey) throw new Error(`${app.keyRef} is unset`);
  const credentials = { appId: app.appId, privateKey };
  const pool = new Pool({ connectionString: dsn, max: 1 });
  const client = await pool.connect();
  try {
    return await runMigration(args, {
      db: serialQueries(client),
      secrets,
      app,
      installations: () => appInstallations(app.apiUrl, appJwt(credentials)),
      accounts: (list) => accountFacts(app.apiUrl, credentials, list),
      revoke: runtimeRevoker(env, secrets),
    });
  } finally {
    client.release();
    await pool.end();
  }
}

if (import.meta.main) {
  main(process.argv.slice(2)).then((code) => process.exit(code), (error) => {
    console.error(errorMessage(error));
    process.exit(2);
  });
}
