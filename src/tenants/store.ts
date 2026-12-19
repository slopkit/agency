/**
 * Tenants, forge connections and Rig runtimes in the relay's Postgres.
 *
 * Rows hold references to secrets, never secrets: every `tokenRef` and
 * `webhookSecretRef` is checked with `parseSecretRef` before it is written, so
 * a pasted token is refused instead of stored. Tables are created on first
 * use, like the relay's event log and console sessions.
 */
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
)`;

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
    if (!["indexer", "guardian", "janitor", "documenter-sweep"].includes(job)) return `unknown scheduled job ${JSON.stringify(job)}`;
    if (slot !== false && !/^([01]\d|2[0-3]):[0-5]\d$/.test(String(slot))) return `schedule.${job} must be "HH:MM" (UTC) or false`;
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

export type TenantStore = {
  /** Every tenant with its connections and runtimes. */
  list(): Promise<Tenant[]>;
  putTenant(tenant: { id: string; name: string; defaultRuntime?: string | null }): Promise<void>;
  putConnection(connection: ForgeConnection): Promise<void>;
  putRuntime(tenantId: string, runtime: RuntimeRegistration): Promise<void>;
  removeTenant(id: string): Promise<boolean>;
  removeConnection(id: string): Promise<boolean>;
  removeRuntime(tenantId: string, name: string): Promise<boolean>;
};

export function createTenantStore(db: Queryable): TenantStore {
  let ready: Promise<void> | null = null;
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
        db.query<{ id: string; name: string; default_runtime: string | null }>(
          "select id, name, default_runtime from agency_tenant order by id",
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
  };
}
