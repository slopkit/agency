/**
 * The hosted relay (`KIT_HOSTED=1`): one public GitHub App for every tenant,
 * invite only.
 *
 * Installing the App makes tenant `gh-<login>` for an account on the
 * allow-list, with one GitHub connection whose single identity is the App.
 * Every other installation lands on the waitlist and gets no agents. Tenants
 * bring their own Rig runtime (`scripts/tenants.ts put-runtime`); until one is
 * registered their wakes start nothing.
 */
import { loginKey, type TenantStore } from "./store.ts";
import { parseSecretRef } from "./secrets.ts";
import type { ForgeConnection, RuntimeRegistration, Tenant } from "./types.ts";

/** Whether this relay is the hosted one. */
export function isHosted(env: NodeJS.ProcessEnv = process.env): boolean {
  return /^(1|true|yes|on)$/i.test((env.KIT_HOSTED ?? "").trim());
}

/** The hosted GitHub App, as the relay's env names it. */
export type HostedApp = {
  /** Numeric App id. */
  appId: string;
  /** The App's slug; it acts as `<slug>[bot]`. */
  slug: string;
  /** Secret reference to the App's private key. */
  keyRef: string;
  /** Secret reference to the App's webhook secret. */
  webhookSecretRef: string;
  apiUrl: string;
  webUrl: string;
};

/**
 * The App from `KIT_GITHUB_APP_ID`, `KIT_GITHUB_APP_SLUG`,
 * `KIT_GITHUB_APP_KEY_REF` and `KIT_GITHUB_APP_WEBHOOK_SECRET_REF`, or the
 * names that are missing. The id and slug may be given as references; the
 * relay resolves them at start (`resolveEnvRefs`), so here they are values.
 */
export function hostedAppFromEnv(
  env: NodeJS.ProcessEnv = process.env,
): HostedApp | { missing: string[] } {
  const read = (name: string) => (env[name] ?? "").trim();
  const names = [
    "KIT_GITHUB_APP_ID",
    "KIT_GITHUB_APP_SLUG",
    "KIT_GITHUB_APP_KEY_REF",
    "KIT_GITHUB_APP_WEBHOOK_SECRET_REF",
  ];
  const missing = names.filter((name) => !read(name));
  if (missing.length) return { missing };
  return {
    appId: read("KIT_GITHUB_APP_ID"),
    slug: read("KIT_GITHUB_APP_SLUG"),
    keyRef: read("KIT_GITHUB_APP_KEY_REF"),
    webhookSecretRef: read("KIT_GITHUB_APP_WEBHOOK_SECRET_REF"),
    apiUrl: (read("GITHUB_API_URL") || "https://api.github.com").replace(/\/+$/, ""),
    webUrl: (read("KIT_FORGE_WEB_URL") || "https://github.com").replace(/\/+$/, ""),
  };
}

/** A GitHub account as an installation or a delivery names it. */
export type HostedAccount = { id: number; login: string };

/**
 * The tenant id for a GitHub account: its numeric id, which a rename keeps and
 * nobody else can take over, unlike its login. Throws when there is none.
 */
export function hostedTenantId(account: HostedAccount): string {
  if (!Number.isSafeInteger(account.id) || account.id <= 0) {
    throw new Error(`GitHub account id ${JSON.stringify(account.id)} is not a positive integer`);
  }
  loginKey(account.login);
  return `gh-${account.id}`;
}

/** The id tenants had before they were keyed on the account id. */
export function legacyHostedTenantId(login: string): string {
  return `gh-${loginKey(login)}`;
}

/** The account a delivery's payload names, or null when it names none. */
export function deliveryAccount(payload: {
  installation?: { account?: { id?: unknown; login?: unknown } };
  repository?: { owner?: { id?: unknown; login?: unknown } };
  organization?: { id?: unknown; login?: unknown };
}): HostedAccount | null {
  for (const who of [payload.installation?.account, payload.repository?.owner, payload.organization]) {
    const id = Number(who?.id);
    if (typeof who?.login === "string" && who.login && Number.isSafeInteger(id) && id > 0) {
      return { id, login: who.login };
    }
  }
  return null;
}

/**
 * The account a waitlisted login installed with: the id its installation
 * recorded, else GitHub's public `GET /users/<login>` (a row from before ids
 * were kept).
 */
