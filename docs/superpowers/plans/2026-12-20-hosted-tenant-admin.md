# Hosted Tenant Admin Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Admins approve and pre-invite accounts on the hosted relay from the console, and choose which Rig runtime each tenant uses; owners can set only their own runtime, never a SlopKit one after approval.

**Architecture:** New JSON routes under `/api/hosted/*`, served by the hosted router (`createRelayRouter` in `relay/server.ts`) before the console, because the router already holds the tenant store, registry and secret store. Policy lives in small modules under `src/tenants/` (runtime list, admin list, own-runtime checks, ownership) so the route module only wires them. The console front end (`relay/ui/app.js`) gets three hash views: `#/admin`, `#/settings`, `#/pending`.

**Tech Stack:** Node 24 with `--experimental-strip-types`, TypeScript, vitest, Postgres via `pg`, OpenBao KV v2 over HTTP, `node:net` `BlockList` and `node:dns/promises` for address checks.

**Spec:** `docs/superpowers/specs/2026-12-20-hosted-tenant-admin-design.md`

## Global Constraints

- Every new route answers 404 unless `KIT_HOSTED=1`.
- Signed out: 401 `{"error":"sign in required"}`. Not allowed: 403 `{"error":"not allowed"}`. Write routes also refuse a bad origin with 403 `{"error":"bad origin"}`.
- Only an admin attaches a SlopKit runtime (`KIT_HOSTED_RUNTIMES`). Owners may request one only while their account is on the waitlist; after approval they may set only their own runtime.
- An own runtime must be `https`, its host must not equal any SlopKit runtime's host, and none of its resolved addresses may be in `KIT_HOSTED_BLOCKED_NETS` or the always-blocked ranges (private, loopback, link-local, unique-local, CGNAT, unspecified, IPv4-mapped IPv6).
- The own runtime probe is `GET <url>/v1/sessions` with `Authorization: Bearer <token>`, `redirect: "manual"`, 5 s timeout; only 2xx passes.
- Tenant tokens are written to OpenBao at `tenant/gh-<login>/runtime/own`, field `token`; the database stores only `bao://tenant/gh-<login>/runtime/own#token`.
- Runtime registration names: `slopkit-<entry name>` for a SlopKit runtime, `own` for the owner's. A tenant has at most one; it is also its `defaultRuntime`.
- Database changes are additive (`alter table … add column if not exists`).
- Tests: `npx vitest run <file>`; whole suite `npm test`; types `npx tsc --noEmit -p .`.
- Commits: `git -c commit.gpgsign=false commit`, message ending with `Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>`.

---

### Task 1: Store columns for invite and waitlist runtimes, and an in-memory store

