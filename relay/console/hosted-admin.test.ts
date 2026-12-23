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
  KIT_CONSOLE_FORGE: "github",
  KIT_CONSOLE_OAUTH_CLIENT_ID: "Iv1.test",
  KIT_CONSOLE_OAUTH_CLIENT_SECRET: "test-client-secret",
  RELAY_PUBLIC_ORIGIN: ORIGIN,
};

const servers: Array<{ close(): void }> = [];
afterEach(() => servers.splice(0).forEach((s) => s.close()));

async function setup(opts: { user?: string | null; orgAdmin?: boolean; envOverride?: NodeJS.ProcessEnv; fetchFn?: typeof fetch } = {}) {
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
    fetchFn: opts.fetchFn ?? github,
    checkDeps: { lookup: async () => ["203.0.113.9"], fetch: (async () => new Response("[]", { status: 200 })) as typeof fetch },
  });
  const server = createServer((req, res) => {
    const url = new URL(req.url || "/", "http://x");
    void handle(req, res, url).then((handled) => {
      if (!handled) res.writeHead(599).end();
    });
  });
  await new Promise<void>((r) => server.listen(0, r));
  servers.push(server);
  const base = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const call = async (path: string, body?: unknown, headers: Record<string, string> = {}) => {
    const res = await fetch(base + path, body === undefined ? {} : {
      method: "POST",
      headers: { "content-type": "application/json", origin: ORIGIN, host: "relay.cloud.test", "x-forwarded-proto": "https", ...headers },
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

  it("are 404 unless the console signs in with GitHub", async () => {
    for (const override of [{ KIT_CONSOLE_FORGE: "" }, { KIT_CONSOLE_FORGE: "gitlab" }, { KIT_CONSOLE_OAUTH_CLIENT_SECRET: "" }]) {
      const { call } = await setup({ envOverride: override });
      const r = await call("/api/hosted/me");
      expect(r.status).toBe(404);
      expect((await call("/api/hosted/admin/invite", { login: "acme" })).status).toBe(404);
    }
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
    await store.putWaitlist({ login: "bob", installationId: 9, accountId: 77 });
    expect((await call("/api/hosted/admin/approve", { login: "bob", runtime: "slopkit-shared" })).status).toBe(200);
    const bob = (await store.list()).find((t) => t.id === "gh-77");
    expect(bob?.defaultRuntime).toBe("slopkit-shared");
    expect(await store.waitlist()).toEqual([]);
  });

  it("refuse an admin's unknown runtime", async () => {
    const { call } = await setup();
    expect((await call("/api/hosted/admin/invite", { login: "acme", runtime: "slopkit-nope" })).status).toBe(422);
  });

  it("let a waitlisted owner request a SlopKit runtime, which the admin sees", async () => {
    const { store, call } = await setup({ user: "bob" });
    await store.putWaitlist({ login: "bob", installationId: 9, accountId: 77 });
    expect((await call("/api/hosted/onboarding", { login: "bob", runtime: { kind: "slopkit", name: "shared" } })).status).toBe(200);
    expect((await store.waitlist())[0]?.requestedRuntime).toBe("slopkit-shared");
    expect((await store.list())).toEqual([]);
  });

  it("let a waitlisted owner request their own runtime; approval attaches it", async () => {
    const owner = await setup({ user: "bob" });
    await owner.store.putWaitlist({ login: "bob", installationId: 9, accountId: 77 });
    expect((await owner.call("/api/hosted/onboarding", {
      login: "bob", runtime: { kind: "own", url: "https://rig.bob.test", token: "rig_tok" },
    })).status).toBe(200);
    expect(owner.written.get("bao://tenant/gh-77/runtime/own#token")).toBe("rig_tok");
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
    await store.putWaitlist({ login: "bob", installationId: 9, accountId: 77 });
    const me = await call("/api/hosted/me");
    expect(me.body).toMatchObject({ admin: false, accounts: [{ login: "bob", state: "pending" }], offered: [{ name: "shared", label: "Shared" }] });
  });

  it("ask GitHub once per /me for the orgs a user owns, whatever the number of accounts", async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify([{ state: "active", role: "admin", organization: { login: "Acme" } }]), { status: 200 });
    }) as typeof fetch;
    const { store, call } = await setup({ user: "bob", fetchFn });
    for (const login of ["acme", "other", "third"]) await store.putTenant({ id: `gh-${login}`, name: login });
    await store.putTenant({ id: "gh-bob", name: "bob" });
    await store.putWaitlist({ login: "fourth", installationId: 4 });
    const me = await call("/api/hosted/me");
    expect(me.status).toBe(200);
    expect(((me.body?.accounts ?? []) as Array<{ login: string }>).map((a) => a.login).sort()).toEqual(["acme", "bob"]);
    expect(calls).toEqual(["https://api.github.com/user/memberships/orgs?state=active&per_page=100"]);
  });

  it("let an admin's /me skip GitHub", async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => {
      calls.push(url);
      return new Response("[]", { status: 200 });
    }) as typeof fetch;
    const { store, call } = await setup({ fetchFn });
    await store.putTenant({ id: "gh-acme", name: "acme" });
    expect((await call("/api/hosted/me")).body).toMatchObject({ admin: true, accounts: [{ login: "acme" }] });
    expect(calls).toEqual([]);
  });

  it("answer 503 when GitHub rate-limits the ownership check", async () => {
    const fetchFn = (async () => new Response("{}", { status: 403, headers: { "x-ratelimit-remaining": "0" } })) as typeof fetch;
    const { store, call } = await setup({ user: "bob", fetchFn });
    await store.putTenant({ id: "gh-acme", name: "acme" });
    expect((await call("/api/hosted/runtime/remove", { login: "acme" })).status).toBe(503);
    expect((await call("/api/hosted/me")).status).toBe(503);
  });

  it("answer an oversized body with 413", async () => {
    const { call } = await setup();
    const r = await call("/api/hosted/admin/invite", { login: "acme", pad: "x".repeat(100_000) });
    expect(r.status).toBe(413);
    expect(r.body).toEqual({ error: "body too large" });
  });

  it("set the runtime explicitly when approving a login whose tenant already exists", async () => {
    const { store, call } = await setup();
    await store.putTenant({ id: "gh-bob", name: "bob" });
    await store.putWaitlist({ login: "bob", installationId: 9, accountId: 77 });
    expect((await call("/api/hosted/admin/approve", { login: "bob", runtime: "slopkit-shared" })).status).toBe(200);
    expect((await store.list()).find((t) => t.id === "gh-77")?.defaultRuntime).toBe("slopkit-shared");
  });

  it("never let an owner attach a SlopKit runtime through the invite or approve routes", async () => {
    const { store, call } = await setup({ user: "bob" });
    await store.putWaitlist({ login: "bob", installationId: 9, accountId: 77 });
    expect((await call("/api/hosted/admin/approve", { login: "bob", runtime: "slopkit-shared" })).status).toBe(403);
    expect((await store.list())).toEqual([]);
  });

  it("approve an own runtime the account supplied while waitlisted", async () => {
    const { store, written, call } = await setup();
    await store.putWaitlist({ login: "bob", installationId: 9, accountId: 77 });
    await store.setWaitlistRequest("bob", { runtime: "own", url: "https://rig.bob.test" });
    expect((await call("/api/hosted/admin/approve", { login: "bob", runtime: "own" })).status).toBe(422);
    written.set("bao://tenant/gh-77/runtime/own#token", "rig_tok");
    expect((await call("/api/hosted/admin/approve", { login: "bob", runtime: "own" })).status).toBe(200);
    const bob = (await store.list()).find((t) => t.id === "gh-77");
    expect(bob?.defaultRuntime).toBe("own");
    expect(bob?.runtimes[0]?.url).toBe("https://rig.bob.test");
  });

  it("clear a stale invite runtime when approving, so it never comes back", async () => {
    const { store, call } = await setup();
    await store.invite("bob", "slopkit-shared");
    await store.putWaitlist({ login: "bob", installationId: 9, accountId: 77 });
    expect((await call("/api/hosted/admin/approve", { login: "bob" })).status).toBe(200);
    expect(await store.invited("bob")).toBe(true);
    expect(await store.inviteRuntime("bob")).toBeNull();
    expect((await store.list()).find((t) => t.id === "gh-bob")?.defaultRuntime).toBeUndefined();
  });

  it("move a tenant keyed by its login to its account id on approval", async () => {
    const { store, call } = await setup();
    await store.putTenant({ id: "gh-bob", name: "bob" });
    await store.putWaitlist({ login: "bob", installationId: 9, accountId: 77 });
    expect((await call("/api/hosted/admin/approve", { login: "bob" })).status).toBe(200);
    expect((await store.list()).map((t) => t.id)).toEqual(["gh-77"]);
  });

  it("ask GitHub for the account id of a waitlist row from before ids were kept", async () => {
    const calls: string[] = [];
    const fetchFn = (async (url: string) => {
      calls.push(url);
      return new Response(JSON.stringify({ id: 88, login: "bob" }), { status: 200 });
    }) as typeof fetch;
    const { store, call } = await setup({ fetchFn });
    await store.putWaitlist({ login: "bob", installationId: 9 });
    expect((await call("/api/hosted/admin/approve", { login: "bob" })).status).toBe(200);
    expect((await store.list()).map((t) => t.id)).toEqual(["gh-88"]);
    expect(calls).toEqual(["https://api.github.com/users/bob"]);
  });

  it("send an invite of a waitlisted login to Approve with 409", async () => {
    const { store, call } = await setup();
    await store.putWaitlist({ login: "bob", installationId: 9, accountId: 77 });
    const r = await call("/api/hosted/admin/invite", { login: "Bob", runtime: "slopkit-shared" });
    expect(r.status).toBe(409);
    expect(r.body).toEqual({ error: "already waiting; use Approve" });
    expect(await store.invited("bob")).toBe(false);
  });

  it("refuse the owner of one account writing another account's runtime", async () => {
    const { store, call } = await setup({ user: "alice" });
    await store.putTenant({ id: "gh-alice", name: "alice" });
    await store.putTenant({ id: "gh-bob", name: "bob" });
    const set = await call("/api/hosted/runtime", { login: "bob", url: "https://rig.bob.test", token: "t" });
    expect(set.status).toBe(403);
    expect(set.body).toEqual({ error: "not allowed" });
    const remove = await call("/api/hosted/runtime/remove", { login: "bob" });
    expect(remove.status).toBe(403);
    expect(remove.body).toEqual({ error: "not allowed" });
    expect((await call("/api/hosted/runtime/remove", { login: "alice" })).status).toBe(200);
  });
});
