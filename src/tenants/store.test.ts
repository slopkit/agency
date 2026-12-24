import { describe, expect, it } from "vitest";
import { connectionProblem, createTenantStore, runtimeProblem, type Queryable } from "./store.ts";
import type { ForgeConnection } from "./types.ts";

const connection: ForgeConnection = {
  id: "acme-gl",
  tenantId: "acme",
  forge: "gitlab",
  apiUrl: "https://gitlab.acme.test/api/v4/",
  webUrl: "https://gitlab.acme.test",
  identityMode: "single",
  shared: { username: "project_9_bot_x", tokenRef: "bao://tenant/acme/gitlab#token" },
  webhookSecretRef: "bao://tenant/acme/gitlab#webhook",
};

function fakeDb(results: Record<string, unknown[]> = {}) {
  const calls: Array<{ sql: string; params?: unknown[] }> = [];
  const db: Queryable = {
    query: <R,>(sql: string, params?: unknown[]) => {
      calls.push({ sql, params });
      const key = Object.keys(results).find((k) => sql.includes(k));
      return Promise.resolve({ rows: (key ? results[key] : []) as R[] });
    },
  };
  return { db, calls };
}

describe("connectionProblem", () => {
  it("accepts a well-formed connection", () => {
    expect(connectionProblem(connection)).toBeNull();
  });

  it("refuses a raw token where a reference belongs", () => {
    expect(connectionProblem({
      ...connection,
      shared: { username: "x", tokenRef: "glpat-abcdef" },
    })).toMatch(/shared: expected a secret reference/);
  });

  it("takes a GitHub App id only on GitHub, and only a number", () => {
    const app = { username: "agency[bot]", tokenRef: "env://KEY", appId: "42" };
    expect(connectionProblem({ ...connection, shared: app })).toMatch(/not GitHub/);
    expect(connectionProblem({ ...connection, forge: "github", shared: app })).toBeNull();
    expect(connectionProblem({
      ...connection,
      forge: "github",
      shared: { ...app, appId: "agency" },
    })).toMatch(/numeric id/);
  });

  it("refuses bad ids, plain http, missing identities and unknown roles", () => {
    expect(connectionProblem({ ...connection, id: "Acme GL" })).toMatch(/connection id/);
    expect(connectionProblem({ ...connection, apiUrl: "http://gitlab.acme.test" })).toMatch(/https/);
    expect(connectionProblem({ ...connection, shared: undefined })).toMatch(/shared identity/);
    expect(connectionProblem({ ...connection, identityMode: "per-role", roles: {} })).toMatch(/at least one role/);
    expect(connectionProblem({
      ...connection,
      identityMode: "per-role",
      roles: { boss: { username: "b", tokenRef: "env://B" } } as ForgeConnection["roles"],
    })).toMatch(/unknown role/);
    expect(connectionProblem({ ...connection, machinePattern: "(" })).toMatch(/regular expression/);
  });

  it("checks runtimes the same way", () => {
    expect(runtimeProblem("acme", { name: "gpu", url: "https://rig.acme.test", tokenRef: "bao://t#rig" })).toBeNull();
    expect(runtimeProblem("acme", { name: "gpu", url: "https://rig.acme.test", tokenRef: "secret" })).toMatch(/tokenRef/);
    expect(runtimeProblem("acme", { name: "GPU", url: "https://rig.acme.test", tokenRef: "env://T" })).toMatch(/runtime name/);
  });
});

describe("createTenantStore", () => {
  it("creates the tables once and writes identities as JSON", async () => {
    const { db, calls } = fakeDb();
    const store = createTenantStore(db);
    await store.putTenant({ id: "acme", name: "Acme" });
    await store.putConnection(connection);
    expect(calls.filter((c) => c.sql.includes("create table"))).toHaveLength(1);
    const insert = calls.find((c) => c.sql.includes("insert into agency_forge_connection"));
    expect(insert?.params?.slice(0, 6)).toEqual([
      "acme-gl", "acme", "gitlab", "https://gitlab.acme.test/api/v4", "https://gitlab.acme.test", "single",
    ]);
    expect(JSON.parse(String(insert?.params?.[6]))).toEqual({
      shared: connection.shared,
      webhookSecretRef: connection.webhookSecretRef,
    });
  });

  it("refuses an invalid connection before touching the database", async () => {
    const { db, calls } = fakeDb();
    await expect(createTenantStore(db).putConnection({ ...connection, webhookSecretRef: "hunter2" }))
      .rejects.toThrow(/webhookSecretRef/);
    expect(calls).toHaveLength(0);
  });

  it("assembles tenants from the three tables", async () => {
    const { db } = fakeDb({
      "from agency_tenant": [{ id: "acme", name: "Acme", default_runtime: "gpu" }],
      "from agency_forge_connection": [{
        id: "acme-gl", tenant_id: "acme", forge: "gitlab",
        api_url: "https://gitlab.acme.test/api/v4", web_url: "https://gitlab.acme.test",
        identity_mode: "single", settings: JSON.stringify({ shared: connection.shared }),
      }],
      "from agency_rig_runtime": [{ tenant_id: "acme", name: "gpu", url: "https://rig.acme.test", token_ref: "bao://t#rig", trigger_token_ref: null }],
    });
    const [tenant] = await createTenantStore(db).list();
    expect(tenant).toEqual({
      id: "acme",
      name: "Acme",
      defaultRuntime: "gpu",
      connections: [{
        id: "acme-gl", tenantId: "acme", forge: "gitlab",
        apiUrl: "https://gitlab.acme.test/api/v4", webUrl: "https://gitlab.acme.test",
        identityMode: "single", shared: connection.shared,
      }],
      runtimes: [{ name: "gpu", url: "https://rig.acme.test", tokenRef: "bao://t#rig" }],
    });
  });

  it("reads the suspension mark", async () => {
    const { db } = fakeDb({
      "from agency_tenant": [{ id: "gh-acme", name: "Acme", default_runtime: null, suspended_at: new Date() }],
    });
    const [tenant] = await createTenantStore(db).list();
    expect(tenant?.suspended).toBe(true);
  });
});