**Files:**
- Modify: `src/tenants/store.ts`
- Create: `src/tenants/memory-store.ts`
- Modify: `relay/router.test.ts:217-251` (the test's own fake gains the new methods)
- Test: `src/tenants/store.test.ts`, `src/tenants/memory-store.test.ts`

**Interfaces:**
- Produces:
  - `type InviteEntry = { login: string; runtime?: string; createdAt: string }`
  - `type WaitlistEntry` gains `requestedRuntime?: string; requestedRuntimeUrl?: string`
  - `TenantStore.invite(login: string, runtime?: string | null): Promise<void>` (an existing invite keeps its runtime unless one is given)
  - `TenantStore.invites(): Promise<InviteEntry[]>`
  - `TenantStore.inviteRuntime(login: string): Promise<string | null>`
  - `TenantStore.setWaitlistRequest(login: string, request: { runtime: string; url?: string } | null): Promise<boolean>`
  - `createMemoryTenantStore(): TenantStore & { tenants: Map<string, Tenant> }`

- [ ] **Step 1: Write the failing store tests** (append to `src/tenants/store.test.ts`)

```ts
describe("hosted invites and waitlist requests", () => {
  it("stores an invite's runtime and keeps it on a plain re-invite", async () => {
    const { db, calls } = fakeDb();
    const store = createTenantStore(db);
    await store.invite("Acme", "slopkit-shared");
    await store.invite("acme");
    const writes = calls.filter((c) => c.sql.includes("insert into agency_hosted_invite"));
    expect(writes[0]?.params).toEqual(["acme", "slopkit-shared"]);
    expect(writes[1]?.params).toEqual(["acme", null]);
    expect(writes[1]?.sql).toMatch(/coalesce\(excluded\.runtime, agency_hosted_invite\.runtime\)/);
  });

  it("lists invites with their runtime", async () => {
    const { db } = fakeDb({
      "from agency_hosted_invite order by": [
        { login: "acme", runtime: "slopkit-shared", created_at: new Date("2026-12-20T00:00:00Z") },
        { login: "bob", runtime: null, created_at: "2026-12-20T01:00:00Z" },
      ],
    });
    expect(await createTenantStore(db).invites()).toEqual([
      { login: "acme", runtime: "slopkit-shared", createdAt: "2026-12-20T00:00:00.000Z" },
      { login: "bob", createdAt: "2026-12-20T01:00:00Z" },
    ]);
  });

  it("records and clears a waitlist request", async () => {
    const { db, calls } = fakeDb({ "update agency_hosted_waitlist": [{ login: "acme" }] });
    const store = createTenantStore(db);
    expect(await store.setWaitlistRequest("acme", { runtime: "own", url: "https://rig.acme.test" })).toBe(true);
    await store.setWaitlistRequest("acme", null);
    const updates = calls.filter((c) => c.sql.includes("update agency_hosted_waitlist"));
    expect(updates[0]?.params).toEqual(["acme", "own", "https://rig.acme.test"]);
    expect(updates[1]?.params).toEqual(["acme", null, null]);
  });

  it("reads requested runtimes back from the waitlist", async () => {
    const { db } = fakeDb({
      "from agency_hosted_waitlist order by": [{
        login: "acme", installation_id: "7", created_at: "2026-12-20T00:00:00Z",
        requested_runtime: "own", requested_runtime_url: "https://rig.acme.test",
      }],
    });
    expect(await createTenantStore(db).waitlist()).toEqual([{
      login: "acme", installationId: 7, createdAt: "2026-12-20T00:00:00Z",
      requestedRuntime: "own", requestedRuntimeUrl: "https://rig.acme.test",
    }]);
  });
});
```

- [ ] **Step 2: Run them and see them fail**

Run: `npx vitest run src/tenants/store.test.ts`
Expected: FAIL (`store.invites is not a function`, wrong params).

- [ ] **Step 3: Implement in `src/tenants/store.ts`**

Append to `CREATE_TABLES` (before the closing backtick, keeping `;` separators):

```sql
;
alter table agency_hosted_invite add column if not exists runtime text;
alter table agency_hosted_waitlist add column if not exists requested_runtime text;
alter table agency_hosted_waitlist add column if not exists requested_runtime_url text
```

Types (next to `WaitlistEntry`):

```ts
/** A login invited before it installed the App, with the runtime an admin chose. */
export type InviteEntry = { login: string; runtime?: string; createdAt: string };

/** An account that installed the hosted App without an invite. */
export type WaitlistEntry = {
  login: string;
  installationId: number;
  createdAt: string;
  /** A SlopKit runtime name, or `own`, that the account asked for. */
  requestedRuntime?: string;
  /** The own runtime's URL, when `requestedRuntime` is `own`. */
  requestedRuntimeUrl?: string;
};
```

`TenantStore` additions:

```ts
  invite(login: string, runtime?: string | null): Promise<void>;
  invites(): Promise<InviteEntry[]>;
  /** The runtime an admin chose with the invite, or null. */
  inviteRuntime(login: string): Promise<string | null>;
  /** Record (or clear, with null) what a waitlisted account asked for. */
  setWaitlistRequest(login: string, request: { runtime: string; url?: string } | null): Promise<boolean>;
```

Implementations (replace `invite`, `waitlist`; add the rest):

```ts
    async invite(login, runtime) {
      const key = loginKey(login);
      await ensure();
      await db.query(
        `insert into agency_hosted_invite (login, runtime) values ($1, $2)
         on conflict (login) do update
           set runtime = coalesce(excluded.runtime, agency_hosted_invite.runtime)`,
        [key, runtime ?? null],
      );
    },

    async invites() {
      await ensure();
      const { rows } = await db.query<{ login: string; runtime: string | null; created_at: Date | string }>(
        "select login, runtime, created_at from agency_hosted_invite order by created_at, login",
      );
      return rows.map((row) => ({
        login: row.login,
        ...(row.runtime ? { runtime: row.runtime } : {}),
        createdAt: iso(row.created_at),
      }));
    },

    async inviteRuntime(login) {
      await ensure();
      const { rows } = await db.query<{ runtime: string | null }>(
        "select runtime from agency_hosted_invite where login = $1",
        [login.trim().toLowerCase()],
      );
      return rows[0]?.runtime ?? null;
    },

    async setWaitlistRequest(login, request) {
      await ensure();
      const { rows } = await db.query(
        `update agency_hosted_waitlist set requested_runtime = $2, requested_runtime_url = $3
          where login = $1 returning login`,
        [login.trim().toLowerCase(), request?.runtime ?? null, request?.url ?? null],
      );
      return rows.length > 0;
    },

    async waitlist() {
      await ensure();
      const { rows } = await db.query<{
        login: string;
        installation_id: string | number;
        created_at: Date | string;
        requested_runtime?: string | null;
        requested_runtime_url?: string | null;
      }>(
        `select login, installation_id, created_at, requested_runtime, requested_runtime_url
           from agency_hosted_waitlist order by created_at, login`,
      );
      return rows.map((row) => ({
        login: row.login,
        installationId: Number(row.installation_id),
        createdAt: iso(row.created_at),
        ...(row.requested_runtime ? { requestedRuntime: row.requested_runtime } : {}),
        ...(row.requested_runtime_url ? { requestedRuntimeUrl: row.requested_runtime_url } : {}),
      }));
    },
```

Module-level helper (below `loginKey`):

```ts
function iso(value: Date | string): string {
  return value instanceof Date ? value.toISOString() : String(value);
}
```

- [ ] **Step 4: Write the in-memory store and its test**

`src/tenants/memory-store.ts`:

```ts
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
  return {
    tenants,
    list: async () => [...tenants.values()].map((t) => structuredClone(t)),
    async putTenant(t) {
      const old = tenants.get(t.id);
      tenants.set(t.id, {
        id: t.id,
        name: t.name,
        connections: old?.connections ?? [],
        runtimes: old?.runtimes ?? [],
        ...(t.defaultRuntime ? { defaultRuntime: t.defaultRuntime } : {}),
        ...(old?.suspended ? { suspended: true } : {}),
      });
    },
    async putConnection(c) {
      fail(connectionProblem(c));
      const t = tenants.get(c.tenantId);
      if (!t) throw new Error(`no tenant ${c.tenantId}`);
      t.connections = [...t.connections.filter((x) => x.id !== c.id), c];
    },
    async putRuntime(tenantId, r) {
      fail(runtimeProblem(tenantId, r));
      const t = tenants.get(tenantId);
      if (!t) throw new Error(`no tenant ${tenantId}`);
      t.runtimes = [...t.runtimes.filter((x) => x.name !== r.name), { ...r, url: r.url.replace(/\/+$/, "") }];
    },
    removeTenant: async (id) => tenants.delete(id),
    async removeConnection(id) {
      for (const t of tenants.values()) {
        const before = t.connections.length;
        t.connections = t.connections.filter((c) => c.id !== id);
        if (t.connections.length < before) return true;
      }
      return false;
    },
    async removeRuntime(tenantId, name) {
      const t = tenants.get(tenantId);
      if (!t) return false;
      const before = t.runtimes.length;
      t.runtimes = t.runtimes.filter((r) => r.name !== name);
      return t.runtimes.length < before;
    },
    async setSuspended(id, suspended) {
      const t = tenants.get(id);
      if (!t) return false;
      if (suspended) t.suspended = true;
      else delete t.suspended;
      return true;
    },
    async invite(login, runtime) {
      const key = loginKey(login);
      const old = invites.get(key);
      const kept = runtime ?? old?.runtime;
      invites.set(key, { login: key, ...(kept ? { runtime: kept } : {}), createdAt: old?.createdAt ?? now() });
    },
    uninvite: async (login) => invites.delete(lower(login)),
    invited: async (login) => invites.has(lower(login)),
    invites: async () => [...invites.values()],
    inviteRuntime: async (login) => invites.get(lower(login))?.runtime ?? null,
    async putWaitlist(e) {
      const key = loginKey(e.login);
      const old = waitlist.get(key);
      waitlist.set(key, { ...old, login: key, installationId: e.installationId, createdAt: old?.createdAt ?? now() });
    },
    removeWaitlist: async (login) => waitlist.delete(lower(login)),
    waitlist: async () => [...waitlist.values()],
    async setWaitlistRequest(login, request) {
      const entry = waitlist.get(lower(login));
      if (!entry) return false;
      delete entry.requestedRuntime;
      delete entry.requestedRuntimeUrl;
      if (request) {
        entry.requestedRuntime = request.runtime;
        if (request.url) entry.requestedRuntimeUrl = request.url;
      }
      return true;
    },
  };
}
```

`src/tenants/memory-store.test.ts`:

```ts
import { describe, expect, it } from "vitest";
import { createMemoryTenantStore } from "./memory-store.ts";

describe("createMemoryTenantStore", () => {
  it("keeps an invite's runtime on a plain re-invite", async () => {
    const store = createMemoryTenantStore();
    await store.invite("Acme", "slopkit-shared");
    await store.invite("acme");
    expect(await store.inviteRuntime("ACME")).toBe("slopkit-shared");
  });

  it("records a request only for a waitlisted login", async () => {
    const store = createMemoryTenantStore();
    expect(await store.setWaitlistRequest("acme", { runtime: "own", url: "https://rig.acme.test" })).toBe(false);
    await store.putWaitlist({ login: "acme", installationId: 7 });
    expect(await store.setWaitlistRequest("acme", { runtime: "own", url: "https://rig.acme.test" })).toBe(true);
    expect((await store.waitlist())[0]).toMatchObject({ requestedRuntime: "own", requestedRuntimeUrl: "https://rig.acme.test" });
  });

  it("refuses a pasted token as a runtime reference", async () => {
    const store = createMemoryTenantStore();
    await store.putTenant({ id: "gh-acme", name: "acme" });
    await expect(store.putRuntime("gh-acme", { name: "own", url: "https://rig.acme.test", tokenRef: "rig_abc" }))
      .rejects.toThrow(/secret reference/);
  });
});
```

- [ ] **Step 5: Give the router test's fake the new methods**

In `relay/router.test.ts`, inside `memoryStore`'s `store` object, add:

```ts
      invites: () => Promise.resolve([...invited].map((login) => ({ login, createdAt: "2026-12-19T00:00:00.000Z" }))),
      inviteRuntime: () => Promise.resolve(null),
      setWaitlistRequest: () => Promise.resolve(false),
```

- [ ] **Step 6: Run the tests and types**

Run: `npx vitest run src/tenants relay/router.test.ts && npx tsc --noEmit -p .`
Expected: PASS, no type errors (any other `TenantStore` literal the compiler reports gets the same three methods).

- [ ] **Step 7: Commit**

```bash
git add src/tenants/store.ts src/tenants/store.test.ts src/tenants/memory-store.ts src/tenants/memory-store.test.ts relay/router.test.ts
git -c commit.gpgsign=false commit -m "tenants: invite and waitlist runtimes; an in-memory store for tests

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 2: SlopKit runtime list, admin list, and attaching a runtime

**Files:**
- Modify: `src/tenants/hosted.ts`
- Modify: `relay/server.ts:2172-2186` (admission uses the invite's runtime)
- Test: `src/tenants/hosted.test.ts`, `relay/router.test.ts`

**Interfaces:**
- Consumes: `TenantStore.inviteRuntime`, `createMemoryTenantStore` (Task 1).
- Produces:
  - `type HostedRuntime = { name: string; label: string; url: string; tokenRef: string; triggerTokenRef?: string }`
  - `hostedRuntimesFromEnv(env): HostedRuntime[]` (throws on malformed JSON or entries)
  - `hostedAdmins(env): Set<string>` (lowercased)
  - `SLOPKIT_PREFIX = "slopkit-"`, `OWN_RUNTIME = "own"`
  - `slopkitRegistration(entry: HostedRuntime): RuntimeRegistration`
  - `ownRuntimeRef(tenantId: string): string` → `bao://tenant/<tenantId>/runtime/own#token`
  - `setTenantRuntime(store: TenantStore, tenantId: string, runtime: RuntimeRegistration | null): Promise<void>`
  - `runtimeKind(tenant: Tenant): { kind: "slopkit" | "own" | "none"; name?: string; host?: string }`
  - `admitAccount(store, app, login, runtime?: RuntimeRegistration | null): Promise<string>`

- [ ] **Step 1: Write the failing tests** (append to `src/tenants/hosted.test.ts`)

```ts
import { createMemoryTenantStore } from "./memory-store.ts";
import {
  admitAccount, hostedAdmins, hostedRuntimesFromEnv, ownRuntimeRef, runtimeKind,
  setTenantRuntime, slopkitRegistration,
} from "./hosted.ts";

const shared = {
  name: "shared", label: "SlopKit shared", url: "https://rig-runtime.slopkit.dev",
  tokenRef: "bao://platform/runtime/shared#token", triggerTokenRef: "bao://platform/runtime/shared#trigger",
};

describe("hostedRuntimesFromEnv", () => {
  it("reads the list", () => {
    expect(hostedRuntimesFromEnv({ KIT_HOSTED_RUNTIMES: JSON.stringify([shared]) })).toEqual([shared]);
  });
  it("is empty when unset", () => {
    expect(hostedRuntimesFromEnv({})).toEqual([]);
  });
  it("refuses a raw token and a bad name", () => {
    expect(() => hostedRuntimesFromEnv({ KIT_HOSTED_RUNTIMES: JSON.stringify([{ ...shared, tokenRef: "rig_x" }]) }))
      .toThrow(/KIT_HOSTED_RUNTIMES/);
    expect(() => hostedRuntimesFromEnv({ KIT_HOSTED_RUNTIMES: JSON.stringify([{ ...shared, name: "Bad Name" }]) }))
      .toThrow(/KIT_HOSTED_RUNTIMES/);
  });
});

describe("hostedAdmins", () => {
  it("lowercases and splits", () => {
    expect([...hostedAdmins({ KIT_HOSTED_ADMINS: " Wito-Dev, other " })]).toEqual(["wito-dev", "other"]);
  });
});

describe("setTenantRuntime", () => {
  it("replaces every runtime and sets the default", async () => {
    const store = createMemoryTenantStore();
    await store.putTenant({ id: "gh-acme", name: "acme" });
    await setTenantRuntime(store, "gh-acme", { name: "own", url: "https://rig.acme.test", tokenRef: ownRuntimeRef("gh-acme") });
    await setTenantRuntime(store, "gh-acme", slopkitRegistration(shared));
    const [tenant] = await store.list();
    expect(tenant?.runtimes.map((r) => r.name)).toEqual(["slopkit-shared"]);
    expect(tenant?.defaultRuntime).toBe("slopkit-shared");
    expect(runtimeKind(tenant!)).toEqual({ kind: "slopkit", name: "shared", host: "rig-runtime.slopkit.dev" });
  });

  it("clears with null", async () => {
    const store = createMemoryTenantStore();
    await store.putTenant({ id: "gh-acme", name: "acme" });
    await setTenantRuntime(store, "gh-acme", slopkitRegistration(shared));
    await setTenantRuntime(store, "gh-acme", null);
    const [tenant] = await store.list();
    expect(tenant?.runtimes).toEqual([]);
    expect(tenant?.defaultRuntime).toBeUndefined();
    expect(runtimeKind(tenant!)).toEqual({ kind: "none" });
  });
});

describe("admitAccount with a runtime", () => {
  it("attaches the runtime", async () => {
    const store = createMemoryTenantStore();
    const id = await admitAccount(store, app, "acme", slopkitRegistration(shared));
    const [tenant] = await store.list();
    expect(id).toBe("gh-acme");
    expect(tenant?.defaultRuntime).toBe("slopkit-shared");
  });

  it("keeps an existing runtime when none is given", async () => {
    const store = createMemoryTenantStore();
    await admitAccount(store, app, "acme", slopkitRegistration(shared));
    await admitAccount(store, app, "acme");
    expect((await store.list())[0]?.defaultRuntime).toBe("slopkit-shared");
  });
});
```

(`app` is the `HostedApp` fixture already defined at the top of `hosted.test.ts`; if it is named differently there, use that name.)

- [ ] **Step 2: Run and see it fail**

Run: `npx vitest run src/tenants/hosted.test.ts`
Expected: FAIL (missing exports).

- [ ] **Step 3: Implement in `src/tenants/hosted.ts`**

Add imports: `import { parseSecretRef } from "./secrets.ts";` and `import type { RuntimeRegistration, Tenant } from "./types.ts";` (merge with the existing type import).

```ts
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
    bad("not JSON");
  }
  if (!Array.isArray(list)) bad("expected a JSON array");
  return (list as unknown[]).map((item, i) => {
    const e = item as Partial<HostedRuntime>;
    if (!e || typeof e.name !== "string" || !RUNTIME_NAME.test(e.name)) bad(`entry ${i}: name must be lowercase letters, digits and dashes`);
    let url: URL;
    try {
      url = new URL(String(e.url));
    } catch {
      return bad(`entry ${i}: url is not a URL`);
    }
    if (url.protocol !== "https:") bad(`entry ${i}: url must be https`);
    for (const key of ["tokenRef", "triggerTokenRef"] as const) {
      if (e[key] === undefined && key === "triggerTokenRef") continue;
      try {
        parseSecretRef(String(e[key]));
      } catch {
        bad(`entry ${i}: ${key} must be a secret reference`);
      }
    }
    return {
      name: e.name as string,
      label: typeof e.label === "string" && e.label.trim() ? e.label.trim() : (e.name as string),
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
```

Change `admitAccount`:

```ts
export async function admitAccount(
  store: TenantStore,
  app: HostedApp,
  login: string,
  runtime?: RuntimeRegistration | null,
): Promise<string> {
  const connection = hostedConnection(login, app);
  const existing = (await store.list()).find((tenant) => tenant.id === connection.tenantId);
  if (!existing) await store.putTenant({ id: connection.tenantId, name: login.trim() });
  await store.putConnection(connection);
  if (existing) await store.setSuspended(connection.tenantId, false);
  if (runtime) await setTenantRuntime(store, connection.tenantId, runtime);
  await store.removeWaitlist(login);
  return connection.tenantId;
}
```

Note: `putTenant` overwrites `default_runtime`; that is why `setTenantRuntime` re-reads the tenant and writes its name and default together.

- [ ] **Step 4: Use the invite's runtime at install** in `relay/server.ts` (the `else` branch at ~2184)

```ts
    } else {
      const choice = await store.inviteRuntime(login);
      const offered = hostedRuntimesFromEnv(env);
      const entry = choice ? offered.find((r) => `${SLOPKIT_PREFIX}${r.name}` === choice) : undefined;
      if (choice && !entry) console.log(`relay: hosted ${login} invite names runtime ${choice}, which is not offered; admitted without one`);
      await admitAccount(store, app, login, entry ? slopkitRegistration(entry) : null);
    }
```

Import `hostedRuntimesFromEnv`, `slopkitRegistration`, `SLOPKIT_PREFIX` from `../src/tenants/hosted.ts` next to `admitAccount`.

Add a router test (in the hosted `describe` of `relay/router.test.ts`) that an invite carrying `slopkit-shared` produces a tenant whose `defaultRuntime` is `slopkit-shared`: set `hostedEnv.KIT_HOSTED_RUNTIMES` to `JSON.stringify([shared])` for this test, swap the test's `memoryStore` for `createMemoryTenantStore()`, call `store.invite("acme", "slopkit-shared")`, deliver the signed `installation.created` fixture the existing tests use, then assert `(await store.list())[0].defaultRuntime === "slopkit-shared"`.

- [ ] **Step 5: Run**

Run: `npx vitest run src/tenants relay/router.test.ts && npx tsc --noEmit -p .`
Expected: PASS.

- [ ] **Step 6: Commit**

```bash
git add src/tenants/hosted.ts src/tenants/hosted.test.ts relay/server.ts relay/router.test.ts
git -c commit.gpgsign=false commit -m "hosted: SlopKit runtime list, admins, and admitting with a runtime

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 3: Writing a secret to OpenBao

**Files:**
- Modify: `src/tenants/secrets.ts`
- Test: `src/tenants/secrets.test.ts`

**Interfaces:**
- Produces: `SecretStore.put?(ref: string, value: string): Promise<void>` — implemented by `baoSecretStore` and passed through by `secretStoreFromEnv` for `bao://` only.

- [ ] **Step 1: Failing test** (append; reuse the file's existing fetch-recording helper if there is one, else this one)

```ts
describe("baoSecretStore.put", () => {
  it("writes one field and drops the cached read", async () => {
    const calls: Array<{ url: string; init?: RequestInit }> = [];
    let stored = "old";
    const fetchFn = (async (url: string, init?: RequestInit) => {
      calls.push({ url, init });
      if (init?.method === "POST") {
        stored = (JSON.parse(String(init.body)) as { data: { token: string } }).data.token;
        return new Response("{}", { status: 200 });
      }
      return new Response(JSON.stringify({ data: { data: { token: stored } } }), { status: 200 });
    }) as typeof fetch;
    const store = baoSecretStore({ address: "http://bao:8200", token: "t" }, { fetch: fetchFn });
    expect(await store.get("bao://tenant/gh-acme/runtime/own#token")).toBe("old");
    await store.put!("bao://tenant/gh-acme/runtime/own#token", "new");
    expect(await store.get("bao://tenant/gh-acme/runtime/own#token")).toBe("new");
    const post = calls.find((c) => c.init?.method === "POST")!;
    expect(post.url).toBe("http://bao:8200/v1/secret/data/tenant/gh-acme/runtime/own");
    expect(JSON.parse(String(post.init?.body))).toEqual({ data: { token: "new" } });
  });

  it("refuses env:// through secretStoreFromEnv", async () => {
    const store = secretStoreFromEnv({ BAO_ADDR: "http://bao:8200", BAO_TOKEN: "t" });
    await expect(store.put!("env://X", "v")).rejects.toThrow(/only bao:\/\//);
  });
});
```

- [ ] **Step 2: Run** — `npx vitest run src/tenants/secrets.test.ts` → FAIL (`put` undefined).

- [ ] **Step 3: Implement**

Interface:

```ts
export interface SecretStore {
  get(ref: string): Promise<string | null>;
  /** Write a value; only stores that can write have it (OpenBao). */
  put?(ref: string, value: string): Promise<void>;
}
```

In `baoSecretStore`, factor the URL and token-retry used by `read` into a helper and add `put`:

```ts
  const dataUrl = (path: string) =>
    `${address}/v1/${mount}/data/` + path.split("/").map(encodeURIComponent).join("/");

  async function send(url: string, init: RequestInit = {}): Promise<Response> {
    const go = async () =>
      doFetch(url, { ...init, headers: { ...headers(await clientToken()), ...(init.headers as Record<string, string> | undefined) } });
    let res = await go();
    if (res.status === 403 && !config.token && login) {
      login = null;
      res = await go();
    }
    return res;
  }
```

Use `send(dataUrl(path))` inside `read` in place of the two `doFetch` calls. Then in the returned object:

```ts
    async put(ref, value) {
      const parsed = parseSecretRef(ref);
      if (parsed.scheme !== "bao") throw new Error(`OpenBao secret store cannot write ${parsed.scheme}://`);
      const res = await send(dataUrl(parsed.path), {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ data: { [parsed.field]: value } }),
      });
      if (!res.ok) throw new Error(`OpenBao write ${parsed.path}: HTTP ${res.status}`);
      values.delete(parsed.path);
    },
