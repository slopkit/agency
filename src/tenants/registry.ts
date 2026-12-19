/**
 * The tenants a relay serves: the ones in its database, plus the env tenant
 * (`./env-tenant.ts`) unless the database defines one with the same id. A
 * hosted relay (`KIT_HOSTED=1`, `./hosted.ts`) has no env tenant: it serves
 * stored tenants only.
 *
 * A self-hosted relay with no rows keeps working on its variables alone; a
 * hosted relay, or a self-hoster who onboards a second forge, adds rows with
 * `scripts/tenants.ts`. Reads are cached for a short while, so a webhook burst
 * costs one query.
 */
import { Pool } from "pg";
import { ENV_TENANT_ID, envTenant } from "./env-tenant.ts";
import { isHosted } from "./hosted.ts";
import { createTenantStore, type TenantStore } from "./store.ts";
import type { ForgeConnection, RuntimeRegistration, Tenant } from "./types.ts";

export type TenantRegistry = {
  tenants(): Promise<Tenant[]>;
  /** A connection by id; no id means the env tenant's connection. */
  connection(id?: string): Promise<ForgeConnection | null>;
  tenantOf(connection: ForgeConnection): Promise<Tenant | null>;
  /**
   * The runtime a project of this tenant uses: the one it names, else the
   * tenant's default, else its only one. Throws with the registered names
   * when none fits, so a typo in `.slopkit/config.ts` reads as one.
   */
  runtime(tenantId: string, name?: string): Promise<RuntimeRegistration>;
  /** Drop the cached read, after a write the next call must see. */
  invalidate(): void;
};

export function createTenantRegistry(opts: {
  env?: NodeJS.ProcessEnv;
  store?: TenantStore | null;
  cacheMs?: number;
  now?: () => number;
}): TenantRegistry {
  const env = opts.env ?? process.env;
  const store = opts.store ?? null;
  const cacheMs = opts.cacheMs ?? 30_000;
  const now = opts.now ?? Date.now;
  const hosted = isHosted(env);
  let cached: { at: number; tenants: Promise<Tenant[]> } | null = null;

  const load = async (): Promise<Tenant[]> => {
    const stored = store ? await store.list() : [];
    if (hosted) return stored;
    if (stored.some((tenant) => tenant.id === ENV_TENANT_ID)) return stored;
    return [envTenant(env), ...stored];
  };

  const tenants = () => {
    if (!cached || now() - cached.at >= cacheMs) {
      const pending = load();
      cached = { at: now(), tenants: pending };
      // A failed read must not stick for the whole window.
      pending.catch(() => {
        if (cached?.tenants === pending) cached = null;
      });
    }
    return cached.tenants;
  };

  return {
    tenants,

    invalidate() {
      cached = null;
    },

    async connection(id) {
      const all = await tenants();
      if (!id) {
        const fallback = all.find((tenant) => tenant.id === ENV_TENANT_ID);
        return fallback?.connections[0] ?? null;
      }
      for (const tenant of all) {
        const hit = tenant.connections.find((c) => c.id === id);
        if (hit) return hit;
      }
      return null;
    },

    async tenantOf(connection) {
      return (await tenants()).find((t) => t.id === connection.tenantId) ?? null;
    },

    async runtime(tenantId, name) {
      const tenant = (await tenants()).find((t) => t.id === tenantId);
      if (!tenant) throw new Error(`unknown tenant ${JSON.stringify(tenantId)}`);
      const names = tenant.runtimes.map((r) => r.name);
      const wanted = name?.trim() || tenant.defaultRuntime ||
        (names.length === 1 ? names[0] : undefined);
      const hit = tenant.runtimes.find((r) => r.name === wanted);
      if (hit) return hit;
      const known = names.length ? names.join(", ") : "none";
      throw new Error(
        wanted
          ? `tenant ${tenantId} has no runtime ${JSON.stringify(wanted)} (registered: ${known})`
          : `tenant ${tenantId} has no default runtime (registered: ${known})`,
      );
    },
  };
}

/**
 * The relay's registry: its database when `FLUE_DATABASE_URL` (or
 * `DATABASE_URL`) is set, the env tenant always. One connection is enough for
 * a cached read every half minute.
 */
export function tenantRegistryFromEnv(
  env: NodeJS.ProcessEnv = process.env,
  store: TenantStore | null = tenantStoreFromEnv(env),
): TenantRegistry {
  return createTenantRegistry({ env, store });
}

/** The relay's tenant store, or null without a database. */
export function tenantStoreFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): TenantStore | null {
  const dsn = (env.FLUE_DATABASE_URL || env.DATABASE_URL || "").trim();
  return dsn
    ? createTenantStore(
      new Pool({ connectionString: dsn, max: 1, connectionTimeoutMillis: 5_000 }),
    )
    : null;
}
