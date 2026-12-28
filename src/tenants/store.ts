/**
 * Tenants, forge connections and Rig runtimes in the relay's Postgres, and
 * the hosted relay's invite list and waitlist.
 *
 * Rows hold references to secrets, never secrets: every `tokenRef` and
 * `webhookSecretRef` is checked with `parseSecretRef` before it is written, so
 * a pasted token is refused instead of stored. Tables are created on first
 * use, like the relay's event log and console sessions.
 *
 * The waitlist and the invites are keyed by the GitHub account id, never the
 * login: a login can be renamed and registered by another account, which
 * then gets a row of its own instead of taking over the first one's. Rows
 * from before ids (account_id null) stay until an admin removes them by
 * login; they admit nobody.
 */
import { DAILY_JOBS, slotWindow } from "../scheduler/jobs.ts";
import { AGENT_IDENTITIES, type IdentityRole } from "../agents/identities.ts";
import { parseSecretRef } from "./secrets.ts";
import type {
  ForgeConnection,
  ForgeIdentity,
  IdentityMode,
  RuntimeRegistration,
  Tenant,
} from "./types.ts";

/** The part of `pg.Pool` the store uses. */
export type Queryable = {
  query<R = Record<string, unknown>>(
    sql: string,
    params?: unknown[],
  ): Promise<{ rows: R[] }>;
};

const CREATE_TABLES = `
create table if not exists agency_tenant (
  id text primary key,
  name text not null,
  default_runtime text,
  created_at timestamptz not null default now()
);
create table if not exists agency_forge_connection (
  id text primary key,
  tenant_id text not null references agency_tenant (id) on delete cascade,
  forge text not null,
  api_url text not null,
  web_url text not null,
  identity_mode text not null,
  settings jsonb not null default '{}'::jsonb
);
create table if not exists agency_rig_runtime (
  tenant_id text not null references agency_tenant (id) on delete cascade,
  name text not null,
  url text not null,
  token_ref text not null,
  trigger_token_ref text,
  primary key (tenant_id, name)
);
alter table agency_tenant add column if not exists suspended_at timestamptz;
create table if not exists agency_hosted_invite (
  login text primary key,
  created_at timestamptz not null default now()
);
create table if not exists agency_hosted_waitlist (
  login text primary key,
  installation_id bigint not null,
  created_at timestamptz not null default now()
);
alter table agency_hosted_invite add column if not exists runtime text;
alter table agency_hosted_waitlist add column if not exists requested_runtime text;
alter table agency_hosted_waitlist add column if not exists requested_runtime_url text;
alter table agency_hosted_waitlist add column if not exists account_id bigint;
alter table agency_hosted_invite add column if not exists account_id bigint;
alter table agency_hosted_waitlist drop constraint if exists agency_hosted_waitlist_pkey;
alter table agency_hosted_invite drop constraint if exists agency_hosted_invite_pkey;
create unique index if not exists agency_hosted_waitlist_account on agency_hosted_waitlist (account_id);
create unique index if not exists agency_hosted_invite_account on agency_hosted_invite (account_id)`;

/**
 * The columns `scripts/migrate-hosted-tenants.ts` writes, added without the
 * key change above: the relay from before account ids still upserts the
 * waitlist and invites on their login while the migration runs.
 */
export const MIGRATION_COLUMNS = `
alter table agency_hosted_waitlist add column if not exists account_id bigint;
alter table agency_hosted_invite add column if not exists account_id bigint`;

type InviteRow = { login: string; runtime: string | null; account_id: string | number | null; created_at: Date | string };

function inviteFromRow(row: InviteRow): InviteEntry {
  return {
    login: row.login,
    ...(row.account_id ? { accountId: Number(row.account_id) } : {}),
    ...(row.runtime ? { runtime: row.runtime } : {}),
    createdAt: iso(row.created_at),
  };
}

const ID = /^[a-z0-9][a-z0-9-]{0,62}$/;
const MODES: readonly IdentityMode[] = ["single", "per-role", "machine-users"];
const ROLES = new Set<string>(AGENT_IDENTITIES.map((identity) => identity.role));

