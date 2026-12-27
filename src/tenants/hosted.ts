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
import { GITHUB_API_URL, GITHUB_WEB_URL } from "../github/http.ts";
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
    apiUrl: (read("GITHUB_API_URL") || GITHUB_API_URL).replace(/\/+$/, ""),
    webUrl: (read("KIT_FORGE_WEB_URL") || GITHUB_WEB_URL).replace(/\/+$/, ""),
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
 * The account a waitlist row installed with: the id its installation event
 * carried. A row from before ids were kept has none, and nothing here guesses
 * it from the login (a login can be renamed and taken over):
 * `scripts/migrate-hosted-tenants.ts` reads it from the row's installation.
 */
export function waitlistedAccount(entry: { login: string; accountId?: number }): HostedAccount | null {
  return entry.accountId ? { id: entry.accountId, login: entry.login } : null;
}

/** The numeric account id of a hosted tenant id (`gh-<id>`), or null for any other. */
export function hostedAccountId(tenantId: string): number | null {
  const match = /^gh-([1-9][0-9]{0,18})$/.exec(tenantId);
  const id = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(id) ? id : null;
}

/**
 * Keep a hosted tenant's name the account's current login: a signed delivery
 * names the account by id and login, and the console shows the name. Returns
 * whether it changed.
 */
export async function refreshTenantName(
  store: TenantStore,
  tenant: Tenant,
  account: HostedAccount,
): Promise<boolean> {
  if (tenant.id !== hostedTenantId(account) || tenant.name === account.login) return false;
  await store.putTenant({ id: tenant.id, name: account.login, defaultRuntime: tenant.defaultRuntime ?? null });
  console.log(`relay: hosted tenant ${tenant.id} renamed ${tenant.name} -> ${account.login}`);
  return true;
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

/**
 * `KIT_HOSTED_ADMINS`: the admins as `<login>:<numeric GitHub user id>`,
 * comma separated (`wito-dev:2626131`). Admins are matched on the id alone:
 * a login can be renamed and registered by someone else, so the login is only
 * a label for the reader. Any other entry (a bare login, a bare number) is
 * refused, admits nobody and is reported once; the relay reports them at
 * startup too (`hostedAdminProblems`).
 */
export function hostedAdmins(env: NodeJS.ProcessEnv = process.env): Set<number> {
  const ids = new Set<number>();
  for (const entry of adminEntries(env)) {
    const id = adminId(entry);
    if (id !== null) {
      ids.add(id);
    } else if (!warnedAdmins.has(entry)) {
      warnedAdmins.add(entry);
      console.error(`relay: ${adminProblem(entry)}`);
    }
  }
  return ids;
}

/** Each `KIT_HOSTED_ADMINS` entry that admits nobody, with why; for startup. */
export function hostedAdminProblems(env: NodeJS.ProcessEnv = process.env): string[] {
  const problems = adminEntries(env).filter((e) => adminId(e) === null).map(adminProblem);
  if (isHosted(env) && hostedAdmins(env).size === 0) problems.push("KIT_HOSTED_ADMINS names no admin; the console has no hosted admin");
  return problems;
}

function adminEntries(env: NodeJS.ProcessEnv): string[] {
  return (env.KIT_HOSTED_ADMINS ?? "").split(",").map((e) => e.trim()).filter(Boolean);
}

function adminId(entry: string): number | null {
  const match = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,38}):([1-9][0-9]{0,15})$/.exec(entry);
  const id = match ? Number(match[1]) : NaN;
  return Number.isSafeInteger(id) ? id : null;
}

function adminProblem(entry: string): string {
  return `KIT_HOSTED_ADMINS entry ${JSON.stringify(entry)} is not <login>:<numeric GitHub user id>; it admits nobody (gh api users/<login> --jq .id)`;
}
const warnedAdmins = new Set<string>();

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
  const connection = hostedConnection(account, app);
  const existing = (await store.list()).find((tenant) => tenant.id === connection.tenantId);
  const exists = !!existing;
  if (existing) await refreshTenantName(store, existing, account);
  else await store.putTenant({ id: connection.tenantId, name: login.trim() });
  await store.putConnection(connection);
  if (exists) await store.setSuspended(connection.tenantId, false);
  if (runtime && !exists) await setTenantRuntime(store, connection.tenantId, runtime);
  await store.removeWaitlist(account.id);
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