```

In `secretStoreFromEnv`'s returned object:

```ts
    async put(ref, value) {
      const parsed = parseSecretRef(ref);
      if (parsed.scheme !== "bao") throw new Error(`${ref}: only bao:// references can be written`);
      if (!bao?.put) throw new Error(`${ref} needs OpenBao, but BAO_ADDR is not set`);
      await bao.put(ref, value);
    },
```

- [ ] **Step 4: Run** — `npx vitest run src/tenants/secrets.test.ts && npx tsc --noEmit -p .` → PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tenants/secrets.ts src/tenants/secrets.test.ts
git -c commit.gpgsign=false commit -m "secrets: write a bao:// value

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 4: Own runtime checks

**Files:**
- Create: `src/tenants/runtime-check.ts`
- Test: `src/tenants/runtime-check.test.ts`

**Interfaces:**
- Consumes: `HostedRuntime` (Task 2).
- Produces:
  - `type RuntimeCheckDeps = { lookup?: (host: string) => Promise<string[]>; fetch?: typeof fetch; timeoutMs?: number }`
  - `blockedNetsFromEnv(env): string[]` (CIDRs from `KIT_HOSTED_BLOCKED_NETS`)
  - `checkOwnRuntime(input: { url: string; token: string }, policy: { offered: HostedRuntime[]; blockedNets: string[] }, deps?: RuntimeCheckDeps): Promise<{ ok: true; url: string } | { ok: false; problem: string }>`

- [ ] **Step 1: Failing tests**

```ts
import { describe, expect, it } from "vitest";
import { checkOwnRuntime } from "./runtime-check.ts";

