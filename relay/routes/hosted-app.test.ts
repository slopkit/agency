import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { HostedApp } from "../../src/tenants/hosted.ts";
import { createMemoryTenantStore } from "../../src/tenants/memory-store.ts";
import { createTenantRegistry } from "../../src/tenants/registry.ts";
import type { SecretStore } from "../../src/tenants/secrets.ts";
import type { TenantStore } from "../../src/tenants/store.ts";
import {
  createConnectionHandlers,
  type ConnectionHandlerBuilder,
  type GitHubDelivery,
} from "../connection-handlers.ts";
import { createHostedAppHandler, decideInstallation } from "./hosted-app.ts";
import type { RouteHandler } from "./types.ts";

const fixture = (name: string) =>
  JSON.parse(readFileSync(new URL(`../fixtures/github-app/${name}.json`, import.meta.url), "utf8")) as GitHubDelivery;

const app: HostedApp = {
  appId: "1203344",
  slug: "slopkit-agency",
  keyRef: "bao://platform/github-app#private_key",
  webhookSecretRef: "bao://platform/github-app#webhook_secret",
  apiUrl: "https://api.github.com",
  webUrl: "https://github.com",
};

/** The fixtures' account: login Acme-Corp, GitHub id 98123401. */
const ACME = { login: "Acme-Corp", accountId: 98123401 };

const hostedEnv: NodeJS.ProcessEnv = {
  KIT_HOSTED: "1",
  KIT_FORGE: "github",
  RELAY_PUBLIC_ORIGIN: "https://relay.cloud.test",
  RELAY_GIT_COMMIT: "abc",
  KIT_GITHUB_APP_ID: "1203344",
  KIT_GITHUB_APP_SLUG: "slopkit-agency",
  KIT_GITHUB_APP_KEY_REF: "bao://platform/github-app#private_key",
  KIT_GITHUB_APP_WEBHOOK_SECRET_REF: "bao://platform/github-app#webhook_secret",
};

const appSecret = "app-webhook-secret";
const appSecrets: SecretStore = {
  get: (ref) => Promise.resolve(
    ref === hostedEnv.KIT_GITHUB_APP_WEBHOOK_SECRET_REF ? appSecret : `value-of-${ref}`,
  ),
};

const sharedRuntime = {
  name: "shared",
  label: "SlopKit shared",
  url: "https://rig-runtime.slopkit.dev",
  tokenRef: "bao://platform/runtime/shared#token",
};

afterEach(() => {
  vi.restoreAllMocks();
});