export async function waitlistedAccount(
  entry: { login: string; accountId?: number },
  apiUrl: string,
  fetchFn: typeof fetch = fetch,
): Promise<HostedAccount> {
  if (entry.accountId) return { id: entry.accountId, login: entry.login };
  const res = await fetchFn(`${apiUrl.replace(/\/+$/, "")}/users/${encodeURIComponent(entry.login)}`, {
    headers: { accept: "application/vnd.github+json" },
  });
  if (!res.ok) throw new Error(`GitHub account ${entry.login}: HTTP ${res.status}`);
  const body = (await res.json()) as { id?: unknown; login?: unknown };
  const id = Number(body.id);
  if (!Number.isSafeInteger(id) || id <= 0 || String(body.login).toLowerCase() !== entry.login.toLowerCase()) {
    throw new Error(`GitHub account ${entry.login}: no id in the answer`);
  }
  return { id, login: entry.login };
}

/**
 * The hosted tenant of `account`, found by its login: the console knows an
 * account by login, and a tenant's name is its login when it was admitted.
 */
export function hostedTenantByLogin(tenants: Tenant[], login: string): Tenant | undefined {
  const key = login.trim().toLowerCase();
  let legacy: string | undefined;
  try {
    legacy = legacyHostedTenantId(login);
  } catch {
    legacy = undefined;
  }
  return tenants.find((t) => t.id.startsWith("gh-") && t.name.toLowerCase() === key) ??
    tenants.find((t) => t.id === legacy);
}

/**
 * Move a tenant still keyed by its login (`gh-<login>`) to its account id:
 * its connection, runtimes, default runtime and suspension. Returns the new
 * id, or null when there was nothing to move. Its runtime tokens are minted
 * anew under the new id, so its sessions from before start cold.
 */
export async function migrateLegacyTenant(
  store: TenantStore,
  app: HostedApp,
  account: HostedAccount,
): Promise<string | null> {
  const id = hostedTenantId(account);
  const tenants = await store.list();
  const legacy = tenants.find((t) => t.id === legacyHostedTenantId(account.login));
  if (!legacy || legacy.id === id || tenants.some((t) => t.id === id)) return null;
  await store.putTenant({ id, name: account.login.trim(), defaultRuntime: legacy.defaultRuntime ?? null });
  await store.putConnection(hostedConnection(account, app));
  for (const runtime of legacy.runtimes) await store.putRuntime(id, runtime);
  if (legacy.suspended) await store.setSuspended(id, true);
  await store.removeTenant(legacy.id);
  console.log(`relay: hosted tenant ${legacy.id} moved to ${id} (account ${account.login})`);
  return id;
}

/**
 * The tenant's one connection. Connection ids are unique across tenants, so
 * it shares the tenant's id. The webhook secret is the App's: deliveries
 * reach the connection's handler still signed by the App.
 */
export function hostedConnection(account: HostedAccount, app: HostedApp): ForgeConnection {
  const id = hostedTenantId(account);
  return {
    id,
    tenantId: id,
    forge: "github",
    apiUrl: app.apiUrl,
    webUrl: app.webUrl,
    identityMode: "single",
    shared: { username: `${app.slug}[bot]`, tokenRef: app.keyRef, appId: app.appId },
    webhookSecretRef: app.webhookSecretRef,
  };
}

/** A Rig runtime SlopKit offers; only an admin attaches one to a tenant. */
export type HostedRuntime = {
  name: string;
  label: string;
  url: string;
  tokenRef: string;
  triggerTokenRef?: string;
};

export const SLOPKIT_PREFIX = "slopkit-";
export const OWN_RUNTIME = "own";
const RUNTIME_NAME = /^[a-z0-9][a-z0-9-]{0,40}$/;

/** `KIT_HOSTED_RUNTIMES`, a JSON list; throws naming the variable on anything malformed. */
export function hostedRuntimesFromEnv(env: NodeJS.ProcessEnv = process.env): HostedRuntime[] {
  const raw = (env.KIT_HOSTED_RUNTIMES ?? "").trim();
  if (!raw) return [];
  const bad = (why: string): never => {
    throw new Error(`KIT_HOSTED_RUNTIMES: ${why}`);
  };
  let list: unknown;
  try {
    list = JSON.parse(raw);
  } catch {
    return bad("not JSON");
  }
  if (!Array.isArray(list)) return bad("expected a JSON array");
  return (list as unknown[]).map((item, i) => {
    const e = (item ?? {}) as Partial<HostedRuntime>;
    if (typeof e.name !== "string" || !RUNTIME_NAME.test(e.name)) {
      return bad(`entry ${i}: name must be lowercase letters, digits and dashes`);
    }
    let url: URL;
    try {
      url = new URL(String(e.url));
    } catch {
      return bad(`entry ${i}: url is not a URL`);
    }
    if (url.protocol !== "https:") return bad(`entry ${i}: url must be https`);
    for (const key of ["tokenRef", "triggerTokenRef"] as const) {
      if (e[key] === undefined && key === "triggerTokenRef") continue;
      try {
        parseSecretRef(String(e[key]));
      } catch {
        return bad(`entry ${i}: ${key} must be a secret reference`);
      }
    }
    return {
      name: e.name,
      label: typeof e.label === "string" && e.label.trim() ? e.label.trim() : e.name,
      url: url.toString().replace(/\/+$/, ""),
      tokenRef: e.tokenRef as string,
      ...(e.triggerTokenRef ? { triggerTokenRef: e.triggerTokenRef } : {}),
    };
  });
}