const offered = [{ name: "shared", label: "Shared", url: "https://rig-runtime.slopkit.dev", tokenRef: "bao://p#t" }];
const policy = { offered, blockedNets: ["51.255.95.233/32"] };
const ok200 = (async () => new Response("[]", { status: 200 })) as typeof fetch;
const deps = (addresses: string[], fetch = ok200) => ({ lookup: async () => addresses, fetch });

describe("checkOwnRuntime", () => {
  it("accepts a public https runtime that answers with the token", async () => {
    let auth = "";
    const fetch = (async (_url: string, init?: RequestInit) => {
      auth = (init?.headers as Record<string, string>).authorization;
      return new Response("[]", { status: 200 });
    }) as typeof fetch;
    expect(await checkOwnRuntime({ url: "https://rig.acme.test/", token: "tok" }, policy, deps(["203.0.113.9"], fetch)))
      .toEqual({ ok: true, url: "https://rig.acme.test" });
    expect(auth).toBe("Bearer tok");
  });

  it("refuses http", async () => {
    expect(await checkOwnRuntime({ url: "http://rig.acme.test", token: "t" }, policy, deps(["203.0.113.9"])))
      .toEqual({ ok: false, problem: "the runtime URL must be https" });
  });

  it("refuses a SlopKit runtime's host", async () => {
    const r = await checkOwnRuntime({ url: "https://RIG-RUNTIME.slopkit.dev", token: "t" }, policy, deps(["203.0.113.9"]));
    expect(r).toEqual({ ok: false, problem: "that host is a SlopKit runtime; ask SlopKit to attach it" });
  });

  it.each([
    ["51.255.95.233"], ["10.0.0.5"], ["127.0.0.1"], ["169.254.1.1"], ["100.64.0.1"],
    ["::1"], ["fd00::1"], ["fe80::1"], ["::ffff:10.0.0.5"],
  ])("refuses an address in a blocked network (%s)", async (address) => {
    const r = await checkOwnRuntime({ url: "https://rig.acme.test", token: "t" }, policy, deps(["203.0.113.9", address]));
    expect(r).toEqual({ ok: false, problem: "the runtime's host resolves to a blocked network" });
  });

  it("refuses a host that does not resolve", async () => {
    const r = await checkOwnRuntime({ url: "https://rig.acme.test", token: "t" }, policy, deps([]));
    expect(r).toEqual({ ok: false, problem: "the runtime's host does not resolve" });
  });

  it("refuses a runtime that rejects the token or redirects", async () => {
    for (const status of [401, 302]) {
      const fetch = (async () => new Response("", { status })) as typeof fetch;
      const r = await checkOwnRuntime({ url: "https://rig.acme.test", token: "t" }, policy, deps(["203.0.113.9"], fetch));
      expect(r).toEqual({ ok: false, problem: `the runtime answered GET /v1/sessions with HTTP ${status}` });
    }
  });

  it("refuses an empty token", async () => {
    expect(await checkOwnRuntime({ url: "https://rig.acme.test", token: " " }, policy, deps(["203.0.113.9"])))
      .toEqual({ ok: false, problem: "the runtime token is empty" });
  });
});
```

- [ ] **Step 2: Run** — `npx vitest run src/tenants/runtime-check.test.ts` → FAIL (module missing).

- [ ] **Step 3: Implement `src/tenants/runtime-check.ts`**

```ts
/**
 * Checks an owner's own Rig runtime before the hosted relay saves it: https,
 * not a SlopKit runtime's host, no address on a blocked network, and the
 * runtime accepts the token. The address check keeps tenants from pointing the
 * relay at agentix or at anything internal.
 *
 * Addresses are checked when the runtime is saved, not on every wake.
 */
import { lookup as dnsLookup } from "node:dns/promises";
import { BlockList, isIP } from "node:net";
import type { HostedRuntime } from "./hosted.ts";

export type RuntimeCheckDeps = {
  lookup?: (host: string) => Promise<string[]>;
  fetch?: typeof fetch;
  timeoutMs?: number;
};

/** Always refused, whatever the deploy configures. */
const ALWAYS_BLOCKED = [
  "0.0.0.0/8", "10.0.0.0/8", "100.64.0.0/10", "127.0.0.0/8", "169.254.0.0/16",
  "172.16.0.0/12", "192.168.0.0/16", "::/128", "::1/128", "fc00::/7", "fe80::/10",
];

export function blockedNetsFromEnv(env: NodeJS.ProcessEnv = process.env): string[] {
  return (env.KIT_HOSTED_BLOCKED_NETS ?? "").split(",").map((s) => s.trim()).filter(Boolean);
}

function blockList(extra: string[]): BlockList {
  const list = new BlockList();
  for (const cidr of [...ALWAYS_BLOCKED, ...extra]) {
    const [net, bits] = cidr.split("/");
    const family = isIP(net ?? "") === 6 ? "ipv6" : "ipv4";
    list.addSubnet(net as string, Number(bits), family);
  }
  return list;
}

/** `::ffff:10.0.0.5` is checked as `10.0.0.5`. */
function unmapped(address: string): string {
  const m = /^::ffff:(\d+\.\d+\.\d+\.\d+)$/i.exec(address);
  return m ? (m[1] as string) : address;
}

async function defaultLookup(host: string): Promise<string[]> {
  try {
    return (await dnsLookup(host, { all: true, verbatim: true })).map((a) => a.address);
  } catch {
    return [];
  }
}

export async function checkOwnRuntime(
  input: { url: string; token: string },
  policy: { offered: HostedRuntime[]; blockedNets: string[] },
  deps: RuntimeCheckDeps = {},
): Promise<{ ok: true; url: string } | { ok: false; problem: string }> {
  const no = (problem: string) => ({ ok: false as const, problem });
  let url: URL;
  try {
    url = new URL(input.url.trim());
  } catch {
    return no("the runtime URL is not a URL");
  }
  if (url.protocol !== "https:") return no("the runtime URL must be https");
  if (!input.token.trim()) return no("the runtime token is empty");
  const host = url.hostname.toLowerCase().replace(/^\[|\]$/g, "");
  if (policy.offered.some((r) => new URL(r.url).hostname.toLowerCase() === host)) {
    return no("that host is a SlopKit runtime; ask SlopKit to attach it");
  }
  const addresses = isIP(host) ? [host] : await (deps.lookup ?? defaultLookup)(host);
  if (!addresses.length) return no("the runtime's host does not resolve");
  const blocked = blockList(policy.blockedNets);
  for (const raw of addresses) {
    const address = unmapped(raw);
    const family = isIP(address) === 6 ? "ipv6" : "ipv4";
    if (blocked.check(address, family)) return no("the runtime's host resolves to a blocked network");
  }
  const base = url.toString().replace(/\/+$/, "");
  let status: number;
  try {
    const res = await (deps.fetch ?? fetch)(`${base}/v1/sessions`, {
      headers: { authorization: `Bearer ${input.token.trim()}`, accept: "application/json" },
      redirect: "manual",
      signal: AbortSignal.timeout(deps.timeoutMs ?? 5_000),
    });
    status = res.status;
  } catch {
    return no("the runtime did not answer");
  }
  if (status < 200 || status > 299) return no(`the runtime answered GET /v1/sessions with HTTP ${status}`);
  return { ok: true, url: base };
}
```

- [ ] **Step 4: Run** — `npx vitest run src/tenants/runtime-check.test.ts && npx tsc --noEmit -p .` → PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tenants/runtime-check.ts src/tenants/runtime-check.test.ts
git -c commit.gpgsign=false commit -m "tenants: check an owner's own runtime before saving it

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 5: Who owns an account

**Files:**
- Create: `src/tenants/ownership.ts`
- Test: `src/tenants/ownership.test.ts`

**Interfaces:**
- Produces: `ownsAccount(input: { login: string; username: string; token: string; apiUrl: string }, fetchFn?: typeof fetch): Promise<boolean>` — true when `login` is the signed-in user, or an organization the user is an active admin of. Throws on a GitHub error other than 403/404.

- [ ] **Step 1: Failing tests**

```ts
import { describe, expect, it } from "vitest";
import { ownsAccount } from "./ownership.ts";