/** Why a connection cannot be stored, or null when it can. */
export function connectionProblem(connection: ForgeConnection): string | null {
  if (!ID.test(connection.id)) return `connection id ${JSON.stringify(connection.id)} must be lowercase letters, digits and dashes`;
  if (!ID.test(connection.tenantId)) return `tenant id ${JSON.stringify(connection.tenantId)} must be lowercase letters, digits and dashes`;
  if (connection.forge !== "gitlab" && connection.forge !== "github") return `unknown forge ${JSON.stringify(connection.forge)}`;
  for (const [name, url] of [["apiUrl", connection.apiUrl], ["webUrl", connection.webUrl]] as const) {
    let parsed: URL;
    try {
      parsed = new URL(url);
    } catch {
      return `${name} is not a URL`;
    }
    if (parsed.protocol !== "https:" && parsed.hostname !== "localhost") return `${name} must be https`;
  }
  if (!MODES.includes(connection.identityMode)) return `unknown identity mode ${JSON.stringify(connection.identityMode)}`;
  if (connection.identityMode === "single" && !connection.shared) return "single mode needs a shared identity";
  if (connection.identityMode !== "single" && Object.keys(connection.roles ?? {}).length === 0) return `${connection.identityMode} mode needs at least one role identity`;
  for (const role of Object.keys(connection.roles ?? {})) {
    if (!ROLES.has(role)) return `unknown role ${JSON.stringify(role)}`;
  }
  const refs: Array<[string, string | undefined]> = [
    ["shared", connection.shared?.tokenRef],
    ["service", connection.service?.tokenRef],
    ["webhookSecretRef", connection.webhookSecretRef],
    ...Object.entries(connection.roles ?? {}).map(
      ([role, identity]) => [role, identity?.tokenRef] as [string, string | undefined],
    ),
  ];
  for (const [where, ref] of refs) {
    if (ref === undefined) continue;
    try {
      parseSecretRef(ref);
    } catch {
      return `${where}: expected a secret reference (env://NAME or bao://path#field), not a value`;
    }
  }
  const apps = [
    connection.shared?.appId,
    connection.service?.appId,
    ...Object.values(connection.roles ?? {}).map((identity) => identity?.appId),
  ].filter((id) => id !== undefined);
  if (apps.length > 0 && connection.forge !== "github") return "appId is for GitHub Apps; this connection is not GitHub";
  if (apps.some((id) => !/^\d+$/.test(id))) return "appId must be the GitHub App's numeric id";
  for (const [job, slot] of Object.entries(connection.schedule ?? {})) {
    if (!(DAILY_JOBS as readonly string[]).includes(job)) return `unknown scheduled job ${JSON.stringify(job)}`;
    if (slot !== false && !slotWindow(String(slot))) return `schedule.${job} must be "HH:MM" or "HH:MM-HH:MM" (UTC), or false`;
  }
  if (connection.machinePattern) {
    try {
      new RegExp(connection.machinePattern, "i");
    } catch {
      return "machinePattern is not a regular expression";
    }
  }
  return null;
}

/** Why a runtime cannot be stored, or null when it can. */
export function runtimeProblem(tenantId: string, runtime: RuntimeRegistration): string | null {
  if (!ID.test(tenantId)) return `tenant id ${JSON.stringify(tenantId)} must be lowercase letters, digits and dashes`;
  if (!ID.test(runtime.name)) return `runtime name ${JSON.stringify(runtime.name)} must be lowercase letters, digits and dashes`;
  try {
    const url = new URL(runtime.url);
    if (url.protocol !== "https:" && url.hostname !== "localhost") return "runtime url must be https";
  } catch {
    return "runtime url is not a URL";
  }
  for (const [where, ref] of [["tokenRef", runtime.tokenRef], ["triggerTokenRef", runtime.triggerTokenRef]] as const) {
    if (ref === undefined) continue;
    try {
      parseSecretRef(ref);
    } catch {
      return `${where}: expected a secret reference (env://NAME or bao://path#field), not a value`;
    }
  }
  return null;
}

/** Everything about a connection beyond its columns, kept as JSON. */
type Identities = {
  shared?: ForgeIdentity;
  roles?: Partial<Record<IdentityRole, ForgeIdentity>>;
  service?: { username?: string; tokenRef: string; appId?: string };
  machineUsernames?: string[];
  machinePattern?: string;
  webhookSecretRef?: string;
  memoryNamespace?: string;
  schedule?: ForgeConnection["schedule"];
};

type ConnectionRow = {
  id: string;
  tenant_id: string;
  forge: string;
  api_url: string;
  web_url: string;
  identity_mode: string;
  settings: Identities | string | null;
};