describe("decideInstallation", () => {
  function setup(opts: {
    env?: NodeJS.ProcessEnv;
    store?: TenantStore;
    cacheMs?: number;
  } = {}) {
    const store = opts.store ?? createMemoryTenantStore();
    const env = opts.env ?? hostedEnv;
    const registry = createTenantRegistry({ env, store, ...(opts.cacheMs !== undefined ? { cacheMs: opts.cacheMs } : {}) });
    const decide = (event: string, payload: GitHubDelivery) =>
      decideInstallation({ store, app, registry, env, event, payload });
    return { store, env, registry, decide };
  }

  it("admits an invited account on its install, and logs the tenant", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { store, decide } = setup();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const answer = await decide("installation", fixture("installation-created"));
    expect(answer).toEqual({ outcome: "admitted", status: 204, body: "" });
    const tenants = await store.list();
    expect(tenants.map((t) => t.id)).toEqual(["gh-98123401"]);
    expect(tenants[0]?.connections[0]?.id).toBe("gh-98123401");
    expect(await store.waitlist()).toEqual([]);
    expect(log).toHaveBeenCalledWith("relay: hosted Acme-Corp installation.created -> tenant gh-98123401");
  });

  it("waitlists an uninvited install, makes no tenant, and answers 202", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { store, decide } = setup();
    const answer = await decide("installation", fixture("installation-created"));
    expect(answer).toEqual({ outcome: "waitlisted", status: 202, body: "waitlisted" });
    expect(await store.list()).toEqual([]);
    expect(await store.waitlist()).toMatchObject([{ login: "acme-corp", installationId: 61834020, accountId: ACME.accountId }]);
    expect(log).toHaveBeenCalledWith("relay: hosted Acme-Corp is not invited; waitlisted");
  });

  it("attaches the invited runtime once and clears it on admission", async () => {
    const { store, decide } = setup({
      env: { ...hostedEnv, KIT_HOSTED_RUNTIMES: JSON.stringify([sharedRuntime]) },
    });
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-shared" });
    expect(await decide("installation", fixture("installation-created")))
      .toEqual({ outcome: "admitted", status: 204, body: "" });
    const tenant = (await store.list())[0];
    expect(tenant?.defaultRuntime).toBe("slopkit-shared");
    expect(tenant?.runtimes.map((r) => r.name)).toEqual(["slopkit-shared"]);
    expect((await store.invitedAccount(ACME.accountId))?.runtime).toBeUndefined();
    expect(await store.invitedAccount(ACME.accountId)).toMatchObject({ login: "acme-corp" });
  });

  it("admits without a runtime the invite names but the relay does not offer", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { store, decide } = setup({
      env: { ...hostedEnv, KIT_HOSTED_RUNTIMES: JSON.stringify([sharedRuntime]) },
    });
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-gone" });
    await decide("installation", fixture("installation-created"));
    const tenant = (await store.list())[0];
    expect(tenant?.defaultRuntime).toBeUndefined();
    expect(tenant?.runtimes).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      "relay: hosted Acme-Corp invite names runtime slopkit-gone, which is not offered; admitted without one",
    );
  });

  it("suspends an admitted tenant and unsuspends it on the next event", async () => {
    const { store, decide } = setup();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const created = fixture("installation-created");
    await decide("installation", created);
    expect(await decide("installation", { ...created, action: "suspend" }))
      .toEqual({ outcome: "suspended", status: 204, body: "" });
    expect((await store.list())[0]?.suspended).toBe(true);
    expect(await decide("installation", { ...created, action: "unsuspend" }))
      .toEqual({ outcome: "admitted", status: 204, body: "" });
    expect((await store.list())[0]?.suspended).toBeUndefined();
  });

  it("uninstalls the tenant and waitlist row, and clears an unused invite runtime", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { store, decide } = setup();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const created = fixture("installation-created");
    await decide("installation", created);
    await store.putWaitlist({ login: "acme-corp", installationId: 61834020, accountId: ACME.accountId });
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-shared" });
    const answer = await decide("installation", { ...created, action: "deleted" });
    expect(answer).toEqual({ outcome: "uninstalled", status: 204, body: "" });
    expect(await store.list()).toEqual([]);
    expect(await store.waitlist()).toEqual([]);
    expect((await store.invitedAccount(ACME.accountId))?.runtime).toBeUndefined();
    expect(log).toHaveBeenCalledWith("relay: hosted Acme-Corp uninstalled, tenant gh-98123401 removed");
  });

  it("clears an invite's runtime on uninstall even when it was never used", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { store, decide } = setup();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-shared" });
    const created = fixture("installation-created");
    expect(await decide("installation", { ...created, action: "deleted" }))
      .toEqual({ outcome: "uninstalled", status: 204, body: "" });
    expect(await store.list()).toEqual([]);
    expect((await store.invitedAccount(ACME.accountId))?.runtime).toBeUndefined();
    expect(log).toHaveBeenCalledWith("relay: hosted Acme-Corp uninstalled");
  });

  it("ignores a login that fits no tenant id", async () => {
    const log = vi.spyOn(console, "log").mockImplementation(() => {});
    const { store, decide } = setup();
    const created = fixture("installation-created") as { installation: { account: { login: string } } };
    created.installation.account.login = "x".repeat(61);
    expect(await decide("installation", created))
      .toEqual({ outcome: "ignored-login", status: 202, body: "account cannot be a tenant" });
    expect(await store.list()).toEqual([]);
    expect(await store.waitlist()).toEqual([]);
    expect(log).toHaveBeenCalledWith(
      `relay: hosted installation by ${JSON.stringify("x".repeat(61))} ignored (login fits no tenant id)`,
    );
  });

  it("answers 400 when the installation names no account", async () => {
    const { store, decide } = setup();
    expect(await decide("installation", { action: "created", installation: {} }))
      .toEqual({ outcome: "missing-account", status: 400, body: "installation names no account" });
    expect(await store.list()).toEqual([]);
    expect(await store.waitlist()).toEqual([]);
  });

  it("clears the registry cache on admission, suspension and uninstall", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const { registry, decide } = setup({ store, cacheMs: 60_000 });
    const created = fixture("installation-created");

    // A primed read does not see a store change the decision did not make.
    expect(await registry.tenants()).toEqual([]);
    await store.putTenant({ id: "other", name: "Other" });
    expect(await registry.tenants()).toEqual([]);
    registry.invalidate();
    expect((await registry.tenants()).map((t) => t.id)).toEqual(["other"]);
    await store.removeTenant("other");
    registry.invalidate();

    expect(await registry.tenants()).toEqual([]);
    await decide("installation", created);
    expect((await registry.tenants()).map((t) => t.id)).toEqual(["gh-98123401"]);
    expect((await registry.tenants())[0]?.suspended).toBeUndefined();

    await decide("installation", { ...created, action: "suspend" });
    expect((await registry.tenants())[0]?.suspended).toBe(true);

    await decide("installation", { ...created, action: "deleted" });
    expect(await registry.tenants()).toEqual([]);
  });

  it("propagates a store failure to the caller", async () => {
    const store: TenantStore = {
      ...createMemoryTenantStore(),
      list: () => Promise.reject(new Error("db down")),
    };
    const { decide } = setup({ store });
    await expect(decide("installation", fixture("installation-created"))).rejects.toThrow("db down");
  });
});