const api = "https://api.github.com";
const reply = (status: number, body: unknown = {}) =>
  (async () => new Response(JSON.stringify(body), { status })) as typeof fetch;

describe("ownsAccount", () => {
  it("is the user's own account, case-insensitively, without asking GitHub", async () => {
    const never = (async () => { throw new Error("no call expected"); }) as typeof fetch;
    expect(await ownsAccount({ login: "Wito-Dev", username: "wito-dev", token: "t", apiUrl: api }, never)).toBe(true);
  });

  it("is an org the user is an active admin of", async () => {
    let seen = "";
    const fetchFn = (async (url: string) => {
      seen = url;
      return new Response(JSON.stringify({ state: "active", role: "admin" }), { status: 200 });
    }) as typeof fetch;
    expect(await ownsAccount({ login: "acme", username: "bob", token: "t", apiUrl: api }, fetchFn)).toBe(true);
    expect(seen).toBe("https://api.github.com/user/memberships/orgs/acme");
  });

  it("refuses a plain member, a pending admin, and a stranger", async () => {
    const who = { login: "acme", username: "bob", token: "t", apiUrl: api };
    expect(await ownsAccount(who, reply(200, { state: "active", role: "member" }))).toBe(false);
    expect(await ownsAccount(who, reply(200, { state: "pending", role: "admin" }))).toBe(false);
    expect(await ownsAccount(who, reply(404))).toBe(false);
    expect(await ownsAccount(who, reply(403))).toBe(false);
  });

  it("throws when GitHub fails", async () => {
    await expect(ownsAccount({ login: "acme", username: "bob", token: "t", apiUrl: api }, reply(502)))
      .rejects.toThrow(/HTTP 502/);
  });
});
```

- [ ] **Step 2: Run** — FAIL (module missing).

- [ ] **Step 3: Implement `src/tenants/ownership.ts`**

```ts
/**
 * Who may manage a hosted account `gh-<login>`: the user `login` itself, or an
 * active owner (role `admin`) of the organization `login`, asked of GitHub with
 * the signed-in person's own token. Not cached: a removed owner loses access at
 * once.
 */
export async function ownsAccount(
  input: { login: string; username: string; token: string; apiUrl: string },
  fetchFn: typeof fetch = fetch,
): Promise<boolean> {
  const login = input.login.trim().toLowerCase();
  if (login === input.username.trim().toLowerCase()) return true;
  const res = await fetchFn(
    `${input.apiUrl.replace(/\/+$/, "")}/user/memberships/orgs/${encodeURIComponent(login)}`,
    {
      headers: {
        authorization: `Bearer ${input.token}`,
        accept: "application/vnd.github+json",
        "user-agent": "slopkit-agency",
      },
    },
  );
  if (res.status === 404 || res.status === 403) return false;
  if (!res.ok) throw new Error(`GitHub membership check: HTTP ${res.status}`);
  const body = await res.json() as { state?: string; role?: string };
  return body.state === "active" && body.role === "admin";
}
```

- [ ] **Step 4: Run** — `npx vitest run src/tenants/ownership.test.ts && npx tsc --noEmit -p .` → PASS.

- [ ] **Step 5: Commit**

```bash
git add src/tenants/ownership.ts src/tenants/ownership.test.ts
git -c commit.gpgsign=false commit -m "tenants: tell whether the signed-in person owns a hosted account

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 6: The `/api/hosted/*` routes

**Files:**
- Create: `relay/console/hosted-admin.ts`
- Modify: `relay/server.ts` (router: serve the routes when hosted, before `main`)
- Test: `relay/console/hosted-admin.test.ts`

**Interfaces:**
- Consumes: Tasks 1–5; `ConsoleSession` (`relay/console/sessions.ts`); `requestOrigin` (`relay/console/app.ts`); `resolveSession`, `sessionStoreFromEnv`, `oauthConfigFromEnv`; `readBody` (`relay/http-body.ts`).
- Produces: `createHostedAdmin(deps: HostedAdminDeps): (req, res, url) => Promise<boolean>`

```ts
export type HostedAdminDeps = {
  env: NodeJS.ProcessEnv;
  store: TenantStore;
  secrets: SecretStore;
  /** The signed-in person, or null. */
  session(req: IncomingMessage): Promise<ConsoleSession | null>;
  /** Called after any write, so the router's tenant registry re-reads. */
  invalidate(): void;
  publicOrigin: string;
  allowedOrigins?: string;
  fetchFn?: typeof fetch;
  checkDeps?: RuntimeCheckDeps;
};
```

Routes (JSON in, JSON out):

| Method + path | Who | Body | Result |
|---|---|---|---|
| `GET /api/hosted/me` | signed in | – | `{ admin, accounts: [{ login, tenantId, state: "pending" \| "approved", runtime: runtimeKind \| request, suspended? }], offered: [{ name, label }] }` — `offered` only when some account is pending |
| `POST /api/hosted/onboarding` | owner of a waitlisted login | `{ login, runtime: { kind: "slopkit", name } \| { kind: "own", url, token } }` | 200 `{ ok: true }` |
| `POST /api/hosted/runtime` | owner of an approved tenant, or admin | `{ login, url, token }` | own runtime set |
| `POST /api/hosted/runtime/remove` | owner or admin | `{ login }` | runtime cleared |
| `GET /api/hosted/admin` | admin | – | `{ waitlist, invites, tenants: [{ id, login, runtime: runtimeKind, suspended }], offered }` |
| `POST /api/hosted/admin/approve` | admin | `{ login, runtime: "slopkit-<name>" \| "own" \| null }` | tenant made |
| `POST /api/hosted/admin/invite` | admin | `{ login, runtime?: "slopkit-<name>" }` | invite saved |
| `POST /api/hosted/admin/uninvite` | admin | `{ login }` | removed |
| `POST /api/hosted/admin/runtime` | admin | `{ login, runtime: "slopkit-<name>" \| null }` | runtime set |
| `POST /api/hosted/admin/remove` | admin | `{ login }` | tenant removed |

- [ ] **Step 1: Failing tests** — `relay/console/hosted-admin.test.ts`