function connectionFromRow(row: ConnectionRow): ForgeConnection {
  const identities: Identities = typeof row.settings === "string"
    ? JSON.parse(row.settings) as Identities
    : row.settings ?? {};
  return {
    id: row.id,
    tenantId: row.tenant_id,
    forge: row.forge as ForgeConnection["forge"],
    apiUrl: row.api_url,
    webUrl: row.web_url,
    identityMode: row.identity_mode as IdentityMode,
    ...identities,
  };
}

function identitiesOf(connection: ForgeConnection): Identities {
  const out: Identities = {};
  if (connection.shared) out.shared = connection.shared;
  if (connection.roles) out.roles = connection.roles;
  if (connection.service) out.service = connection.service;
  if (connection.machineUsernames) out.machineUsernames = connection.machineUsernames;
  if (connection.machinePattern) out.machinePattern = connection.machinePattern;
  if (connection.webhookSecretRef) out.webhookSecretRef = connection.webhookSecretRef;
  if (connection.memoryNamespace) out.memoryNamespace = connection.memoryNamespace;
  if (connection.schedule) out.schedule = connection.schedule;
  return out;
}

/**
 * A hosted invite, of the GitHub account `accountId` that `login` named when
 * the admin invited it. An installation is admitted by that id alone, so a
 * login renamed and taken over by another account admits nobody. A row from
 * before ids has no `accountId` and admits nobody: invite the account again.
 */
export type InviteEntry = { login: string; accountId?: number; runtime?: string; createdAt: string };

/** An account that installed the hosted App without an invite. */
export type WaitlistEntry = {
  /** The GitHub login, lowercased. */
  login: string;
  installationId: number;
  /** The account's numeric GitHub id; absent only on a row from before ids, which admits nobody. */
  accountId?: number;
  /** When it first installed the App, ISO 8601. */
  createdAt: string;
  /** A SlopKit runtime name, or `own`, that the account asked for. */
  requestedRuntime?: string;
  /** The own runtime's URL, when `requestedRuntime` is `own`. */
  requestedRuntimeUrl?: string;
};

export type TenantStore = {
  /** Every tenant with its connections and runtimes. */
  list(): Promise<Tenant[]>;
  putTenant(tenant: { id: string; name: string; defaultRuntime?: string | null }): Promise<void>;
  putConnection(connection: ForgeConnection): Promise<void>;
  putRuntime(tenantId: string, runtime: RuntimeRegistration): Promise<void>;
  removeTenant(id: string): Promise<boolean>;
  removeConnection(id: string): Promise<boolean>;
  removeRuntime(tenantId: string, name: string): Promise<boolean>;
  /** Mark a tenant suspended (its App installation is), or clear the mark. */
  setSuspended(id: string, suspended: boolean): Promise<boolean>;
  /**
   * Hosted relay: put GitHub account `accountId` (now named `login`) on the
   * allow-list. `runtime` undefined keeps the stored invite runtime, null
   * clears it, a string sets it.
   */
  invite(entry: { accountId: number; login: string; runtime?: string | null }): Promise<void>;
  invites(): Promise<InviteEntry[]>;
  /** The invite of GitHub account `accountId`, whatever its login is now. */
  invitedAccount(accountId: number): Promise<InviteEntry | null>;
  /** Remove account `key`'s invite; a string removes a row from before ids by its login. */
  uninvite(key: number | string): Promise<boolean>;
  /** Hosted relay: record an installation by an account that is not invited. */
  putWaitlist(entry: { login: string; installationId: number; accountId: number }): Promise<void>;
  /** Remove account `key`'s row; a string removes a row from before ids by its login. */
  removeWaitlist(key: number | string): Promise<boolean>;
  /** The waitlist, oldest first. */
  waitlist(): Promise<WaitlistEntry[]>;
  /** Record (or clear, with null) what waitlisted account `accountId` asked for. */
  setWaitlistRequest(accountId: number, request: { runtime: string; url?: string } | null): Promise<boolean>;
};

/**
 * `schema: false` runs no DDL, for the migration script, which must not
 * change the schema the running relay uses (`MIGRATION_COLUMNS`).
 */