/** `KIT_HOSTED_ADMINS`: GitHub logins, comma separated, lowercased. */
export function hostedAdmins(env: NodeJS.ProcessEnv = process.env): Set<string> {
  return new Set(
    (env.KIT_HOSTED_ADMINS ?? "").split(",").map((s) => s.trim().toLowerCase()).filter(Boolean),
  );
}

export function slopkitRegistration(entry: HostedRuntime): RuntimeRegistration {
  return {
    name: `${SLOPKIT_PREFIX}${entry.name}`,
    url: entry.url,
    tokenRef: entry.tokenRef,
    ...(entry.triggerTokenRef ? { triggerTokenRef: entry.triggerTokenRef } : {}),
  };
}

/** Where an owner's runtime token lives in OpenBao. */
export function ownRuntimeRef(tenantId: string): string {
  return `bao://tenant/${tenantId}/runtime/${OWN_RUNTIME}#token`;
}

/** Make `runtime` the tenant's only runtime and its default; null removes all. */
export async function setTenantRuntime(
  store: TenantStore,
  tenantId: string,
  runtime: RuntimeRegistration | null,
): Promise<void> {
  const tenant = (await store.list()).find((t) => t.id === tenantId);
  if (!tenant) throw new Error(`no tenant ${tenantId}`);
  if (runtime) await store.putRuntime(tenantId, runtime);
  for (const old of tenant.runtimes) {
    if (old.name !== runtime?.name) await store.removeRuntime(tenantId, old.name);
  }
  await store.putTenant({ id: tenantId, name: tenant.name, defaultRuntime: runtime?.name ?? null });
}

/** What runs a tenant's agents, as the console shows it. */
export function runtimeKind(tenant: Tenant): { kind: "slopkit" | "own" | "none"; name?: string; host?: string } {
  const current = tenant.runtimes.find((r) => r.name === tenant.defaultRuntime) ?? tenant.runtimes[0];
  if (!current) return { kind: "none" };
  const host = new URL(current.url).host;
  if (current.name.startsWith(SLOPKIT_PREFIX)) {
    return { kind: "slopkit", name: current.name.slice(SLOPKIT_PREFIX.length), host };
  }
  return { kind: "own", name: current.name, host };
}

/**
 * Make (or refresh) an invited account's tenant and drop it from the
 * waitlist. An existing tenant keeps its name, runtimes and default runtime,
 * and loses a suspension mark. `runtime` is attached only when this call
 * creates the tenant, so a later event never undoes the owner's own choice.
 */
export async function admitAccount(
  store: TenantStore,
  app: HostedApp,
  account: HostedAccount,
  runtime?: RuntimeRegistration | null,
): Promise<string> {
  const login = account.login;
  await migrateLegacyTenant(store, app, account);
  const connection = hostedConnection(account, app);
  const exists = (await store.list()).some((tenant) => tenant.id === connection.tenantId);
  if (!exists) await store.putTenant({ id: connection.tenantId, name: login.trim() });
  await store.putConnection(connection);
  if (exists) await store.setSuspended(connection.tenantId, false);
  if (runtime && !exists) await setTenantRuntime(store, connection.tenantId, runtime);
  await store.removeWaitlist(login);
  return connection.tenantId;
}

/**
 * The relay's database DSN as a session may receive it: never on a hosted
 * relay. Its database holds every tenant's rows, and the sessions run on
 * runtimes the tenants control.
 */
export function relayDsnForSession(
  env: NodeJS.ProcessEnv,
  dsn: string | undefined,
): string | undefined {
  return isHosted(env) ? undefined : dsn;
}
