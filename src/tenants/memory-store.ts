/**
 * A TenantStore in memory, for tests of code that reads and writes tenants.
 * Mirrors the Postgres store's rules: ids and references are checked the same
 * way, logins are lowercased, the waitlist and invites are keyed by account
 * id, and a tenant's runtimes go with it.
 */
import { connectionProblem, loginKey, runtimeProblem, type InviteEntry, type TenantStore, type WaitlistEntry } from "./store.ts";
import type { Tenant } from "./types.ts";

export function createMemoryTenantStore(): TenantStore & { tenants: Map<string, Tenant> } {
  const tenants = new Map<string, Tenant>();
  const invites = new Map<number, InviteEntry>();
  const waitlist = new Map<number, WaitlistEntry>();
  const now = () => new Date().toISOString();
  const fail = (problem: string | null) => {
    if (problem) throw new Error(problem);
  };
  /** Run a synchronous body as a promise, so a throw becomes a rejection. */
  const run = <A extends unknown[], R>(body: (...args: A) => R) =>
    (...args: A): Promise<R> => new Promise<R>((resolve) => resolve(body(...args)));
  return {
    tenants,
    list: run(() => [...tenants.values()].map((t) => structuredClone(t))),
    putTenant: run((t) => {
      const old = tenants.get(t.id);
      tenants.set(t.id, {
        id: t.id,
        name: t.name,
        connections: old?.connections ?? [],
        runtimes: old?.runtimes ?? [],
        ...(t.defaultRuntime ? { defaultRuntime: t.defaultRuntime } : {}),
        ...(old?.suspended ? { suspended: true } : {}),
        createdAt: old?.createdAt ?? now(),
      });
    }),
    putConnection: run((c) => {
      fail(connectionProblem(c));
      const t = tenants.get(c.tenantId);
      if (!t) throw new Error(`no tenant ${c.tenantId}`);
      t.connections = [...t.connections.filter((x) => x.id !== c.id), c];
    }),
    putRuntime: run((tenantId, r) => {
      fail(runtimeProblem(tenantId, r));
      const t = tenants.get(tenantId);
      if (!t) throw new Error(`no tenant ${tenantId}`);
      t.runtimes = [...t.runtimes.filter((x) => x.name !== r.name), { ...r, url: r.url.replace(/\/+$/, "") }];
    }),
    removeTenant: run((id) => tenants.delete(id)),
    removeConnection: run((id) => {
      for (const t of tenants.values()) {
        const before = t.connections.length;
        t.connections = t.connections.filter((c) => c.id !== id);
        if (t.connections.length < before) return true;
      }
      return false;
    }),
    removeRuntime: run((tenantId, name) => {
      const t = tenants.get(tenantId);
      if (!t) return false;
      const before = t.runtimes.length;
      t.runtimes = t.runtimes.filter((r) => r.name !== name);
      return t.runtimes.length < before;
    }),
    setSuspended: run((id, suspended) => {
      const t = tenants.get(id);
      if (!t) return false;
      if (suspended) t.suspended = true;
      else delete t.suspended;
      return true;
    }),
    invite: run((e) => {
      const login = loginKey(e.login);
      fail(Number.isSafeInteger(e.accountId) && e.accountId > 0 ? null : `account id ${JSON.stringify(e.accountId)} is not a positive integer`);
      const old = invites.get(e.accountId);
      const kept = e.runtime === undefined ? old?.runtime : e.runtime;
      invites.set(e.accountId, {
        login,
        accountId: e.accountId,
        ...(kept ? { runtime: kept } : {}),
        createdAt: old?.createdAt ?? now(),
      });
    }),
    // Every row here has an id; a string names a row from before ids, of which there are none.
    uninvite: run((key) => typeof key === "number" && invites.delete(key)),
    invites: run(() => [...invites.values()]),
    invitedAccount: run((accountId) => invites.get(accountId) ?? null),
    putWaitlist: run((e) => {
      const login = loginKey(e.login);
      fail(Number.isSafeInteger(e.installationId) && e.installationId > 0 ? null : `installation id ${JSON.stringify(e.installationId)} is not a positive integer`);
      fail(Number.isSafeInteger(e.accountId) && e.accountId > 0 ? null : `account id ${JSON.stringify(e.accountId)} is not a positive integer`);
      const old = waitlist.get(e.accountId);
      waitlist.set(e.accountId, {
        ...old,
        login,
        installationId: e.installationId,
        accountId: e.accountId,
        createdAt: old?.createdAt ?? now(),
      });
    }),
    removeWaitlist: run((key) => typeof key === "number" && waitlist.delete(key)),
    waitlist: run(() => [...waitlist.values()]),
    setWaitlistRequest: run((accountId, request) => {
      const entry = waitlist.get(accountId);
      if (!entry) return false;
      delete entry.requestedRuntime;
      delete entry.requestedRuntimeUrl;
      if (request) {
        entry.requestedRuntime = request.runtime;
        if (request.url) entry.requestedRuntimeUrl = request.url;
      }
      return true;
    }),
  };
}