export function createTenantStore(db: Queryable, opts: { schema?: boolean } = {}): TenantStore {
  let ready: Promise<void> | null = opts.schema === false ? Promise.resolve() : null;
  const ensure = () => {
    ready ||= db.query(CREATE_TABLES).then(() => undefined, (error: unknown) => {
      ready = null;
      throw error;
    });
    return ready;
  };
  const fail = (problem: string | null) => {
    if (problem) throw new Error(problem);
  };

  return {
    async list() {
      await ensure();
      const [tenants, connections, runtimes] = await Promise.all([
        db.query<{
          id: string;
          name: string;
          default_runtime: string | null;
          suspended_at?: unknown;
          created_at?: Date | string;
        }>(
          "select id, name, default_runtime, suspended_at, created_at from agency_tenant order by id",
        ),
        db.query<ConnectionRow>(
          `select id, tenant_id, forge, api_url, web_url, identity_mode, settings
             from agency_forge_connection order by id`,
        ),
        db.query<{
          tenant_id: string;
          name: string;
          url: string;
          token_ref: string;
          trigger_token_ref: string | null;
        }>(
          `select tenant_id, name, url, token_ref, trigger_token_ref
             from agency_rig_runtime order by tenant_id, name`,
        ),
      ]);
      return tenants.rows.map((row) => ({
        id: row.id,
        name: row.name,
        connections: connections.rows
          .filter((c) => c.tenant_id === row.id)
          .map(connectionFromRow),
        runtimes: runtimes.rows
          .filter((r) => r.tenant_id === row.id)
          .map((r) => ({
            name: r.name,
            url: r.url,
            tokenRef: r.token_ref,
            ...(r.trigger_token_ref ? { triggerTokenRef: r.trigger_token_ref } : {}),
          })),
        ...(row.default_runtime ? { defaultRuntime: row.default_runtime } : {}),
        ...(row.suspended_at ? { suspended: true } : {}),
        ...(row.created_at ? { createdAt: iso(row.created_at) } : {}),
      }));
    },

    async putTenant(tenant) {
      fail(ID.test(tenant.id) ? null : `tenant id ${JSON.stringify(tenant.id)} must be lowercase letters, digits and dashes`);
      await ensure();
      await db.query(
        `insert into agency_tenant (id, name, default_runtime) values ($1, $2, $3)
         on conflict (id) do update set name = excluded.name,
           default_runtime = excluded.default_runtime`,
        [tenant.id, tenant.name.trim() || tenant.id, tenant.defaultRuntime ?? null],
      );
    },

    async putConnection(connection) {
      fail(connectionProblem(connection));
      await ensure();
      await db.query(
        `insert into agency_forge_connection
           (id, tenant_id, forge, api_url, web_url, identity_mode, settings)
         values ($1, $2, $3, $4, $5, $6, $7::jsonb)
         on conflict (id) do update set tenant_id = excluded.tenant_id,
           forge = excluded.forge, api_url = excluded.api_url,
           web_url = excluded.web_url, identity_mode = excluded.identity_mode,
           settings = excluded.settings`,
        [
          connection.id,
          connection.tenantId,
          connection.forge,
          connection.apiUrl.replace(/\/+$/, ""),
          connection.webUrl.replace(/\/+$/, ""),
          connection.identityMode,
          JSON.stringify(identitiesOf(connection)),
        ],
      );
    },

    async putRuntime(tenantId, runtime) {
      fail(runtimeProblem(tenantId, runtime));
      await ensure();
      await db.query(
        `insert into agency_rig_runtime (tenant_id, name, url, token_ref, trigger_token_ref)
         values ($1, $2, $3, $4, $5)
         on conflict (tenant_id, name) do update set url = excluded.url,
           token_ref = excluded.token_ref,
           trigger_token_ref = excluded.trigger_token_ref`,
        [
          tenantId,
          runtime.name,
          runtime.url.replace(/\/+$/, ""),
          runtime.tokenRef,
          runtime.triggerTokenRef ?? null,
        ],
      );
    },

    async removeTenant(id) {
      await ensure();
      const { rows } = await db.query("delete from agency_tenant where id = $1 returning id", [id]);
      return rows.length > 0;
    },

    async removeConnection(id) {
      await ensure();
      const { rows } = await db.query("delete from agency_forge_connection where id = $1 returning id", [id]);
      return rows.length > 0;
    },

    async removeRuntime(tenantId, name) {
      await ensure();
      const { rows } = await db.query(
        "delete from agency_rig_runtime where tenant_id = $1 and name = $2 returning name",
        [tenantId, name],
      );
      return rows.length > 0;
    },

    async setSuspended(id, suspended) {
      await ensure();
      const { rows } = await db.query(
        `update agency_tenant set suspended_at = case when $2 then coalesce(suspended_at, now()) end
          where id = $1 returning id`,
        [id, suspended],
      );
      return rows.length > 0;
    },

    async invite(entry) {
      const key = loginKey(entry.login);
      fail(accountProblem(entry.accountId));
      await ensure();
      await db.query(
        `insert into agency_hosted_invite (account_id, login, runtime) values ($1, $2, $3)
         on conflict (account_id) do update set login = excluded.login,
           runtime = case when $4::boolean then agency_hosted_invite.runtime else excluded.runtime end`,
        [entry.accountId, key, entry.runtime ?? null, entry.runtime === undefined],
      );
    },

    async invites() {
      await ensure();
      const { rows } = await db.query<InviteRow>(
        "select login, runtime, account_id, created_at from agency_hosted_invite order by created_at, login",
      );
      return rows.map(inviteFromRow);
    },

    async invitedAccount(accountId) {
      await ensure();
      const { rows } = await db.query<InviteRow>(
        "select login, runtime, account_id, created_at from agency_hosted_invite where account_id = $1",
        [accountId],
      );
      return rows[0] ? inviteFromRow(rows[0]) : null;
    },

    async setWaitlistRequest(accountId, request) {
      await ensure();
      const { rows } = await db.query(
        `update agency_hosted_waitlist set requested_runtime = $2, requested_runtime_url = $3
          where account_id = $1 returning login`,
        [accountId, request?.runtime ?? null, request?.url ?? null],
      );
      return rows.length > 0;
    },

    async uninvite(key) {
      await ensure();
      const { rows } = await db.query(
        typeof key === "number"
          ? "delete from agency_hosted_invite where account_id = $1 returning login"
          : "delete from agency_hosted_invite where login = $1 and account_id is null returning login",
        [typeof key === "number" ? key : key.trim().toLowerCase()],
      );
      return rows.length > 0;
    },

    async putWaitlist(entry) {
      const key = loginKey(entry.login);
      fail(installationProblem(entry.installationId));
      fail(accountProblem(entry.accountId));
      await ensure();
      await db.query(
        `insert into agency_hosted_waitlist (account_id, login, installation_id) values ($1, $2, $3)
         on conflict (account_id) do update set login = excluded.login,
           installation_id = excluded.installation_id`,
        [entry.accountId, key, entry.installationId],
      );
    },

    async removeWaitlist(key) {
      await ensure();
      const { rows } = await db.query(
        typeof key === "number"
          ? "delete from agency_hosted_waitlist where account_id = $1 returning login"
          : "delete from agency_hosted_waitlist where login = $1 and account_id is null returning login",
        [typeof key === "number" ? key : key.trim().toLowerCase()],
      );
      return rows.length > 0;
    },

    async waitlist() {
      await ensure();
      const { rows } = await db.query<{
        login: string;
        installation_id: string | number;
        created_at: Date | string;
        requested_runtime?: string | null;
        requested_runtime_url?: string | null;
        account_id?: string | number | null;
      }>(
        `select login, installation_id, created_at, requested_runtime, requested_runtime_url, account_id
           from agency_hosted_waitlist order by created_at, login`,
      );
      return rows.map((row) => ({
        login: row.login,
        installationId: Number(row.installation_id),
        ...(row.account_id ? { accountId: Number(row.account_id) } : {}),
        createdAt: iso(row.created_at),
        ...(row.requested_runtime ? { requestedRuntime: row.requested_runtime } : {}),
        ...(row.requested_runtime_url ? { requestedRuntimeUrl: row.requested_runtime_url } : {}),
      }));
    },
  };
}

export function installationProblem(id: unknown): string | null {
  return Number.isSafeInteger(id) && (id as number) > 0 ? null : `installation id ${JSON.stringify(id)} is not a positive integer`;
}

export function accountProblem(id: unknown): string | null {
  return Number.isSafeInteger(id) && (id as number) > 0 ? null : `account id ${JSON.stringify(id)} is not a positive integer`;
}

/**
 * A GitHub login as the hosted relay keys it: lowercased, and short enough
 * that `gh-<login>` is a valid tenant id. Throws on anything else.
 */
export function loginKey(login: string): string {
  const key = login.trim().toLowerCase();
  if (!HOSTED_LOGIN.test(key)) {
    throw new Error(`${JSON.stringify(login)} is not a GitHub login that fits a tenant id`);
  }
  return key;
}

function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}

/** `gh-` plus the login must still match `ID`. */
const HOSTED_LOGIN = /^[a-z0-9][a-z0-9-]{0,59}$/;
