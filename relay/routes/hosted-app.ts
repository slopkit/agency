import type { ServerResponse } from "node:http";
import {
  admitAccount,
  deliveryAccount,
  hostedAppFromEnv,
  hostedRuntimesFromEnv,
  hostedTenantId,
  refreshTenantName,
  slopkitRegistration,
  SLOPKIT_PREFIX,
  type HostedApp,
} from "../../src/tenants/hosted.ts";
import type { TenantRegistry } from "../../src/tenants/registry.ts";
import type { SecretStore } from "../../src/tenants/secrets.ts";
import type { TenantStore } from "../../src/tenants/store.ts";
import { verifyGitHubSignature } from "../../src/forge/github-events.ts";
import {
  readWebhookBody,
  type ConnectionHandlers,
  type GitHubDelivery,
} from "../connection-handlers.ts";
import { ackOnce, sendBody, sendText } from "../reply.ts";
import type { RouteHandler } from "./types.ts";

export type HostedAppRouteDeps = {
  env: NodeJS.ProcessEnv;
  /** The tenant store; a hosted relay without a database answers 503. */
  store: TenantStore | null;
  secrets: SecretStore;
  registry: TenantRegistry;
  /**
   * The shared connection seam: a tenant delivery uses the same handler cache,
   * token providers, 503 and body replay as a stored connection.
   */
  handlers: Pick<ConnectionHandlers, "deliver" | "unavailable">;
};

export type InstallationOutcome =
  | "admitted"
  | "waitlisted"
  | "suspended"
  | "uninstalled"
  | "ignored-login"
  | "missing-account";

/** What an installation event decided, and the answer the router sends. */
export type InstallationAnswer = {
  outcome: InstallationOutcome;
  status: number;
  body: string;
};

export type InstallationInput = {
  store: TenantStore;
  app: HostedApp;
  registry: TenantRegistry;
  env: NodeJS.ProcessEnv;
  event: string;
  payload: GitHubDelivery;
};

/**
 * The installation lifecycle: admission, waitlist, suspension and uninstall
 * for one signed installation event. Never touches a response object and never
 * reads module state or `process.env`; a store or registry failure rejects.
 * The returned status and body carry no content type — the caller picks the
 * reply helper.
 */
export async function decideInstallation(
  input: InstallationInput,
): Promise<InstallationAnswer> {
  const { store, app, registry, env, event, payload } = input;
  const account = deliveryAccount({ installation: payload.installation });
  if (!account) {
    return { outcome: "missing-account", status: 400, body: "installation names no account" };
  }
  const login = account.login;
  let tenantId: string;
  try {
    tenantId = hostedTenantId(account);
  } catch {
    console.log(`relay: hosted installation by ${JSON.stringify(login)} ignored (login fits no tenant id)`);
    return { outcome: "ignored-login", status: 202, body: "account cannot be a tenant" };
  }
  const action = String(payload.action ?? "");
  if (event === "installation" && action === "deleted") {
    const removed = await store.removeTenant(tenantId);
    await store.removeWaitlist(account.id);
    // A reinstall is admitted again, but never back onto a SlopKit runtime.
    const invite = await store.invitedAccount(account.id);
    if (invite) await store.invite({ accountId: account.id, login: invite.login, runtime: null });
    registry.invalidate();
    console.log(`relay: hosted ${login} uninstalled${removed ? `, tenant ${tenantId} removed` : ""}`);
    return { outcome: "uninstalled", status: 204, body: "" };
  }
  // Invites are kept by account id: a login renamed and registered again by
  // another account is not the invited account.
  // An account approved from the waitlist has a tenant and no invite: it
  // stays admitted.
  const invite = await store.invitedAccount(account.id);
  const admitted = !!invite || (await store.list()).some((t) => t.id === tenantId);
  if (!admitted) {
    const installationId = Number(payload.installation?.id);
    if (Number.isSafeInteger(installationId) && installationId > 0) {
      await store.putWaitlist({ login, installationId, accountId: account.id });
    }
    console.log(`relay: hosted ${login} is not invited; waitlisted`);
    return { outcome: "waitlisted", status: 202, body: "waitlisted" };
  }
  if (event === "installation" && action === "suspend") {
    await store.setSuspended(tenantId, true);
    registry.invalidate();
    console.log(`relay: hosted ${login} ${event}.${action} -> tenant ${tenantId}`);
    return { outcome: "suspended", status: 204, body: "" };
  }
  const choice = invite?.runtime ?? null;
  const offered = hostedRuntimesFromEnv(env);
  const entry = choice ? offered.find((r) => `${SLOPKIT_PREFIX}${r.name}` === choice) : undefined;
  if (choice && !entry) console.log(`relay: hosted ${login} invite names runtime ${choice}, which is not offered; admitted without one`);
  await admitAccount(store, app, account, entry ? slopkitRegistration(entry) : null);
  // An invite's runtime is used once, by the admission that creates the tenant.
  if (choice && invite) await store.invite({ accountId: account.id, login: invite.login, runtime: null });
  registry.invalidate();
  console.log(`relay: hosted ${login} ${event}.${action} -> tenant ${tenantId}`);
  return { outcome: "admitted", status: 204, body: "" };
}

