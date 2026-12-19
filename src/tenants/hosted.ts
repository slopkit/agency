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
import type { ForgeConnection } from "./types.ts";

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

/** The tenant id for a GitHub login; throws when the login cannot be one. */
export function hostedTenantId(login: string): string {
  return `gh-${loginKey(login)}`;
}

/**
 * The tenant's one connection. Connection ids are unique across tenants, so
 * it shares the tenant's id. The webhook secret is the App's: deliveries
 * reach the connection's handler still signed by the App.
 */
export function hostedConnection(login: string, app: HostedApp): ForgeConnection {
  const id = hostedTenantId(login);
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

/**
 * Make (or refresh) an invited account's tenant and drop it from the
 * waitlist. An existing tenant keeps its name, runtimes and default runtime,
 * and loses a suspension mark.
 */
export async function admitAccount(
  store: TenantStore,
  app: HostedApp,
  login: string,
): Promise<string> {
  const connection = hostedConnection(login, app);
  const exists = (await store.list()).some((tenant) => tenant.id === connection.tenantId);
  if (!exists) await store.putTenant({ id: connection.tenantId, name: login.trim() });
  await store.putConnection(connection);
  if (exists) await store.setSuspended(connection.tenantId, false);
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
