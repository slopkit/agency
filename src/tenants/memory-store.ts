/**
 * A TenantStore in memory, for tests of code that reads and writes tenants.
 * Mirrors the Postgres store's rules: ids and references are checked the same
 * way, logins are lowercased, and a tenant's runtimes go with it.
 */
import { connectionProblem, loginKey, runtimeProblem, type InviteEntry, type TenantStore, type WaitlistEntry } from "./store.ts";
import type { Tenant } from "./types.ts";

export function createMemoryTenantStore(): TenantStore & { tenants: Map<string, Tenant> } {
  const tenants = new Map<string, Tenant>();
  const invites = new Map<string, InviteEntry>();
  const waitlist = new Map<string, WaitlistEntry>();
  const now = () => new Date().toISOString();
  const lower = (login: string) => login.trim().toLowerCase();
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
    invite: run((login, runtime, accountId) => {
      const key = loginKey(login);
      const old = invites.get(key);
      const kept = runtime === undefined ? old?.runtime : runtime;
      const id = accountId ?? old?.accountId;
      invites.set(key, {
        login: key,
        ...(id ? { accountId: id } : {}),
        ...(kept ? { runtime: kept } : {}),
        createdAt: old?.createdAt ?? now(),
      });
    }),
    uninvite: run((login) => invites.delete(lower(login))),
    invites: run(() => [...invites.values()]),
    invitedAccount: run((accountId) => [...invites.values()].find((i) => i.accountId === accountId) ?? null),
    putWaitlist: run((e) => {
      const key = loginKey(e.login);
      const old = waitlist.get(key);
      const accountId = e.accountId ?? old?.accountId;
      waitlist.set(key, {
        ...old,
        login: key,
        installationId: e.installationId,
        ...(accountId ? { accountId } : {}),
        createdAt: old?.createdAt ?? now(),
      });
    }),
    removeWaitlist: run((login) => waitlist.delete(lower(login))),
    waitlist: run(() => [...waitlist.values()]),
    setWaitlistRequest: run((login, request) => {
      const entry = waitlist.get(lower(login));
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
