/**
 * The hosted relay's account routes, `/api/hosted/*`: admins approve and
 * pre-invite accounts and attach SlopKit runtimes; owners request a runtime
 * while waitlisted and set their own runtime after approval. Only an admin
 * ever puts a tenant on a SlopKit runtime.
 *
 * Returns false for paths it does not own, and for every path when the relay
 * is not hosted. Every route answers 404 unless the console signs in with
 * GitHub (`KIT_CONSOLE_FORGE=github`).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { BodyTooLarge, readBody } from "../http-body.ts";
import { requestOrigin } from "./app.ts";
import { oauthConfigFromEnv } from "./oauth.ts";
import type { ConsoleSession } from "./sessions.ts";
import {
  OWN_RUNTIME, SLOPKIT_PREFIX, admitAccount, hostedAdmins, hostedAppFromEnv, hostedRuntimesFromEnv,
  hostedTenantByLogin, hostedTenantId, isHosted, legacyHostedTenantId, waitlistedAccount, ownRuntimeRef, runtimeKind, setTenantRuntime, slopkitRegistration,
  type HostedRuntime,
} from "../../src/tenants/hosted.ts";
import { checkOwnRuntime, blockedNetsFromEnv, type RuntimeCheckDeps } from "../../src/tenants/runtime-check.ts";
import { ownedOrgs, ownsAccount } from "../../src/tenants/ownership.ts";
import { loginKey, type TenantStore } from "../../src/tenants/store.ts";
import type { SecretStore } from "../../src/tenants/secrets.ts";
import type { RuntimeRegistration } from "../../src/tenants/types.ts";

export type HostedAdminDeps = {
  env: NodeJS.ProcessEnv;
  store: TenantStore;
  secrets: SecretStore;
  session(req: IncomingMessage): Promise<ConsoleSession | null>;
  invalidate(): void;
  publicOrigin: string;
  allowedOrigins?: string;
  fetchFn?: typeof fetch;
  checkDeps?: RuntimeCheckDeps;
};

/** A refusal with an HTTP status; anything else is a 503. */
class Refused extends Error {
  readonly status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

function send(res: ServerResponse, status: number, body: unknown): void {
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store" })
    .end(JSON.stringify(body));
}

export function createHostedAdmin(deps: HostedAdminDeps) {
  const { env, store, secrets } = deps;
  const apiUrl = (env.GITHUB_API_URL || "https://api.github.com").replace(/\/+$/, "");
  const offered = (): HostedRuntime[] => hostedRuntimesFromEnv(env);
  const isAdmin = (s: ConsoleSession) => hostedAdmins(env).has(s.username.toLowerCase());

  const sameOrigin = (req: IncomingMessage): boolean => {
    const origin = String(req.headers.origin || "").replace(/\/$/, "");
    if (origin) return origin === requestOrigin(req, deps);
    return String(req.headers["sec-fetch-site"] || "") === "same-origin";
  };

  const json = async (req: IncomingMessage): Promise<Record<string, unknown>> => {
    try {
      const parsed = JSON.parse(await readBody(req)) as unknown;
      if (parsed && typeof parsed === "object") return parsed as Record<string, unknown>;
    } catch (error) {
      if (error instanceof BodyTooLarge) throw new Refused(413, "body too large");
    }
    throw new Refused(400, "expected a JSON object");
  };

  const loginOf = (body: Record<string, unknown>): string => {
    try {
      return loginKey(String(body.login ?? ""));
    } catch {
      throw new Refused(400, "login is not a GitHub login");
    }
  };

  const owns = async (s: ConsoleSession, login: string): Promise<boolean> =>
    isAdmin(s) || ownsAccount({ login, username: s.username, token: s.accessToken, apiUrl }, deps.fetchFn);

  const requireOwner = async (s: ConsoleSession, login: string) => {
    if (!(await owns(s, login))) throw new Refused(403, "not allowed");
  };

  const requireAdmin = (s: ConsoleSession) => {
    if (!isAdmin(s)) throw new Refused(403, "not allowed");
  };

  /** A SlopKit registration by its `slopkit-<name>` id; 422 when not offered. */
  const slopkitByName = (name: unknown): RuntimeRegistration => {
    const entry = offered().find((r) => `${SLOPKIT_PREFIX}${r.name}` === name);
    if (!entry) throw new Refused(422, `runtime ${JSON.stringify(name)} is not offered`);
    return slopkitRegistration(entry);
  };

  /** Check an own runtime and store its token; returns the registration. */
  const ownRuntime = async (tenantId: string, url: unknown, token: unknown): Promise<RuntimeRegistration> => {
    const checked = await checkOwnRuntime(
      { url: String(url ?? ""), token: String(token ?? "") },
      { offered: offered(), blockedNets: blockedNetsFromEnv(env) },
      deps.checkDeps,
    );
    if (!checked.ok) throw new Refused(422, checked.problem);
    if (!secrets.put) throw new Error("the secret store cannot write");
    const ref = ownRuntimeRef(tenantId);
    await secrets.put(ref, String(token).trim());
    return { name: OWN_RUNTIME, url: checked.url, tokenRef: ref };
  };

  const tenantFor = async (login: string) => hostedTenantByLogin(await store.list(), login);
  /** The id a waitlisted login's tenant will have, for the refs written before it exists. */
  const futureTenantId = async (login: string) => {
    const entry = (await store.waitlist()).find((w) => w.login === login);
    if (!entry) throw new Refused(409, "install the App first");
    return hostedTenantId(await waitlistedAccount(entry, apiUrl, deps.fetchFn));
  };

  const routes: Record<string, (req: IncomingMessage, s: ConsoleSession) => Promise<unknown>> = {
    "GET /api/hosted/me": async (_req, s) => {
      const [tenants, waitlist] = await Promise.all([store.list(), store.waitlist()]);
      // One GitHub listing per request, not one call per account.
      const admin = isAdmin(s);
      const orgs = admin ? new Set<string>() : await ownedOrgs({ token: s.accessToken, apiUrl }, deps.fetchFn);
      const username = s.username.toLowerCase();
      const mine = (login: string) => admin || login.toLowerCase() === username || orgs.has(login.toLowerCase());
      const accounts = [];
      for (const w of waitlist) {
        if (mine(w.login)) {
          accounts.push({ login: w.login, ...(w.accountId ? { tenantId: `gh-${w.accountId}` } : {}), state: "pending", request: {
            ...(w.requestedRuntime ? { runtime: w.requestedRuntime } : {}),
            ...(w.requestedRuntimeUrl ? { url: w.requestedRuntimeUrl } : {}),
          } });
        }
      }
      for (const t of tenants) {
        if (!t.id.startsWith("gh-")) continue;
        const login = t.name;
        if (mine(login)) {
          accounts.push({ login, tenantId: t.id, state: "approved", runtime: runtimeKind(t), ...(t.suspended ? { suspended: true } : {}) });
        }
      }
      const pending = accounts.some((a) => a.state === "pending");
      return {
        admin,
        accounts,
        ...(pending ? { offered: offered().map(({ name, label }) => ({ name, label })) } : {}),
      };
    },

    "POST /api/hosted/onboarding": async (req, s) => {
      const body = await json(req);
      const login = loginOf(body);
      await requireOwner(s, login);
      if (await tenantFor(login)) throw new Refused(409, "this account is already approved; only SlopKit can change its SlopKit runtime");
      if (!(await store.waitlist()).some((w) => w.login === login)) throw new Refused(409, "install the App first");
      const choice = body.runtime as { kind?: string; name?: string; url?: string; token?: string } | undefined;
      if (choice?.kind === "slopkit") {
        const reg = slopkitByName(`${SLOPKIT_PREFIX}${String(choice.name ?? "")}`);
        await store.setWaitlistRequest(login, { runtime: reg.name });
      } else if (choice?.kind === "own") {
        const reg = await ownRuntime(await futureTenantId(login), choice.url, choice.token);
        await store.setWaitlistRequest(login, { runtime: OWN_RUNTIME, url: reg.url });
      } else {
        throw new Refused(400, "runtime.kind must be slopkit or own");
      }
      return { ok: true };
    },

    "POST /api/hosted/runtime": async (req, s) => {
      const body = await json(req);
      const login = loginOf(body);
      await requireOwner(s, login);
      const tenant = await tenantFor(login);
      if (!tenant) throw new Refused(409, "this account is not approved yet");
      await setTenantRuntime(store, tenant.id, await ownRuntime(tenant.id, body.url, body.token));
      return { ok: true };
    },

    "POST /api/hosted/runtime/remove": async (req, s) => {
      const login = loginOf(await json(req));
      await requireOwner(s, login);
      const tenant = await tenantFor(login);
      if (!tenant) throw new Refused(409, "this account is not approved yet");
      await setTenantRuntime(store, tenant.id, null);
      return { ok: true };
    },

    "GET /api/hosted/admin": async (_req, s) => {
      requireAdmin(s);
      const [tenants, waitlist, invites] = await Promise.all([store.list(), store.waitlist(), store.invites()]);
      return {
        waitlist,
        invites,
        tenants: tenants.filter((t) => t.id.startsWith("gh-")).map((t) => ({
          id: t.id, login: t.name, runtime: runtimeKind(t), ...(t.suspended ? { suspended: true } : {}),
        })),
        offered: offered().map(({ name, label, url }) => ({ id: `${SLOPKIT_PREFIX}${name}`, label, host: new URL(url).host })),
      };
    },

    "POST /api/hosted/admin/approve": async (req, s) => {
      requireAdmin(s);
      const body = await json(req);
      const login = loginOf(body);
      const entry = (await store.waitlist()).find((w) => w.login === login);
      if (!entry) throw new Refused(409, "not on the waitlist");
      const app = hostedAppFromEnv(env);
      if ("missing" in app) throw new Error(`hosted App not configured: ${app.missing.join(", ")}`);
      let runtime: RuntimeRegistration | null = null;
      if (body.runtime === OWN_RUNTIME) {
        if (entry.requestedRuntime !== OWN_RUNTIME || !entry.requestedRuntimeUrl) throw new Refused(422, "the account did not give its own runtime");
        // Onboarding stored it under the account's id, or (a row from before
        // ids) under its login.
        const byId = ownRuntimeRef(await futureTenantId(login));
        const tokenRef = (await secrets.get(byId)) ? byId : ownRuntimeRef(legacyHostedTenantId(login));
        if (!(await secrets.get(tokenRef))) throw new Refused(422, "the account's runtime token is missing");
        runtime = { name: OWN_RUNTIME, url: entry.requestedRuntimeUrl, tokenRef };
      } else if (body.runtime) {
        runtime = slopkitByName(body.runtime);
      }
      // Approval decides the runtime; a stale invite runtime must not outlive it.
      await store.invite(login, null);
      const existed = await tenantFor(login);
      const tenantId = await admitAccount(store, app, await waitlistedAccount(entry, apiUrl, deps.fetchFn), runtime);
      // admitAccount attaches a runtime only to a tenant it creates.
      if (existed && runtime) await setTenantRuntime(store, tenantId, runtime);
      return { ok: true, tenantId };
    },

    "POST /api/hosted/admin/invite": async (req, s) => {
      requireAdmin(s);
      const body = await json(req);
      const login = loginOf(body);
      const runtime = body.runtime ? slopkitByName(body.runtime).name : null;
      if ((await store.waitlist()).some((w) => w.login === login)) throw new Refused(409, "already waiting; use Approve");
      await store.invite(login, runtime);
      return { ok: true };
    },

    "POST /api/hosted/admin/uninvite": async (req, s) => {
      requireAdmin(s);
      return { ok: await store.uninvite(loginOf(await json(req))) };
    },

    "POST /api/hosted/admin/runtime": async (req, s) => {
      requireAdmin(s);
      const body = await json(req);
      const tenant = await tenantFor(loginOf(body));
      if (!tenant) throw new Refused(404, "no such tenant");
      await setTenantRuntime(store, tenant.id, body.runtime ? slopkitByName(body.runtime) : null);
      return { ok: true };
    },

    "POST /api/hosted/admin/remove": async (req, s) => {
      requireAdmin(s);
      const login = loginOf(await json(req));
      const tenant = await tenantFor(login);
      const removed = tenant ? await store.removeTenant(tenant.id) : false;
      await store.uninvite(login);
      return { ok: removed };
    },
  };

  return async function handleHostedAdmin(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (!isHosted(env)) return false;
    const route = routes[`${(req.method || "GET").toUpperCase()} ${url.pathname.replace(/\/+$/, "")}`];
    if (!route) return false;
    // Accounts are GitHub logins: ownership is asked of GitHub with the
    // signed-in person's token, so any other sign-in has no routes here.
    if (oauthConfigFromEnv(env)?.forge !== "github") {
      send(res, 404, { error: "not found" });
      return true;
    }
    const session = await deps.session(req);
    if (!session) {
      send(res, 401, { error: "sign in required" });
      return true;
    }
    if (req.method === "POST" && !sameOrigin(req)) {
      send(res, 403, { error: "bad origin" });
      return true;
    }
    try {
      const result = await route(req, session);
      if (req.method === "POST") deps.invalidate();
      send(res, 200, result);
    } catch (error) {
      if (error instanceof Refused) {
        send(res, error.status, { error: error.message });
      } else {
        console.error("relay: hosted admin failed", error);
        send(res, 503, { error: "unavailable; try again" });
      }
    }
    return true;
  };
}
