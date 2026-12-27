/**
 * The hosted relay's account routes, `/api/hosted/*`: admins approve and
 * pre-invite accounts and attach SlopKit runtimes; owners request a runtime
 * while waitlisted and set their own runtime after approval. Only an admin
 * ever puts a tenant on a SlopKit runtime.
 *
 * Every decision is made on numeric GitHub ids, never on logins: a tenant is
 * `gh-<account id>`, an owner is whoever GitHub says administers that id
 * (`ownedAccounts`), an admin is a user id in `KIT_HOSTED_ADMINS`. A login can
 * be renamed and registered again by someone else, so it only ever picks
 * among the accounts the caller already owns.
 *
 * Returns false for paths it does not own, and for every path when the relay
 * is not hosted. Every route answers 404 unless the console signs in with
 * GitHub (`KIT_CONSOLE_FORGE=github`).
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { BodyTooLarge, readBody } from "../http-body.ts";
import { GITHUB_API_URL, GitHubRequestError, githubRequest } from "../../src/github/http.ts";
import { requestOrigin } from "./app.ts";
import { oauthConfigFromEnv } from "./oauth.ts";
import type { ConsoleSession } from "./sessions.ts";
import {
  OWN_RUNTIME, SLOPKIT_PREFIX, admitAccount, hostedAdmins, hostedAppFromEnv, hostedRuntimesFromEnv,
  hostedAccountId, hostedTenantId, isHosted, waitlistedAccount, ownRuntimeRef, runtimeKind, setTenantRuntime, slopkitRegistration,
  type HostedAccount, type HostedRuntime,
} from "../../src/tenants/hosted.ts";
import { checkOwnRuntime, blockedNetsFromEnv, type RuntimeCheckDeps } from "../../src/tenants/runtime-check.ts";
import { ownedAccounts } from "../../src/tenants/ownership.ts";
import { loginKey, type TenantStore, type WaitlistEntry } from "../../src/tenants/store.ts";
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
  const apiUrl = (env.GITHUB_API_URL || GITHUB_API_URL).replace(/\/+$/, "");
  const offered = (): HostedRuntime[] => hostedRuntimesFromEnv(env);
  const isAdmin = (s: ConsoleSession) => hostedAdmins(env).has(s.userId);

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

  /** The accounts `s` may manage, by id; an admin's is not asked of GitHub. */
  const owned = (s: ConsoleSession): Promise<Map<number, string>> =>
    ownedAccounts({ token: s.accessToken, apiUrl, userId: s.userId, username: s.username }, deps.fetchFn);

  /**
   * The account a body names, one the caller owns: by `tenantId` (`gh-<id>`)
   * when given, else by a login among the caller's own accounts. 403 when the
   * caller owns no such account.
   */
  const ownedAccount = async (s: ConsoleSession, body: Record<string, unknown>): Promise<HostedAccount> => {
    const mine = await owned(s);
    if (body.tenantId !== undefined) {
      const id = hostedAccountId(String(body.tenantId));
      const login = id === null ? undefined : mine.get(id);
      if (id === null || login === undefined) throw new Refused(403, "not allowed");
      return { id, login };
    }
    const login = loginOf(body).toLowerCase();
    for (const [id, l] of mine) if (l === login) return { id, login: l };
    throw new Refused(403, "not allowed");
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

  const tenantById = async (tenantId: string) => (await store.list()).find((t) => t.id === tenantId);

  /** The waitlist row of account `id`; a row without an id belongs to nobody until the migration fills it in. */
  const waitlistFor = async (id: number): Promise<WaitlistEntry | undefined> =>
    (await store.waitlist()).find((w) => w.accountId === id);

  /** An admin's target tenant, by `tenantId`; 404 when there is none. */
  const adminTenant = async (body: Record<string, unknown>) => {
    const tenantId = String(body.tenantId ?? "");
    if (hostedAccountId(tenantId) === null) throw new Refused(400, "tenantId must be gh-<account id>");
    const tenant = await tenantById(tenantId);
    if (!tenant) throw new Refused(404, "no such tenant");
    return tenant;
  };

  /** The numeric id of the GitHub account `login` names now; 422 when there is none. */
  const githubAccountId = async (login: string, token: string): Promise<number> => {
    let body: { id?: unknown };
    try {
      body = await githubRequest<{ id?: unknown }>(
        { apiUrl, token, ...(deps.fetchFn ? { fetchFn: deps.fetchFn } : {}) },
        { path: `/users/${encodeURIComponent(login)}` },
      );
    } catch (error) {
      if (error instanceof GitHubRequestError && error.status === 404) throw new Refused(422, `no GitHub account ${login}`);
      throw error;
    }
    const id = Number(body.id);
    if (!Number.isSafeInteger(id) || id <= 0) throw new Error("GitHub user lookup: no id");
    return id;
  };

  const routes: Record<string, (req: IncomingMessage, s: ConsoleSession) => Promise<unknown>> = {
    "GET /api/hosted/me": async (_req, s) => {
      const [tenants, waitlist] = await Promise.all([store.list(), store.waitlist()]);
      // One GitHub listing per request, not one call per account.
      const admin = isAdmin(s);
      const ids = admin ? new Map<number, string>() : await owned(s);
      const mine = (id: number | null | undefined) => admin || (!!id && ids.has(id));
      const accounts = [];
      for (const w of waitlist) {
        if (mine(w.accountId)) {
          accounts.push({ login: w.login, tenantId: `gh-${w.accountId}`, state: "pending", request: {
            ...(w.requestedRuntime ? { runtime: w.requestedRuntime } : {}),
            ...(w.requestedRuntimeUrl ? { url: w.requestedRuntimeUrl } : {}),
          } });
        }
      }
      for (const t of tenants) {
        const id = hostedAccountId(t.id);
        if (id === null) continue;
        if (mine(id)) {
          accounts.push({ login: ids.get(id) ?? t.name, tenantId: t.id, state: "approved", runtime: runtimeKind(t), ...(t.suspended ? { suspended: true } : {}) });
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
      const account = await ownedAccount(s, body);
      const tenantId = hostedTenantId(account);
      if (await tenantById(tenantId)) throw new Refused(409, "this account is already approved; only SlopKit can change its SlopKit runtime");
      const entry = await waitlistFor(account.id);
      if (!entry) throw new Refused(409, "install the App first");
      const choice = body.runtime as { kind?: string; name?: string; url?: string; token?: string } | undefined;
      if (choice?.kind === "slopkit") {
        const reg = slopkitByName(`${SLOPKIT_PREFIX}${String(choice.name ?? "")}`);
        await store.setWaitlistRequest(account.id, { runtime: reg.name });
      } else if (choice?.kind === "own") {
        const reg = await ownRuntime(tenantId, choice.url, choice.token);
        await store.setWaitlistRequest(account.id, { runtime: OWN_RUNTIME, url: reg.url });
      } else {
        throw new Refused(400, "runtime.kind must be slopkit or own");
      }
      return { ok: true };
    },

    "POST /api/hosted/runtime": async (req, s) => {
      const body = await json(req);
      const tenant = await tenantById(hostedTenantId(await ownedAccount(s, body)));
      if (!tenant) throw new Refused(409, "this account is not approved yet");
      await setTenantRuntime(store, tenant.id, await ownRuntime(tenant.id, body.url, body.token));
      return { ok: true };
    },

    "POST /api/hosted/runtime/remove": async (req, s) => {
      const tenant = await tenantById(hostedTenantId(await ownedAccount(s, await json(req))));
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
      const id = Number(body.accountId);
      if (!Number.isSafeInteger(id) || id <= 0) throw new Refused(400, "accountId must be the row's GitHub account id");
      const entry = await waitlistFor(id);
      if (!entry) throw new Refused(409, "not on the waitlist");
      const account = waitlistedAccount(entry);
      if (!account) throw new Refused(409, "this row has no GitHub account id; run scripts/migrate-hosted-tenants.ts");
      const tenantId = hostedTenantId(account);
      const app = hostedAppFromEnv(env);
      if ("missing" in app) throw new Error(`hosted App not configured: ${app.missing.join(", ")}`);
      let runtime: RuntimeRegistration | null = null;
      if (body.runtime === OWN_RUNTIME) {
        if (entry.requestedRuntime !== OWN_RUNTIME || !entry.requestedRuntimeUrl) throw new Refused(422, "the account did not give its own runtime");
        const tokenRef = ownRuntimeRef(tenantId);
        if (!(await secrets.get(tokenRef))) throw new Refused(422, "the account's runtime token is missing");
        runtime = { name: OWN_RUNTIME, url: entry.requestedRuntimeUrl, tokenRef };
      } else if (body.runtime) {
        runtime = slopkitByName(body.runtime);
      }
      // Approval decides the runtime; a stale invite runtime must not outlive it.
      const invite = await store.invitedAccount(account.id);
      if (invite) await store.invite({ accountId: account.id, login: invite.login, runtime: null });
      const existed = await tenantById(tenantId);
      await admitAccount(store, app, account, runtime);
      // admitAccount attaches a runtime only to a tenant it creates.
      if (existed && runtime) await setTenantRuntime(store, tenantId, runtime);
      return { ok: true, tenantId };
    },

    "POST /api/hosted/admin/invite": async (req, s) => {
      requireAdmin(s);
      const body = await json(req);
      const login = loginOf(body);
      const runtime = body.runtime ? slopkitByName(body.runtime).name : null;
      // The invite admits the account this login names now, by id: whoever
      // takes the login over after a rename is not invited.
      const accountId = await githubAccountId(login, s.accessToken);
      if (await waitlistFor(accountId)) throw new Refused(409, "already waiting; use Approve");
      await store.invite({ accountId, login, runtime });
      return { ok: true, accountId };
    },

    "POST /api/hosted/admin/uninvite": async (req, s) => {
      requireAdmin(s);
      const body = await json(req);
      // An invite by its account id; one from before ids by its login.
      if (body.accountId !== undefined) {
        const id = Number(body.accountId);
        if (!Number.isSafeInteger(id) || id <= 0) throw new Refused(400, "accountId must be a GitHub account id");
        return { ok: await store.uninvite(id) };
      }
      return { ok: await store.uninvite(loginOf(body)) };
    },

    "POST /api/hosted/admin/runtime": async (req, s) => {
      requireAdmin(s);
      const body = await json(req);
      const tenant = await adminTenant(body);
      await setTenantRuntime(store, tenant.id, body.runtime ? slopkitByName(body.runtime) : null);
      return { ok: true };
    },

    "POST /api/hosted/admin/remove": async (req, s) => {
      requireAdmin(s);
      const tenant = await adminTenant(await json(req));
      const removed = await store.removeTenant(tenant.id);
      await store.uninvite(hostedAccountId(tenant.id)!);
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