describe("createHostedAppHandler", () => {
  function groupSetup(opts: {
    env?: NodeJS.ProcessEnv;
    store?: TenantStore | null;
    secrets?: SecretStore;
  } = {}) {
    const env = opts.env ?? hostedEnv;
    const store = opts.store !== undefined ? opts.store : createMemoryTenantStore();
    const secrets = opts.secrets ?? appSecrets;
    const registry = createTenantRegistry({ env, store });
    const built: Array<{ env: NodeJS.ProcessEnv; deps: Parameters<ConnectionHandlerBuilder>[1] }> = [];
    const seen: string[] = [];
    const handlers = createConnectionHandlers({
      env,
      registry,
      secrets,
      // The App's private key would mint installation tokens over HTTP.
      tokensFor: (connection) => ({
        connection,
        forRole: () => Promise.resolve("ghs_installation"),
        service: () => Promise.resolve("ghs_installation"),
        webhookSecret: () => appSecrets.get(connection.webhookSecretRef ?? ""),
      }),
      handlerFor: (env, deps) => {
        built.push({ env, deps });
        return async (req: IncomingMessage, res: ServerResponse) => {
          const chunks: Buffer[] = [];
          for await (const chunk of req) chunks.push(chunk as Buffer);
          seen.push(`${req.url} ${String(req.headers["x-github-event"])} ${Buffer.concat(chunks).length}`);
          res.writeHead(204).end();
        };
      },
    });
    const group = createHostedAppHandler({ env, store, secrets, registry, handlers });
    return { group, store, registry, built, seen };
  }

  function call(group: RouteHandler, req: IncomingMessage) {
    let status = 0;
    let headers: Record<string, string> = {};
    let body = "";
    const res = {
      headersSent: false,
      writeHead(code: number, h?: Record<string, string>) {
        status = code;
        headers = h ?? {};
        res.headersSent = true;
        return res;
      },
      end(chunk?: string) {
        body = chunk ?? "";
        res.headersSent = true;
        return res;
      },
    };
    return group(req, res as unknown as ServerResponse, new URL(req.url ?? "/", "http://relay.local"))
      .then((claimed) => ({ claimed, status, headers, body }));
  }

  async function send(group: RouteHandler, req: IncomingMessage) {
    const res = await call(group, req);
    expect(res.claimed, `${req.method} ${req.url}`).toBe(true);
    return { status: res.status, headers: res.headers, body: res.body };
  }

  /** A delivery from the App, signed with its webhook secret. */
  function appDelivery(event: string, payload: unknown, secret = appSecret) {
    const raw = JSON.stringify(payload);
    const signature = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
    return Object.assign(Readable.from([Buffer.from(raw)]), {
      method: "POST",
      url: "/hooks/github/app",
      headers: { "x-github-event": event, "x-hub-signature-256": signature },
    }) as unknown as IncomingMessage;
  }

  it("attaches the runtime an invite carries", async () => {
    const store = createMemoryTenantStore();
    const env = { ...hostedEnv, KIT_HOSTED_RUNTIMES: JSON.stringify([sharedRuntime]) };
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-shared" });
    const { group } = groupSetup({ env, store });
    expect(await send(group, appDelivery("installation", fixture("installation-created")))).toEqual({
      status: 204,
      headers: {},
      body: "",
    });
    expect((await store.list())[0]?.defaultRuntime).toBe("slopkit-shared");
  });

  it("uses an invite's runtime once: a reinstall after uninstall comes back without it", async () => {
    const store = createMemoryTenantStore();
    const env = { ...hostedEnv, KIT_HOSTED_RUNTIMES: JSON.stringify([sharedRuntime]) };
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-shared" });
    const { group } = groupSetup({ env, store });
    const created = fixture("installation-created");
    expect((await send(group, appDelivery("installation", created))).status).toBe(204);
    expect((await store.list())[0]?.defaultRuntime).toBe("slopkit-shared");
    expect((await store.invitedAccount(ACME.accountId))?.runtime).toBeUndefined();
    expect((await send(group, appDelivery("installation", { ...created, action: "deleted" }))).status).toBe(204);
    expect(await store.invitedAccount(ACME.accountId)).not.toBeNull();
    expect((await send(group, appDelivery("installation", created))).status).toBe(204);
    const tenant = (await store.list())[0];
    expect(tenant?.id).toBe("gh-98123401");
    expect(tenant?.defaultRuntime).toBeUndefined();
    expect(tenant?.runtimes).toEqual([]);
  });

  it("clears an invite's runtime on uninstall even when it was never used", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-shared" });
    const { group } = groupSetup({ env: { ...hostedEnv }, store });
    const created = fixture("installation-created");
    expect((await send(group, appDelivery("installation", { ...created, action: "deleted" }))).status).toBe(204);
    expect(await store.invitedAccount(ACME.accountId)).toMatchObject({ login: "acme-corp" });
    expect((await store.invitedAccount(ACME.accountId))?.runtime).toBeUndefined();
  });

  it("admits without a runtime the invite names but the relay does not offer", async () => {
    const store = createMemoryTenantStore();
    const env = { ...hostedEnv, KIT_HOSTED_RUNTIMES: JSON.stringify([sharedRuntime]) };
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-gone" });
    const { group } = groupSetup({ env, store });
    expect((await send(group, appDelivery("installation", fixture("installation-created")))).status).toBe(204);
    expect((await store.list())[0]?.defaultRuntime).toBeUndefined();
  });

  it("makes tenant gh-<account id> when an invited account installs the App", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const { group } = groupSetup({ store });
    expect(await send(group, appDelivery("installation", fixture("installation-created")))).toEqual({
      status: 204,
      headers: {},
      body: "",
    });
    expect([...store.tenants.keys()]).toEqual(["gh-98123401"]);
    expect(store.tenants.get("gh-98123401")?.connections).toEqual([{
      id: "gh-98123401",
      tenantId: "gh-98123401",
      forge: "github",
      apiUrl: "https://api.github.com",
      webUrl: "https://github.com",
      identityMode: "single",
      shared: {
        username: "slopkit-agency[bot]",
        tokenRef: "bao://platform/github-app#private_key",
        appId: "1203344",
      },
      webhookSecretRef: "bao://platform/github-app#webhook_secret",
    }]);
    expect(await store.waitlist()).toEqual([]);
  });

  it("waitlists an account that is not invited, and makes no tenant", async () => {
    const store = createMemoryTenantStore();
    const { group } = groupSetup({ store });
    expect(await send(group, appDelivery("installation", fixture("installation-created")))).toEqual({
      status: 202,
      headers: { "Content-Type": "text/plain" },
      body: "waitlisted",
    });
    expect(store.tenants.size).toBe(0);
    expect((await store.waitlist()).map((w) => [w.login, w.installationId]))
      .toEqual([["acme-corp", 61834020]]);
  });

  it("removes the tenant when the App is uninstalled, and marks a suspension", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const { group } = groupSetup({ store });
    const created = fixture("installation-created");
    await send(group, appDelivery("installation", created));
    expect(await send(group, appDelivery("installation", { ...created, action: "suspend" }))).toEqual({
      status: 204,
      headers: {},
      body: "",
    });
    expect(store.tenants.get("gh-98123401")?.suspended).toBe(true);
    await send(group, appDelivery("installation", { ...created, action: "unsuspend" }));
    expect(store.tenants.get("gh-98123401")?.suspended).toBeUndefined();
    expect(await send(group, appDelivery("installation", { ...created, action: "deleted" }))).toEqual({
      status: 204,
      headers: {},
      body: "",
    });
    expect(store.tenants.size).toBe(0);
  });

  it("routes an issues delivery to its tenant's handler, signed body intact", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const { group, built, seen } = groupSetup({ store });
    await send(group, appDelivery("installation", fixture("installation-created")));
    const issue = fixture("issues-opened");
    expect((await send(group, appDelivery("issues", issue))).status).toBe(204);
    expect(built).toHaveLength(1);
    expect(built[0]?.deps.connection?.id).toBe("gh-98123401");
    expect(built[0]?.env).toMatchObject({
      KIT_FORGE: "github",
      GITHUB_REPOSITORY: "Acme-Corp/app",
      GITLAB_TOKEN: "ghs_installation",
      KIT_WEBHOOK_TOKEN: appSecret,
      KIT_WEBHOOK_URL: "https://relay.cloud.test/hooks/github/gh-98123401",
    });
    expect(seen).toEqual([`/hooks/github issues ${Buffer.byteLength(JSON.stringify(issue))}`]);
  });

  it("builds one handler per repository for hosted deliveries", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const { group, built } = groupSetup({ store });
    await send(group, appDelivery("installation", fixture("installation-created")));
    await send(group, appDelivery("issues", fixture("issues-opened")));
    await send(group, appDelivery("issues", fixture("issues-opened")));
    expect(built).toHaveLength(1);
    const other = fixture("issues-opened") as { repository: { full_name: string } };
    other.repository.full_name = "Acme-Corp/other";
    await send(group, appDelivery("issues", other));
    expect(built).toHaveLength(2);
  });

  it("answers 202 and wakes nothing for an account with no tenant, or a suspended one", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const { group, built } = groupSetup({ store });
    const issue = fixture("issues-opened");
    const stranger = {
      ...issue,
      repository: { full_name: "someone/else", owner: { id: 555, login: "someone" } },
      organization: undefined,
    };
    expect(await send(group, appDelivery("issues", stranger))).toEqual({
      status: 202,
      headers: { "Content-Type": "text/plain" },
      body: "no tenant",
    });
    const created = fixture("installation-created");
    await send(group, appDelivery("installation", created));
    await send(group, appDelivery("installation", { ...created, action: "suspend" }));
    expect(await send(group, appDelivery("issues", issue))).toEqual({
      status: 202,
      headers: { "Content-Type": "text/plain" },
      body: "tenant suspended",
    });
    expect(built).toHaveLength(0);
  });

  it("admits a waitlisted account on its next delivery once it is invited", async () => {
    const store = createMemoryTenantStore();
    const { group, built } = groupSetup({ store });
    await send(group, appDelivery("installation", fixture("installation-created")));
    await store.invite({ accountId: ACME.accountId, login: "Acme-Corp" });
    expect((await send(group, appDelivery("issues", fixture("issues-opened")))).status).toBe(204);
    expect([...store.tenants.keys()]).toEqual(["gh-98123401"]);
    expect(built).toHaveLength(1);
  });

  it("finds no tenant still keyed by its login: the offline migration moves it", async () => {
    const store = createMemoryTenantStore();
    await store.putTenant({ id: "gh-acme-corp", name: "Acme-Corp" });
    const { group, built } = groupSetup({ store });
    expect((await send(group, appDelivery("issues", fixture("issues-opened")))).status).toBe(202);
    expect([...store.tenants.keys()]).toEqual(["gh-acme-corp"]);
    expect(built).toHaveLength(0);
  });

  it("keeps a renamed account's tenant, and gives its old login to nobody who registers it again", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const { group, built } = groupSetup({ store });
    const created = fixture("installation-created") as {
      installation: { id: number; account: { id: number; login: string } };
    };
    await send(group, appDelivery("installation", created));
    // A renames: the next delivery names the same id with the new login.
    const renamed = structuredClone(created);
    renamed.installation.account.login = "acme-renamed";
    expect((await send(group, appDelivery("installation", { ...renamed, action: "new_permissions_accepted" }))).status).not.toBe(401);
    expect(store.tenants.get("gh-98123401")?.name).toBe("acme-renamed");
    // B registers A's old login and installs the App: B has another id, so
    // the invite (by A's id) does not admit B and A's tenant is untouched.
    const taken = structuredClone(created);
    taken.installation.id = 777;
    taken.installation.account = { ...taken.installation.account, id: 555, login: "acme-corp" };
    expect((await send(group, appDelivery("installation", taken))).status).toBe(202);
    expect([...store.tenants.keys()]).toEqual(["gh-98123401"]);
    expect((await store.waitlist()).map((w) => [w.login, w.installationId]))
      .toEqual([["acme-corp", 777]]);
    const issue = fixture("issues-opened") as Record<string, unknown>;
    const fromB = {
      ...issue,
      repository: { full_name: "acme-corp/app", owner: { id: 555, login: "acme-corp" } },
      organization: undefined,
    };
    expect((await send(group, appDelivery("issues", fromB))).status).toBe(202);
    expect(built).toHaveLength(0);
  });

  it("refuses a bad signature before it reads the delivery", async () => {
    const store = createMemoryTenantStore();
    const { group, built } = groupSetup({ store });
    for (const event of ["installation", "issues"]) {
      const payload = fixture(event === "installation" ? "installation-created" : "issues-opened");
      expect(await send(group, appDelivery(event, payload, "wrong")), event).toEqual({
        status: 401,
        headers: { "Content-Type": "text/plain" },
        body: "unauthorized",
      });
    }
    expect(await store.waitlist()).toEqual([]);
    expect(built).toHaveLength(0);
  });

  it("refuses an unsigned delivery before it parses the body or builds a handler", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const { group, built } = groupSetup({ store });
    const raw = "not json";
    const req = Object.assign(Readable.from([Buffer.from(raw)]), {
      method: "POST",
      url: "/hooks/github/app",
      headers: { "x-github-event": "issues" },
    }) as unknown as IncomingMessage;
    expect(await send(group, req)).toEqual({
      status: 401,
      headers: { "Content-Type": "text/plain" },
      body: "unauthorized",
    });
    expect(built).toHaveLength(0);
  });

  it("ignores a login that fits no tenant id", async () => {
    const store = createMemoryTenantStore();
    const { group } = groupSetup({ store });
    const created = fixture("installation-created") as { installation: { account: { login: string } } };
    created.installation.account.login = "x".repeat(61);
    expect(await send(group, appDelivery("installation", created))).toEqual({
      status: 202,
      headers: { "Content-Type": "text/plain" },
      body: "account cannot be a tenant",
    });
    expect(store.tenants.size).toBe(0);
    expect(await store.waitlist()).toEqual([]);
  });

  it("answers 400 with no Content-Type when an installation names no account", async () => {
    const store = createMemoryTenantStore();
    const { group } = groupSetup({ store });
    expect(await send(group, appDelivery("installation", { action: "created", installation: {} }))).toEqual({
      status: 400,
      headers: {},
      body: "installation names no account",
    });
    expect(store.tenants.size).toBe(0);
    expect(await store.waitlist()).toEqual([]);
  });

  it("answers a non-POST /hooks/github/app with 404 not found and no Content-Type", async () => {
    const { group } = groupSetup();
    const req = Object.assign(Readable.from([]), {
      method: "GET",
      url: "/hooks/github/app",
      headers: {},
    }) as unknown as IncomingMessage;
    expect(await send(group, req)).toEqual({ status: 404, headers: {}, body: "not found" });
  });

  it("returns false for a path other than /hooks/github/app", async () => {
    const { group } = groupSetup();
    const req = Object.assign(Readable.from([]), {
      method: "POST",
      url: "/hooks/github/app/",
      headers: {},
    }) as unknown as IncomingMessage;
    expect(await call(group, req)).toEqual({
      claimed: false,
      status: 0,
      headers: {},
      body: "",
    });
  });

  it("answers 503 text/plain when the hosted App is not configured", async () => {
    const { group } = groupSetup({ env: { ...hostedEnv, KIT_GITHUB_APP_KEY_REF: "" } });
    expect(await send(group, appDelivery("issues", fixture("issues-opened")))).toEqual({
      status: 503,
      headers: { "Content-Type": "text/plain" },
      body: "connection unavailable",
    });
  });

  it("answers 503 text/plain when a hosted relay has no store", async () => {
    const { group } = groupSetup({ store: null });
    expect(await send(group, appDelivery("issues", fixture("issues-opened")))).toEqual({
      status: 503,
      headers: { "Content-Type": "text/plain" },
      body: "connection unavailable",
    });
  });

  it("answers 503 text/plain when the webhook secret cannot be read", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const { group, built } = groupSetup({
      secrets: { get: () => Promise.reject(new Error("bao down")) },
    });
    expect(await send(group, appDelivery("issues", fixture("issues-opened")))).toEqual({
      status: 503,
      headers: { "Content-Type": "text/plain" },
      body: "connection unavailable",
    });
    expect(logged).toHaveBeenCalledWith("relay: connection app unavailable: bao down");
    expect(built).toHaveLength(0);
  });

  it("answers 503 text/plain when the tenant store fails on an installation event", async () => {
    const logged = vi.spyOn(console, "error").mockImplementation(() => {});
    const memory = createMemoryTenantStore();
    const failing: TenantStore = {
      ...memory,
      list: () => Promise.reject(new Error("db down")),
    };
    const { group } = groupSetup({ store: failing });
    expect(await send(group, appDelivery("installation", fixture("installation-created")))).toEqual({
      status: 503,
      headers: { "Content-Type": "text/plain" },
      body: "connection unavailable",
    });
    expect(logged).toHaveBeenCalledWith("relay: connection app unavailable: db down");
  });

  it("answers a signed non-JSON or oversized App body with no Content-Type", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const { group, built } = groupSetup({ store });
    await send(group, appDelivery("installation", fixture("installation-created")));
    const raw = "not json";
    const badJson = Object.assign(Readable.from([Buffer.from(raw)]), {
      method: "POST",
      url: "/hooks/github/app",
      headers: {
        "x-github-event": "issues",
        "x-hub-signature-256": "sha256=" +
          createHmac("sha256", appSecret).update(raw).digest("hex"),
      },
    }) as unknown as IncomingMessage;
    expect(await send(group, badJson)).toEqual({
      status: 400,
      headers: {},
      body: "body is not JSON",
    });
    const tooLarge = Object.assign(Readable.from([]), {
      method: "POST",
      url: "/hooks/github/app",
      headers: { "content-length": String(4 * 1024 * 1024 + 1) },
    }) as unknown as IncomingMessage;
    expect(await send(group, tooLarge)).toEqual({
      status: 413,
      headers: {},
      body: "body too large",
    });
    expect(built).toHaveLength(0);
  });
});