```ts
import { createServer, type IncomingMessage } from "node:http";
import type { AddressInfo } from "node:net";
import { afterEach, describe, expect, it } from "vitest";
import { createHostedAdmin } from "./hosted-admin.ts";
import { createMemoryTenantStore } from "../../src/tenants/memory-store.ts";
import type { SecretStore } from "../../src/tenants/secrets.ts";
import type { ConsoleSession } from "./sessions.ts";

const ORIGIN = "https://relay.cloud.test";
const shared = { name: "shared", label: "Shared", url: "https://rig-runtime.slopkit.dev", tokenRef: "bao://platform/runtime/shared#token" };
const env = {
  KIT_HOSTED: "1",
  KIT_HOSTED_ADMINS: "boss",
  KIT_HOSTED_RUNTIMES: JSON.stringify([shared]),
  KIT_GITHUB_APP_ID: "1",
  KIT_GITHUB_APP_SLUG: "slopkit",
  KIT_GITHUB_APP_KEY_REF: "bao://platform/github-app#private_key",
  KIT_GITHUB_APP_WEBHOOK_SECRET_REF: "bao://platform/github-app#webhook_secret",
};

const servers: Array<{ close(): void }> = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function setup(opts: { user?: string | null; orgAdmin?: boolean; envOverride?: NodeJS.ProcessEnv } = {}) {
  const store = createMemoryTenantStore();
  const written = new Map<string, string>();
  const secrets: SecretStore = {
    get: async (ref) => written.get(ref) ?? null,
    put: async (ref, value) => void written.set(ref, value),
  };
  const user = opts.user === undefined ? "boss" : opts.user;
  const session = async (_req: IncomingMessage): Promise<ConsoleSession | null> =>
    user ? { id: "s", userId: 1, username: user, accessToken: "gho_x", accessExpiresAt: Date.now() + 60_000 } : null;
  const github = (async () => new Response(JSON.stringify(
    opts.orgAdmin ? { state: "active", role: "admin" } : {},
  ), { status: opts.orgAdmin ? 200 : 404 })) as typeof fetch;
  const handle = createHostedAdmin({
    env: { ...env, ...opts.envOverride },
    store,
    secrets,
    session,
    invalidate: () => {},
    publicOrigin: ORIGIN,
    fetchFn: github,
    checkDeps: { lookup: async () => ["203.0.113.9"], fetch: (async () => new Response("[]", { status: 200 })) as typeof fetch },
  });
  const server = createServer(async (req, res) => {
    const url = new URL(req.url || "/", "http://x");
    if (!(await handle(req, res, url))) res.writeHead(599).end();
  });
  await new Promise<void>((r) => server.listen(0, r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, body?: unknown) => {
    const res = await fetch(base + path, body === undefined ? {} : {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, host: "relay.cloud.test", "x-forwarded-proto": "https" },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) as Record<string, unknown> | null };
  };
  return { store, written, call };
}

describe("hosted admin routes", () => {
  it("are 404 on a relay that is not hosted", async () => {
    const { call } = await setup({ envOverride: { KIT_HOSTED: "" } });
    expect((await call("/api/hosted/me")).status).toBe(599);
  });

  it("need a session", async () => {
    const { call } = await setup({ user: null });
    expect((await call("/api/hosted/me")).status).toBe(401);
  });

  it("keep /api/hosted/admin for admins", async () => {
    const { call } = await setup({ user: "carol" });
    expect((await call("/api/hosted/admin")).status).toBe(403);
    expect((await call("/api/hosted/admin/invite", { login: "acme" })).status).toBe(403);
  });

  it("refuse a write from another origin", async () => {
    const { call } = await setup();
    expect((await call("/api/hosted/admin/invite", { login: "acme" }, { origin: "https://evil.test" })).status).toBe(403);
  });

  it("let an admin invite with a SlopKit runtime and approve a waitlisted account", async () => {
    const { store, call } = await setup();
    expect((await call("/api/hosted/admin/invite", { login: "Acme", runtime: "slopkit-shared" })).status).toBe(200);
    expect(await store.inviteRuntime("acme")).toBe("slopkit-shared");
    await store.putWaitlist({ login: "bob", installationId: 9 });
    expect((await call("/api/hosted/admin/approve", { login: "bob", runtime: "slopkit-shared" })).status).toBe(200);
    const bob = (await store.list()).find((t) => t.id === "gh-bob");
    expect(bob?.defaultRuntime).toBe("slopkit-shared");
    expect(await store.waitlist()).toEqual([]);
  });

  it("refuse an admin's unknown runtime", async () => {
    const { call } = await setup();
    expect((await call("/api/hosted/admin/invite", { login: "acme", runtime: "slopkit-nope" })).status).toBe(422);
  });

  it("let a waitlisted owner request a SlopKit runtime, which the admin sees", async () => {
    const { store, call } = await setup({ user: "bob" });
    await store.putWaitlist({ login: "bob", installationId: 9 });
    expect((await call("/api/hosted/onboarding", { login: "bob", runtime: { kind: "slopkit", name: "shared" } })).status).toBe(200);
    expect((await store.waitlist())[0]?.requestedRuntime).toBe("slopkit-shared");
    expect((await store.list())).toEqual([]);
  });

  it("let a waitlisted owner request their own runtime; approval attaches it", async () => {
    const owner = await setup({ user: "bob" });
    await owner.store.putWaitlist({ login: "bob", installationId: 9 });
    expect((await owner.call("/api/hosted/onboarding", {
      login: "bob", runtime: { kind: "own", url: "https://rig.bob.test", token: "rig_tok" },
    })).status).toBe(200);
    expect(owner.written.get("bao://tenant/gh-bob/runtime/own#token")).toBe("rig_tok");
    expect((await owner.store.waitlist())[0]).toMatchObject({ requestedRuntime: "own", requestedRuntimeUrl: "https://rig.bob.test" });
  });

  it("refuse onboarding for an account that is not waitlisted or not theirs", async () => {
    const { store, call } = await setup({ user: "bob" });
    expect((await call("/api/hosted/onboarding", { login: "bob", runtime: { kind: "slopkit", name: "shared" } })).status).toBe(409);
    await store.putWaitlist({ login: "acme", installationId: 3 });
    expect((await call("/api/hosted/onboarding", { login: "acme", runtime: { kind: "slopkit", name: "shared" } })).status).toBe(403);
  });

  it("let an org owner set their own runtime after approval, never a SlopKit one", async () => {
    const { store, call } = await setup({ user: "bob", orgAdmin: true });
    await store.putTenant({ id: "gh-acme", name: "acme" });
    expect((await call("/api/hosted/runtime", { login: "acme", url: "https://rig.acme.test", token: "t" })).status).toBe(200);
    const acme = (await store.list())[0];
    expect(acme?.defaultRuntime).toBe("own");
    expect(acme?.runtimes[0]?.tokenRef).toBe("bao://tenant/gh-acme/runtime/own#token");
    expect((await call("/api/hosted/admin/runtime", { login: "acme", runtime: "slopkit-shared" })).status).toBe(403);
    expect((await call("/api/hosted/onboarding", { login: "acme", runtime: { kind: "slopkit", name: "shared" } })).status).toBe(409);
  });

  it("refuse an owner's runtime on a SlopKit host with 422 and the reason", async () => {
    const { store, call } = await setup({ user: "bob" });
    await store.putTenant({ id: "gh-bob", name: "bob" });
    const r = await call("/api/hosted/runtime", { login: "bob", url: "https://rig-runtime.slopkit.dev", token: "t" });
    expect(r.status).toBe(422);
    expect(r.body?.error).toMatch(/SlopKit runtime/);
  });

  it("refuse a plain org member", async () => {
    const { store, call } = await setup({ user: "bob", orgAdmin: false });
    await store.putTenant({ id: "gh-acme", name: "acme" });
    expect((await call("/api/hosted/runtime", { login: "acme", url: "https://rig.acme.test", token: "t" })).status).toBe(403);
  });

  it("show an owner their accounts on /me", async () => {
    const { store, call } = await setup({ user: "bob" });
    await store.putWaitlist({ login: "bob", installationId: 9 });
    const me = await call("/api/hosted/me");
    expect(me.body).toMatchObject({ admin: false, accounts: [{ login: "bob", state: "pending" }], offered: [{ name: "shared", label: "Shared" }] });
  });
});
```

`call` takes extra headers as its third argument; they override the defaults in the POST branch. Change its signature in `setup` to:

```ts
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, body === undefined ? {} : {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, host: "relay.cloud.test", "x-forwarded-proto": "https", ...headers },
      body: JSON.stringify(body),
    });
    return { status: res.status, body: await res.json().catch(() => null) as Record<string, unknown> | null };
  };
```

- [ ] **Step 2: Run** — `npx vitest run relay/console/hosted-admin.test.ts` → FAIL (module missing).

- [ ] **Step 3: Implement `relay/console/hosted-admin.ts`**

```ts
/**
 * The hosted relay's account routes, `/api/hosted/*`: admins approve and
 * pre-invite accounts and attach SlopKit runtimes; owners request a runtime
 * while waitlisted and set their own runtime after approval. Only an admin
 * ever puts a tenant on a SlopKit runtime.
 *
 * Returns false for paths it does not own, and for every path when the relay
 * is not hosted.
 */