/** Answer an installation decision with the shared reply helper its status names. */
function answerInstallation(res: ServerResponse, answer: InstallationAnswer): void {
  if (answer.status === 204) ackOnce(res);
  else if (answer.status === 400) sendBody(res, answer.status, answer.body);
  else sendText(res, answer.status, answer.body);
}

/**
 * `POST /hooks/github/app` — every delivery of the hosted App, in hosted
 * mode. Installation events go through `decideInstallation`; every other
 * delivery finds the account's tenant and connection and hands the delivery to
 * that repository's handler.
 */
export function createHostedAppHandler(deps: HostedAppRouteDeps): RouteHandler {
  const { env, store, secrets, registry, handlers } = deps;
  return async (req, res, url) => {
    if (url.pathname !== "/hooks/github/app") return false;
    if (req.method !== "POST") {
      sendBody(res, 404, "not found");
      return true;
    }
    const app = hostedAppFromEnv(env);
    if ("missing" in app) {
      handlers.unavailable(res, "app", new Error(`hosted App not configured: ${app.missing.join(", ")} unset`));
      return true;
    }
    if (!store) {
      handlers.unavailable(res, "app", new Error("hosted relay has no database"));
      return true;
    }
    const raw = await readWebhookBody(req, res);
    if (raw === null) return true;
    let secret: string | null;
    try {
      secret = await secrets.get(app.webhookSecretRef);
    } catch (error) {
      handlers.unavailable(res, "app", error);
      return true;
    }
    if (
      !secret ||
      !verifyGitHubSignature(secret, raw, String(req.headers["x-hub-signature-256"] ?? ""))
    ) {
      sendText(res, 401, "unauthorized");
      return true;
    }
    let payload: GitHubDelivery;
    try {
      payload = JSON.parse(raw) as GitHubDelivery;
    } catch {
      sendBody(res, 400, "body is not JSON");
      return true;
    }
    const event = String(req.headers["x-github-event"] ?? "");
    try {
      if (event === "installation" || event === "installation_repositories") {
        answerInstallation(res, await decideInstallation({ store, app, registry, env, event, payload }));
        return true;
      }
      // Only installation events carry the account; any other delivery names
      // the repository (or organization) it is about, which belongs to the
      // account that installed the App.
      const account = deliveryAccount(payload);
      if (!account) {
        ackOnce(res);
        return true;
      }
      let tenantId: string;
      try {
        tenantId = hostedTenantId(account);
      } catch {
        sendText(res, 202, "no tenant");
        return true;
      }
      // A tenant still keyed by its login (`gh-<login>`) is found by nothing
      // here: `scripts/migrate-hosted-tenants.ts` moves it, before deploy.
      let tenant = (await registry.tenants()).find((t) => t.id === tenantId);
      if (tenant && (await refreshTenantName(store, tenant, account))) registry.invalidate();
      if (!tenant && (await store.invitedAccount(account.id))) {
        // Invited after it installed, and the invite could not admit it then.
        await admitAccount(store, app, account);
        registry.invalidate();
        tenant = (await registry.tenants()).find((t) => t.id === tenantId);
      }
      if (!tenant) {
        sendText(res, 202, "no tenant");
        return true;
      }
      if (tenant.suspended) {
        sendText(res, 202, "tenant suspended");
        return true;
      }
      const connection = tenant.connections.find((c) => c.forge === "github");
      if (!connection) {
        sendText(res, 202, "tenant has no GitHub connection");
        return true;
      }
      await handlers.deliver(req, res, connection, payload, raw, url.search);
    } catch (error) {
      handlers.unavailable(res, "app", error);
    }
    return true;
  };
}