describe("hosted invites and waitlist", () => {
  it("keys invites by the lowercased login", async () => {
    const { db, calls } = fakeDb({ "from agency_hosted_invite": [{ login: "acme-corp" }] });
    const store = createTenantStore(db);
    await store.invite(" Acme-Corp ", undefined, 42);
    expect(calls.find((c) => c.sql.includes("insert into agency_hosted_invite"))?.params).toEqual(["acme-corp", null, true, 42]);
  });

  it("finds an invite by account id, not by login", async () => {
    const { db, calls } = fakeDb({
      "from agency_hosted_invite": [{ login: "acme-corp", runtime: null, account_id: "42", created_at: "2026-12-24T00:00:00.000Z" }],
    });
    const store = createTenantStore(db);
    expect(await store.invitedAccount(42)).toEqual({ login: "acme-corp", accountId: 42, createdAt: "2026-12-24T00:00:00.000Z" });
    expect(calls.at(-1)?.sql).toContain("where account_id = $1");
    expect(calls.at(-1)?.params).toEqual([42]);
  });

  it("refuses a login that cannot become a tenant id, before the database", async () => {
    const { db, calls } = fakeDb();
    const store = createTenantStore(db);
    await expect(store.invite("acme corp")).rejects.toThrow(/GitHub login/);
    await expect(store.invite("x".repeat(61))).rejects.toThrow(/GitHub login/);
    await expect(store.putWaitlist({ login: "-acme", installationId: 1 })).rejects.toThrow(/GitHub login/);
    await expect(store.putWaitlist({ login: "acme", installationId: 0 })).rejects.toThrow(/installation id/);
    expect(calls).toHaveLength(0);
  });

  it("upserts a waitlist row and lists it oldest first", async () => {
    const { db, calls } = fakeDb({
      "from agency_hosted_waitlist": [
        { login: "acme-corp", installation_id: "61834020", account_id: "4242", created_at: new Date("2026-12-19T10:02:11Z") },
        { login: "old-row", installation_id: "7", account_id: null, created_at: new Date("2026-12-20T10:02:11Z") },
      ],
    });
    const store = createTenantStore(db);
    await store.putWaitlist({ login: "Acme-Corp", installationId: 61834020, accountId: 4242 });
    const insert = calls.find((c) => c.sql.includes("insert into agency_hosted_waitlist"));
    expect(insert?.params).toEqual(["acme-corp", 61834020, 4242]);
    expect(insert?.sql).toMatch(/on conflict \(login\) do update/);
    expect(await store.waitlist()).toEqual([
      { login: "acme-corp", installationId: 61834020, accountId: 4242, createdAt: "2026-12-19T10:02:11.000Z" },
      { login: "old-row", installationId: 7, createdAt: "2026-12-20T10:02:11.000Z" },
    ]);
  });

  it("creates the hosted tables with the others", async () => {
    const { db, calls } = fakeDb();
    await createTenantStore(db).waitlist();
    const create = calls[0]?.sql ?? "";
    expect(create).toMatch(/create table if not exists agency_hosted_invite/);
    expect(create).toMatch(/create table if not exists agency_hosted_waitlist/);
    expect(create).toMatch(/add column if not exists suspended_at/);
    expect(create).toMatch(/add column if not exists account_id bigint/);
  });
});

describe("hosted invites and waitlist requests", () => {
  it("stores an invite's runtime and keeps it on a plain re-invite", async () => {
    const { db, calls } = fakeDb();
    const store = createTenantStore(db);
    await store.invite("Acme", "slopkit-shared");
    await store.invite("acme");
    const writes = calls.filter((c) => c.sql.includes("insert into agency_hosted_invite"));
    expect(writes[0]?.params).toEqual(["acme", "slopkit-shared", false, null]);
    expect(writes[1]?.params).toEqual(["acme", null, true, null]);
    expect(writes[1]?.sql).toMatch(/case when \$3::boolean then agency_hosted_invite\.runtime else excluded\.runtime end/);
  });

  it("clears an invite's runtime on an explicit null", async () => {
    const { db, calls } = fakeDb();
    const store = createTenantStore(db);
    await store.invite("acme", null);
    const write = calls.find((c) => c.sql.includes("insert into agency_hosted_invite"));
    expect(write?.params).toEqual(["acme", null, false, null]);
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