import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody } from "../http-body.ts";
import { requestOrigin } from "./app.ts";
import type { ConsoleSession } from "./sessions.ts";
import {
  OWN_RUNTIME, SLOPKIT_PREFIX, admitAccount, hostedAdmins, hostedAppFromEnv, hostedRuntimesFromEnv,
  hostedTenantId, isHosted, ownRuntimeRef, runtimeKind, setTenantRuntime, slopkitRegistration,
  type HostedRuntime,
} from "../../src/tenants/hosted.ts";
import { checkOwnRuntime, blockedNetsFromEnv, type RuntimeCheckDeps } from "../../src/tenants/runtime-check.ts";
import { ownsAccount } from "../../src/tenants/ownership.ts";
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
  constructor(readonly status: number, message: string) {
    super(message);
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
    } catch { /* fall through */ }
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

  const tenantFor = async (login: string) =>
    (await store.list()).find((t) => t.id === hostedTenantId(login));

  const routes: Record<string, (req: IncomingMessage, s: ConsoleSession) => Promise<unknown>> = {
    "GET /api/hosted/me": async (_req, s) => {
      const [tenants, waitlist] = await Promise.all([store.list(), store.waitlist()]);
      const accounts = [];
      for (const w of waitlist) {
        if (await owns(s, w.login)) {
          accounts.push({ login: w.login, tenantId: hostedTenantId(w.login), state: "pending", request: {
            ...(w.requestedRuntime ? { runtime: w.requestedRuntime } : {}),
            ...(w.requestedRuntimeUrl ? { url: w.requestedRuntimeUrl } : {}),
          } });
        }
      }
      for (const t of tenants) {
        const login = t.id.replace(/^gh-/, "");
        if (await owns(s, login)) {
          accounts.push({ login, tenantId: t.id, state: "approved", runtime: runtimeKind(t), ...(t.suspended ? { suspended: true } : {}) });
        }
      }
      const pending = accounts.some((a) => a.state === "pending");
      return {
        admin: isAdmin(s),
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
        const reg = await ownRuntime(hostedTenantId(login), choice.url, choice.token);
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
          id: t.id, login: t.id.slice(3), runtime: runtimeKind(t), ...(t.suspended ? { suspended: true } : {}),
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
        runtime = { name: OWN_RUNTIME, url: entry.requestedRuntimeUrl, tokenRef: ownRuntimeRef(hostedTenantId(login)) };
      } else if (body.runtime) {
        runtime = slopkitByName(body.runtime);
      }
      await store.invite(login);
      await admitAccount(store, app, login, runtime);
      return { ok: true, tenantId: hostedTenantId(login) };
    },

    "POST /api/hosted/admin/invite": async (req, s) => {
      requireAdmin(s);
      const body = await json(req);
      const login = loginOf(body);
      const runtime = body.runtime ? slopkitByName(body.runtime).name : null;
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
      const removed = await store.removeTenant(hostedTenantId(login));
      await store.uninvite(login);
      return { ok: removed };
    },
  };

  return async function handleHostedAdmin(req: IncomingMessage, res: ServerResponse, url: URL): Promise<boolean> {
    if (!isHosted(env)) return false;
    const route = routes[`${(req.method || "GET").toUpperCase()} ${url.pathname.replace(/\/+$/, "")}`];
    if (!route) return false;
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
```

Note `GET /api/hosted/me` asks GitHub once per waitlisted/tenant login the user is not trivially the owner of. With few tenants this is fine; if `owns` throws (GitHub down) the route answers 503.

To keep `/me` cheap, `owns` returns early for the user's own login without a call (Task 5). Do not add caching.

- [ ] **Step 4: Wire it into the router** in `relay/server.ts` `createRelayRouter`

Add to the router's `opts` type:

```ts
    /** The console session, for the hosted account routes; tests inject one. */
    consoleSession?: (req: IncomingMessage) => Promise<ConsoleSession | null>;
```

After `const secrets = …`:

```ts
  const hostedAdmin = hosted && store
    ? createHostedAdmin({
      env,
      store,
      secrets,
      session: opts.consoleSession ?? ((req) => resolveSession(req, {
        env,
        store: sessionStoreFromEnv(env),
        oauth: oauthConfigFromEnv(env),
        publicOrigin: (env.RELAY_PUBLIC_ORIGIN || "").trim(),
      } as ConsoleDeps)),
      invalidate: () => registry.invalidate(),
      publicOrigin: (env.RELAY_PUBLIC_ORIGIN || "").trim(),
      allowedOrigins: (env.RELAY_ALLOWED_ORIGINS || "").trim(),
    })
    : null;
```

`resolveSession` only reads `store`, `oauth` and `fetchFn` from its deps; the cast is for the fields it ignores. Build the session store once (hoist `sessionStoreFromEnv(env)` into a `const` above) so the router does not open a pool per request.

In the returned handler, inside `if (hosted) { … }` after the `hostedClosed` check:

```ts
      if (hostedAdmin && url.pathname.startsWith("/api/hosted/")) {
        if (await hostedAdmin(req, res, url)) return;
      }
```

Imports: `createHostedAdmin` from `./console/hosted-admin.ts`; `sessionStoreFromEnv` from `./console/store-from-env.ts`; `oauthConfigFromEnv` from `./console/oauth.ts`; `type ConsoleSession` from `./console/sessions.ts` (skip any already imported).

Add one router test in `relay/router.test.ts`: with `hostedSetup()` plus `consoleSession: async () => null`, `GET /api/hosted/me` answers 401 (proves the wiring), and on a non-hosted router the same path falls through to `main` (not 401 from this module).

- [ ] **Step 5: Run** — `npx vitest run relay/console/hosted-admin.test.ts relay/router.test.ts && npx tsc --noEmit -p .` → PASS.

- [ ] **Step 6: Commit**

```bash
git add relay/console/hosted-admin.ts relay/console/hosted-admin.test.ts relay/server.ts relay/router.test.ts
git -c commit.gpgsign=false commit -m "relay: hosted account routes for admins and owners

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 7: Console views

**Files:**
- Modify: `relay/ui/app.js` (routes `admin`, `settings`, `pending`; render functions; actions)
- Modify: `relay/ui/styles.css` (only if a table or form class is missing; reuse existing classes first)
- Test: `relay/ui/hosted-views.test.ts` (render functions are pure string builders, tested in Node)

**Interfaces:**
- Consumes: the `/api/hosted/*` JSON from Task 6.
- Produces: exported pure functions in a new `relay/ui/hosted-views.js` (loaded by `index.html` before `app.js`, attached to `window.hostedViews`): `renderPending(me)`, `renderSettings(me)`, `renderAdmin(admin)`. `app.js` calls them and wires the buttons.

- [ ] **Step 1: Failing test** — `relay/ui/hosted-views.test.ts`

```ts
import { describe, expect, it } from "vitest";
// @ts-expect-error plain JS module
import { renderAdmin, renderPending, renderSettings } from "./hosted-views.js";

describe("hosted views", () => {
  it("pending: offers SlopKit runtimes and an own runtime form", () => {
    const html = renderPending({ accounts: [{ login: "bob", state: "pending", request: {} }], offered: [{ name: "shared", label: "SlopKit shared" }] });
    expect(html).toContain("Waiting for approval");
    expect(html).toContain('value="shared"');
    expect(html).toContain('name="url"');
  });

  it("settings: shows a SlopKit runtime read-only and offers only an own runtime", () => {
    const html = renderSettings({ accounts: [{ login: "bob", state: "approved", runtime: { kind: "slopkit", name: "shared", host: "rig-runtime.slopkit.dev" } }] });
    expect(html).toContain("Set by SlopKit");
    expect(html).not.toContain('name="slopkit"');
    expect(html).toContain('name="url"');
  });

  it("admin: waitlist rows start on the requested runtime", () => {
    const html = renderAdmin({
      waitlist: [{ login: "bob", installationId: 9, createdAt: "2026-12-20T00:00:00Z", requestedRuntime: "slopkit-shared" }],
      invites: [], tenants: [],
      offered: [{ id: "slopkit-shared", label: "SlopKit shared", host: "rig-runtime.slopkit.dev" }],
    });
    expect(html).toMatch(/<option value="slopkit-shared" selected>/);
  });

  it("escapes logins", () => {
    const html = renderAdmin({ waitlist: [{ login: "<x>", installationId: 1, createdAt: "" }], invites: [], tenants: [], offered: [] });
    expect(html).not.toContain("<x>");
  });
});
```

- [ ] **Step 2: Run** — `npx vitest run relay/ui/hosted-views.test.ts` → FAIL.

- [ ] **Step 3: Implement `relay/ui/hosted-views.js`**

```js
// Hosted relay account views. Pure string builders: app.js renders and wires them.
const esc = (v) => String(v ?? "")
  .replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;");

const ownForm = (login, action) => `
  <form class="hosted-form" data-action="${action}" data-login="${esc(login)}">
    <label>Runtime URL <input name="url" type="url" required placeholder="https://rig.example.com"></label>
    <label>Runtime token <input name="token" type="password" required autocomplete="off"></label>
    <button type="submit">Use my runtime</button>
  </form>`;

const runtimeText = (r) => !r || r.kind === "none"
  ? "No runtime: agents do not start."
  : r.kind === "slopkit"
  ? `SlopKit runtime <b>${esc(r.name)}</b> (${esc(r.host)}). Set by SlopKit.`
  : `Your runtime at <b>${esc(r.host)}</b>.`;

export function renderPending(me) {
  return (me.accounts || []).filter((a) => a.state === "pending").map((a) => `
    <section class="panel">
      <h2>${esc(a.login)}: Waiting for approval</h2>
      <p>SlopKit approves new accounts by hand. Choose where your agents should run; you can change it until approval.</p>
      ${a.request?.runtime ? `<p>Requested: <b>${esc(a.request.runtime === "own" ? `your runtime at ${a.request.url}` : a.request.runtime)}</b></p>` : ""}
      <form class="hosted-form" data-action="request-slopkit" data-login="${esc(a.login)}">
        <label>SlopKit runtime <select name="name">${(me.offered || []).map((o) =>
          `<option value="${esc(o.name)}">${esc(o.label)}</option>`).join("")}</select></label>
        <button type="submit">Request this runtime</button>
      </form>
      ${ownForm(a.login, "request-own")}
    </section>`).join("");
}

export function renderSettings(me) {
  return (me.accounts || []).filter((a) => a.state === "approved").map((a) => `
    <section class="panel">
      <h2>${esc(a.login)}</h2>
      <p>${runtimeText(a.runtime)}</p>
      ${ownForm(a.login, "set-own")}
      ${a.runtime && a.runtime.kind !== "none"
        ? `<button class="hosted-btn" data-action="remove-runtime" data-login="${esc(a.login)}">Remove runtime</button>` : ""}
    </section>`).join("") || "<p>No approved accounts.</p>";
}

const runtimeSelect = (offered, selected, withOwn) => `
  <select name="runtime">
    <option value="">No runtime</option>
    ${withOwn ? `<option value="own"${selected === "own" ? " selected" : ""}>Their own runtime</option>` : ""}
    ${offered.map((o) => `<option value="${esc(o.id)}"${o.id === selected ? " selected" : ""}>${esc(o.label)} (${esc(o.host)})</option>`).join("")}
  </select>`;

export function renderAdmin(a) {
  const offered = a.offered || [];
  return `
    <section class="panel"><h2>Waitlist</h2>
      ${(a.waitlist || []).map((w) => `
        <form class="hosted-form row" data-action="approve" data-login="${esc(w.login)}">
          <span class="mono">${esc(w.login)}</span>
          <span>installed ${esc(w.createdAt)}</span>
          <span>${w.requestedRuntime === "own" ? `asks for own runtime ${esc(w.requestedRuntimeUrl)}` : w.requestedRuntime ? `asks for ${esc(w.requestedRuntime)}` : "no request"}</span>
          ${runtimeSelect(offered, w.requestedRuntime, w.requestedRuntime === "own")}
          <button type="submit">Approve</button>
        </form>`).join("") || "<p>Nobody is waiting.</p>"}
    </section>
    <section class="panel"><h2>Invite before install</h2>
      <form class="hosted-form row" data-action="invite">
        <input name="login" required placeholder="GitHub login">
        ${runtimeSelect(offered, "", false)}
        <button type="submit">Invite</button>
      </form>
      ${(a.invites || []).map((i) => `
        <p class="row"><span class="mono">${esc(i.login)}</span> <span>${esc(i.runtime || "no runtime")}</span>
          <button class="hosted-btn" data-action="uninvite" data-login="${esc(i.login)}">Uninvite</button></p>`).join("")}
    </section>
    <section class="panel"><h2>Tenants</h2>
      ${(a.tenants || []).map((t) => `
        <form class="hosted-form row" data-action="set-slopkit" data-login="${esc(t.login)}">
          <span class="mono">${esc(t.id)}</span>
          <span>${t.runtime.kind === "none" ? "no runtime" : `${esc(t.runtime.kind)}: ${esc(t.runtime.host)}`}${t.suspended ? " (suspended)" : ""}</span>
          ${runtimeSelect(offered, t.runtime.kind === "slopkit" ? `slopkit-${t.runtime.name}` : "", false)}
          <button type="submit">Set runtime</button>
          <button type="button" class="hosted-btn" data-action="remove-tenant" data-login="${esc(t.login)}">Remove</button>
        </form>`).join("") || "<p>No tenants.</p>"}
    </section>`;
}

if (typeof window !== "undefined") window.hostedViews = { renderAdmin, renderPending, renderSettings };
```

Load it as a module in `relay/ui/index.html` before `app.js`: `<script type="module" src="/hosted-views.js"></script>`, and add `"/hosted-views.js": "hosted-views.js"` to `ASSETS` in `relay/console/app.ts`. If `app.js` is a classic script, read `window.hostedViews` lazily inside render (module scripts run deferred, after parsing, but before `load()` resolves its first fetch).

- [ ] **Step 4: Wire into `relay/ui/app.js`**

1. `parseRoute()`: before the inbox fallback add

```js
  if (parts[0] === "admin") return { name: "admin" };
  if (parts[0] === "settings") return { name: "settings" };
  if (parts[0] === "pending") return { name: "pending" };
```

2. In `load()`, right after `state.view = parseRoute();`:

```js
    state.hosted = await pull("/api/hosted/me").catch(() => null);
    if (state.hosted && state.hosted.accounts.some((a) => a.state === "pending") &&
        !state.hosted.accounts.some((a) => a.state === "approved") && !state.hosted.admin &&
        state.view.name === "inbox") {
      location.hash = "#/pending";
      state.view = { name: "pending" };
    }
    if (state.view.name === "admin") state.hostedAdmin = await pull("/api/hosted/admin");
```

(On a relay that is not hosted `/api/hosted/me` is not served, `pull` throws, and `state.hosted` stays null: no new UI appears.)

3. In `renderApp()`, where the main column is chosen from `state.view.name`, add:

```js
    if (state.view.name === "pending") main = window.hostedViews.renderPending(state.hosted || {});
    if (state.view.name === "settings") main = window.hostedViews.renderSettings(state.hosted || {});
    if (state.view.name === "admin") main = window.hostedViews.renderAdmin(state.hostedAdmin || {});
```

and in the rail, when `state.hosted` is set, links `#/settings` ("Settings") and, when `state.hosted.admin`, `#/admin` ("Admin"), using the rail's existing link markup.

4. One delegated handler (next to the existing click/submit listeners):

```js
async function hostedPost(path, body) {
  const res = await fetch(path, {
    method: "POST",
    credentials: "same-origin",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(body),
  });
  const out = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(out.error || `failed: ${res.status}`);
  return out;
}

async function hostedAction(action, login, data) {
  const runtime = data.get?.("runtime") || null;
  switch (action) {
    case "request-slopkit": return hostedPost("/api/hosted/onboarding", { login, runtime: { kind: "slopkit", name: data.get("name") } });
    case "request-own": return hostedPost("/api/hosted/onboarding", { login, runtime: { kind: "own", url: data.get("url"), token: data.get("token") } });
    case "set-own": return hostedPost("/api/hosted/runtime", { login, url: data.get("url"), token: data.get("token") });
    case "remove-runtime": return hostedPost("/api/hosted/runtime/remove", { login });
    case "approve": return hostedPost("/api/hosted/admin/approve", { login, runtime });
    case "invite": return hostedPost("/api/hosted/admin/invite", { login: data.get("login"), runtime });
    case "uninvite": return hostedPost("/api/hosted/admin/uninvite", { login });
    case "set-slopkit": return hostedPost("/api/hosted/admin/runtime", { login, runtime });
    case "remove-tenant":
      if (!confirm(`Remove tenant gh-${login} and its runtime?`)) return null;
      return hostedPost("/api/hosted/admin/remove", { login });
  }
  return null;
}

root.addEventListener("submit", async (event) => {
  const form = event.target.closest?.(".hosted-form");
  if (!form) return;
  event.preventDefault();
  try {
    await hostedAction(form.dataset.action, form.dataset.login, new FormData(form));
    state.notice = "Saved.";
  } catch (error) {
    state.notice = error.message;
  }
  await load();
});

root.addEventListener("click", async (event) => {
  const button = event.target.closest?.(".hosted-btn");
  if (!button) return;
  event.preventDefault();
  try {
    await hostedAction(button.dataset.action, button.dataset.login, new FormData());
    state.notice = "Saved.";
  } catch (error) {
    state.notice = error.message;
  }
  await load();
});
```

The browser sends `Origin` on these POSTs itself; do not set it by hand (the existing code's manual `origin` header is ignored by browsers).

- [ ] **Step 5: Run** — `npx vitest run relay/ui relay/console && npx tsc --noEmit -p .` → PASS.

- [ ] **Step 6: Try it locally** — start the relay against a scratch database with `KIT_HOSTED=1` (see `relay/README.md`, "Hosted mode"), or skip if no local Postgres; the route tests already cover the API. Load `/#/admin` signed in and check the three sections render.

- [ ] **Step 7: Commit**

```bash
git add relay/ui/hosted-views.js relay/ui/hosted-views.test.ts relay/ui/app.js relay/ui/index.html relay/console/app.ts relay/ui/styles.css
git -c commit.gpgsign=false commit -m "console: pending, settings and admin views for the hosted relay

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 8: CLI parity, config, docs

**Files:**
- Modify: `scripts/tenants.ts` (`invite <login> [--runtime slopkit-<name>]`)
- Modify: `deploy-cloud.nix` (`KIT_HOSTED_ADMINS`, `KIT_HOSTED_RUNTIMES`, `KIT_HOSTED_BLOCKED_NETS`)
- Modify: `relay/README.md` ("Hosted mode": admin, owners, runtimes, the routes table, the three settings)
- Modify: `CHANGELOG.md` (Unreleased → Added)
- Modify: `docs/superpowers/specs/2026-12-20-hosted-tenant-admin-design.md` (route paths are `/api/hosted/*`; registration names `slopkit-<name>` and `own`; `/admin` is the console view `#/admin`)

- [ ] **Step 1: CLI**

In `scripts/tenants.ts`, `case "invite":` parse an optional `--runtime <value>` from `args` and pass it: `await store.invite(login, runtime ?? null)`. When the login is on the waitlist and App settings are present, pass the matching `slopkitRegistration` to `admitAccount` (look it up with `hostedRuntimesFromEnv(process.env)`; refuse an unknown name with exit code 2). Update the usage comment at the top.

- [ ] **Step 2: `deploy-cloud.nix`** — in the app env next to the `KIT_GITHUB_APP_*` settings:

```nix
      KIT_HOSTED_ADMINS = "wito-dev";
      KIT_HOSTED_RUNTIMES = builtins.toJSON [
        {
          name = "shared";
          label = "SlopKit shared";
          url = "https://rig-runtime.slopkit.dev";
          tokenRef = "bao://platform/runtime/shared#token";
          triggerTokenRef = "bao://platform/runtime/shared#trigger";
        }
      ];
      # agentix's public address; private ranges are always refused.
      KIT_HOSTED_BLOCKED_NETS = "51.255.95.233/32";
```

Run `nix run nixpkgs#nixfmt -- deploy-cloud.nix` (Protector checks it).

- [ ] **Step 3: Docs and changelog** — README "Hosted mode": a "Accounts and runtimes" subsection with the who-may-do-what table from the spec and the three settings; CHANGELOG `### Added` line: "Hosted relay: admins approve and pre-invite accounts and attach SlopKit runtimes from the console; owners set their own runtime."

- [ ] **Step 4: Full check** — `npm test && npx tsc --noEmit -p .` → PASS.

- [ ] **Step 5: Commit**

```bash
git add scripts/tenants.ts deploy-cloud.nix relay/README.md CHANGELOG.md docs/superpowers/specs/2026-12-20-hosted-tenant-admin-design.md
git -c commit.gpgsign=false commit -m "hosted: runtime settings in the deploy, CLI --runtime, docs

Co-Authored-By: Claude Opus 5.5 <noreply@anthropic.com>"
```

---

### Task 9: OpenBao and rollout (operator steps, done by the session, not a subagent)

- [ ] **Step 1: nix-configs MR** — in a worktree under `~/Projects/nix-configs__worktrees/`, change policy `kit-relay-cloud` in `kubenix/services/openbao.nix` to:

```hcl
path "secret/data/tenant/*" {
  capabilities = ["read", "create", "update"]
}

path "secret/data/platform/github-app" {
  capabilities = ["read"]
}

path "secret/data/platform/runtime/*" {
  capabilities = ["read"]
}
```

Open the MR; after merge apply with `NIX_SECRETS_PATH=/home/wito/Projects/nix-secrets kubenix/reload-service.sh agentix-openbao`, and write the same policy live as `admin` (self-init does not re-run).

- [ ] **Step 2: Shared runtime secret** — as OpenBao `admin`, write `secret/platform/runtime/shared` with `token` (the Rig runtime API token kit-relay uses) and `trigger` (its agent webhook token), copied from kit-relay's env secret without printing them.

- [ ] **Step 3: Agency MR** — push `stack/hosted-tenant-admin`, open the MR with the spec and plan linked, auto-merge on green.

- [ ] **Step 4: Deploy and verify** — after merge run `deploy-cloud` then `wait-cloud` on main. Check: `/health` 200; signed in as `wito-dev`, `#/admin` lists `wito-dev`'s invite; an unauthenticated `GET /api/hosted/me` is 401; `POST /api/hosted/admin/invite` with a foreign `Origin` is 403.
