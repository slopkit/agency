import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createTenantRegistry } from "../src/tenants/registry.ts";
import type { SecretStore } from "../src/tenants/secrets.ts";
import { createMemoryTenantStore } from "../src/tenants/memory-store.ts";
import type { TenantStore } from "../src/tenants/store.ts";
import type { Tenant } from "../src/tenants/types.ts";
import { createRelayRouter, type RelayDeps } from "./server.ts";

const acme: Tenant = {
  id: "acme",
  name: "Acme",
  connections: [{
    id: "acme-gl",
    tenantId: "acme",
    forge: "gitlab",
    apiUrl: "https://gitlab.acme.test/api/v4",
    webUrl: "https://gitlab.acme.test",
    identityMode: "single",
    shared: { username: "acme-bot", tokenRef: "bao://acme#token" },
    webhookSecretRef: "bao://acme#hook",
  }, {
    id: "acme-gh",
    tenantId: "acme",
    forge: "github",
    apiUrl: "https://api.github.com",
    webUrl: "https://github.com",
    identityMode: "single",
    shared: { username: "acme[bot]", tokenRef: "bao://acme#app" },
    webhookSecretRef: "bao://acme#ghhook",
  }],
  runtimes: [{ name: "default", url: "https://rig.acme.test", tokenRef: "bao://acme#rig" }],
};

function call(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  url: string,
  method = "POST",
) {
  let status = 0;
  let body = "";
  const req = { method, url, headers: {}, on: () => req } as unknown as IncomingMessage;
  const res = {
    headersSent: false,
    writeHead(code: number) {
      status = code;
      return res;
    },
    end(chunk?: string) {
      body = chunk ?? "";
      return res;
    },
  } as unknown as ServerResponse;
  return handler(req, res).then(() => ({ status, body, url: req.url }));
}

/** A signed GitHub delivery to `url`. */
function delivery(url: string, payload: unknown, secret = "value-of-bao://acme#ghhook") {
  const raw = JSON.stringify(payload);
  const signature = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
  return Object.assign(Readable.from([Buffer.from(raw)]), {
    method: "POST",
    url,
    headers: { "x-github-event": "issue_comment", "x-hub-signature-256": signature },
  }) as unknown as IncomingMessage;
}

function send(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void>,
  req: IncomingMessage,
) {
  let status = 0;
  const res = {
    headersSent: false,
    writeHead(code: number) {
      status = code;
      return res;
    },
    end() {
      return res;
    },
  } as unknown as ServerResponse;
  return handler(req, res).then(() => status);
}

function setup(secrets: SecretStore) {
  const store = { list: () => Promise.resolve([acme]) } as unknown as TenantStore;
  const built: Array<{ env: NodeJS.ProcessEnv; deps: RelayDeps }> = [];
  const seen: string[] = [];
  const router = createRelayRouter(
    { KIT_WEBHOOK_URL: "https://relay.test/hooks/gitlab", RELAY_GIT_COMMIT: "abc" },
    {},
    {
      registry: createTenantRegistry({ env: {}, store }),
      secrets,
      handlerFor: (env, deps) => {
        built.push({ env, deps });
        return async (req: IncomingMessage, res: ServerResponse) => {
          seen.push(String(req.url));
          if (req.headers["x-hub-signature-256"]) {
            const chunks: Buffer[] = [];
            for await (const chunk of req) chunks.push(chunk as Buffer);
            seen.push(Buffer.concat(chunks).toString());
          }
          res.writeHead(204).end();
        };
      },
    },
  );
  return { router, built, seen };
}

const secrets: SecretStore = { get: (ref) => Promise.resolve(`value-of-${ref}`) };

describe("createRelayRouter", () => {
  it("sends a connection's hook to a handler built from its env, once", async () => {
    const { router, built, seen } = setup(secrets);
    expect((await call(router, "/hooks/gitlab/acme-gl?x=1")).status).toBe(204);
    await call(router, "/hooks/gitlab/acme-gl");
    expect(built).toHaveLength(1);
    expect(seen).toEqual(["/hooks/gitlab?x=1", "/hooks/gitlab"]);
    expect(built[0]?.deps.connection?.id).toBe("acme-gl");
    expect(built[0]?.deps.transcripts).toBeNull();
    expect(built[0]?.deps.issuePipelines).toBe(false);
    expect(built[0]?.env).toMatchObject({
      GITLAB_HOST: "gitlab.acme.test",
      KIT_WEBHOOK_TOKEN: "value-of-bao://acme#hook",
      KIT_WEBHOOK_URL: "https://relay.test/hooks/gitlab/acme-gl",
      RIG_RUNTIME_URL: "https://rig.acme.test",
    });
  });

  it("answers 404 for an unknown, GitHub, or default connection id", async () => {
    const { router, built } = setup(secrets);
    expect((await call(router, "/hooks/gitlab/nope")).status).toBe(404);
    expect((await call(router, "/hooks/gitlab/acme-gh")).status).toBe(404);
    expect((await call(router, "/hooks/github/acme-gl")).status).toBe(404);
    expect((await call(router, "/hooks/gitlab/gitlab")).status).toBe(404);
    expect(built).toHaveLength(0);
  });

  it("answers 503 when a secret cannot be read, and retries next time", async () => {
    let fail = true;
    const { router, built } = setup({
      get: (ref) => fail ? Promise.reject(new Error("bao down")) : Promise.resolve(ref),
    });
    expect((await call(router, "/hooks/gitlab/acme-gl")).status).toBe(503);
    fail = false;
    expect((await call(router, "/hooks/gitlab/acme-gl")).status).toBe(204);
    expect(built).toHaveLength(1);
  });

  it("leaves every other route to the env tenant's handler", async () => {
    const { router, built } = setup(secrets);
    const health = await call(router, "/health", "GET");
    expect(health.status).toBe(200);
    expect(health.body).toBe("ok abc\n");
    expect(built).toHaveLength(0);
  });

  it("sends a signed GitHub delivery to its repository's handler, body intact", async () => {
    const { router, built, seen } = setup(secrets);
    const payload = { action: "created", repository: { full_name: "acme/app" } };
    expect(await send(router, delivery("/hooks/github/acme-gh?x=1", payload))).toBe(204);
    expect(await send(router, delivery("/hooks/github/acme-gh", payload))).toBe(204);
    expect(await send(router, delivery("/hooks/github/acme-gh", {
      repository: { full_name: "acme/other" },
    }))).toBe(204);
    expect(built).toHaveLength(2);
    expect(seen.slice(0, 2)).toEqual(["/hooks/github?x=1", JSON.stringify(payload)]);
    expect(built[0]?.env).toMatchObject({
      KIT_FORGE: "github",
      GITHUB_API_URL: "https://api.github.com",
      GITLAB_TOKEN: "value-of-bao://acme#app",
      KIT_WEBHOOK_TOKEN: "value-of-bao://acme#ghhook",
      KIT_WEBHOOK_URL: "https://relay.test/hooks/github/acme-gh",
    });
  });

  it("refuses a bad signature and builds nothing", async () => {
    const { router, built } = setup(secrets);
    const req = delivery("/hooks/github/acme-gh", { repository: { full_name: "acme/app" } }, "wrong");
    expect(await send(router, req)).toBe(401);
    expect(built).toHaveLength(0);
  });

  it("acknowledges a delivery that names no repository", async () => {
    const { router, built } = setup(secrets);
    expect(await send(router, delivery("/hooks/github/acme-gh", { zen: "z" }))).toBe(204);
    expect(built).toHaveLength(0);
  });
});

describe("createRelayRouter, not hosted", () => {
  it("leaves /api/hosted/* to the main handler", async () => {
    const router = createRelayRouter({ RELAY_GIT_COMMIT: "abc" }, {}, {
      registry: createTenantRegistry({ env: {}, store: { list: () => Promise.resolve([]) } as unknown as TenantStore }),
      secrets: { get: () => Promise.resolve(null) },
    });
    const req = Object.assign(Readable.from([]), {
      method: "GET", url: "/api/hosted/me", headers: {},
    }) as unknown as IncomingMessage;
    expect(await send(router, req)).not.toBe(401);
  });
});

describe("createRelayRouter, hosted", () => {
  const fixture = (name: string) =>
    JSON.parse(readFileSync(new URL(`./fixtures/github-app/${name}.json`, import.meta.url), "utf8")) as Record<string, unknown>;
  const appSecret = "app-webhook-secret";
  const hostedEnv = {
    KIT_HOSTED: "1",
    KIT_FORGE: "github",
    RELAY_PUBLIC_ORIGIN: "https://relay.cloud.test",
    RELAY_GIT_COMMIT: "abc",
    KIT_GITHUB_APP_ID: "1203344",
    KIT_GITHUB_APP_SLUG: "slopkit-agency",
    KIT_GITHUB_APP_KEY_REF: "bao://platform/github-app#private_key",
    KIT_GITHUB_APP_WEBHOOK_SECRET_REF: "bao://platform/github-app#webhook_secret",
  };
  /** The console signs in with GitHub; the account routes need it. */
  const githubConsoleEnv = {
    ...hostedEnv,
    KIT_CONSOLE_FORGE: "github",
    KIT_CONSOLE_OAUTH_CLIENT_ID: "Iv1.test",
    KIT_CONSOLE_OAUTH_CLIENT_SECRET: "test-client-secret",
  };
  const appSecrets: SecretStore = {
    get: (ref) => Promise.resolve(
      ref === hostedEnv.KIT_GITHUB_APP_WEBHOOK_SECRET_REF ? appSecret : `value-of-${ref}`,
    ),
  };

  /** The fixtures' account: login acme-corp, GitHub id 98123401. */
  const ACME = { login: "acme-corp", accountId: 98123401 };

  /** An in-memory tenant store with the hosted tables. */
  function memoryStore(invites: Array<{ login: string; accountId?: number }> = []) {
    const tenants = new Map<string, Tenant>();
    // By account id; a fixture invite from before ids by its login.
    const invited = new Map<number | string, { login: string; accountId?: number }>(invites.map((i) => [i.accountId ?? i.login, i]));
    /** login → installation id, for the assertions; `waitIds` keys it by account id. */
    const waitlist = new Map<string, number>();
    const waitIds = new Map<number, string>();
    const store: TenantStore = {
      list: () => Promise.resolve([...tenants.values()].map((t) => structuredClone(t))),
      putTenant: (t) => {
        const old = tenants.get(t.id);
        tenants.set(t.id, { ...(old ?? { connections: [], runtimes: [] }), id: t.id, name: t.name });
        return Promise.resolve();
      },
      putConnection: (c) => {
        const tenant = tenants.get(c.tenantId)!;
        tenant.connections = [...tenant.connections.filter((x) => x.id !== c.id), c];
        return Promise.resolve();
      },
      putRuntime: () => Promise.resolve(),
      removeTenant: (id) => Promise.resolve(tenants.delete(id)),
      removeConnection: () => Promise.resolve(false),
      removeRuntime: () => Promise.resolve(false),
      setSuspended: (id, suspended) => {
        const tenant = tenants.get(id);
        if (tenant) tenant.suspended = suspended || undefined;
        return Promise.resolve(!!tenant);
      },
      invite: (e) => {
        invited.set(e.accountId, { login: e.login.toLowerCase(), accountId: e.accountId });
        return Promise.resolve();
      },
      uninvite: (key) => Promise.resolve(invited.delete(key)),
      invites: () => Promise.resolve([...invited.values()].map((i) => ({ ...i, createdAt: "2026-12-19T00:00:00.000Z" }))),
      invitedAccount: (id) => {
        const hit = invited.get(id);
        return Promise.resolve(hit ? { ...hit, createdAt: "2026-12-19T00:00:00.000Z" } : null);
      },
      setWaitlistRequest: () => Promise.resolve(false),
      putWaitlist: (e) => {
        const old = waitIds.get(e.accountId);
        if (old) waitlist.delete(old);
        waitIds.set(e.accountId, e.login.toLowerCase());
        return Promise.resolve(void waitlist.set(e.login.toLowerCase(), e.installationId));
      },
      removeWaitlist: (key) => {
        const login = typeof key === "number" ? waitIds.get(key) : key;
        if (typeof key === "number") waitIds.delete(key);
        return Promise.resolve(login !== undefined && waitlist.delete(login));
      },
      waitlist: () => Promise.resolve([...waitlist].map(([login, installationId]) => ({
        login, installationId, createdAt: "2026-12-19T00:00:00.000Z",
      }))),
    };
    return { store, tenants, waitlist };
  }

  function hostedSetup(
    invites: Array<{ login: string; accountId?: number }> = [],
    extra: { consoleSession?: () => Promise<null> } = {},
    env: NodeJS.ProcessEnv = hostedEnv,
  ) {
    const mem = memoryStore(invites);
    const built: Array<{ env: NodeJS.ProcessEnv; deps: RelayDeps }> = [];
    const seen: string[] = [];
    const router = createRelayRouter(env, {}, {
      registry: createTenantRegistry({ env, store: mem.store }),
      store: mem.store,
      secrets: appSecrets,
      ...extra,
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
    return { router, built, seen, ...mem };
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

  it("serves the account routes, answering 401 without a session", async () => {
    const { router } = hostedSetup([], { consoleSession: async () => null }, githubConsoleEnv);
    const req = Object.assign(Readable.from([]), {
      method: "GET", url: "/api/hosted/me", headers: {},
    }) as unknown as IncomingMessage;
    expect(await send(router, req)).toBe(401);
  });

  it("answers the account routes 404 unless the console signs in with GitHub", async () => {
    const { router } = hostedSetup([], { consoleSession: async () => null });
    const req = Object.assign(Readable.from([]), {
      method: "GET", url: "/api/hosted/me", headers: {},
    }) as unknown as IncomingMessage;
    expect(await send(router, req)).toBe(404);
  });

  it("attaches the runtime an invite carries", async () => {
    const shared = {
      name: "shared", label: "SlopKit shared", url: "https://rig-runtime.slopkit.dev",
      tokenRef: "bao://platform/runtime/shared#token",
    };
    const env = { ...hostedEnv, KIT_HOSTED_RUNTIMES: JSON.stringify([shared]) };
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-shared" });
    const router = createRelayRouter(env, {}, {
      registry: createTenantRegistry({ env, store }),
      store,
      secrets: appSecrets,
      tokensFor: (connection) => ({
        connection,
        forRole: () => Promise.resolve("ghs_installation"),
        service: () => Promise.resolve("ghs_installation"),
        webhookSecret: () => appSecrets.get(connection.webhookSecretRef ?? ""),
      }),
      handlerFor: () => (_req: IncomingMessage, res: ServerResponse) => {
        res.writeHead(204).end();
        return Promise.resolve();
      },
    });
    expect(await send(router, appDelivery("installation", fixture("installation-created")))).toBe(204);
    expect((await store.list())[0]?.defaultRuntime).toBe("slopkit-shared");
  });

  it("uses an invite's runtime once: a reinstall after uninstall comes back without it", async () => {
    const shared = {
      name: "shared", label: "SlopKit shared", url: "https://rig-runtime.slopkit.dev",
      tokenRef: "bao://platform/runtime/shared#token",
    };
    const env = { ...hostedEnv, KIT_HOSTED_RUNTIMES: JSON.stringify([shared]) };
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-shared" });
    const router = createRelayRouter(env, {}, {
      registry: createTenantRegistry({ env, store }),
      store,
      secrets: appSecrets,
      tokensFor: (connection) => ({
        connection,
        forRole: () => Promise.resolve("ghs_installation"),
        service: () => Promise.resolve("ghs_installation"),
        webhookSecret: () => appSecrets.get(connection.webhookSecretRef ?? ""),
      }),
      handlerFor: () => (_req: IncomingMessage, res: ServerResponse) => {
        res.writeHead(204).end();
        return Promise.resolve();
      },
    });
    const created = fixture("installation-created");
    expect(await send(router, appDelivery("installation", created))).toBe(204);
    expect((await store.list())[0]?.defaultRuntime).toBe("slopkit-shared");
    expect((await store.invitedAccount(ACME.accountId))?.runtime).toBeUndefined();
    expect(await send(router, appDelivery("installation", { ...created, action: "deleted" }))).toBe(204);
    expect(await store.invitedAccount(ACME.accountId)).not.toBeNull();
    expect(await send(router, appDelivery("installation", created))).toBe(204);
    const tenant = (await store.list())[0];
    expect(tenant?.id).toBe("gh-98123401");
    expect(tenant?.defaultRuntime).toBeUndefined();
    expect(tenant?.runtimes).toEqual([]);
  });

  it("clears an invite's runtime on uninstall even when it was never used", async () => {
    const env = { ...hostedEnv };
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-shared" });
    const router = createRelayRouter(env, {}, {
      registry: createTenantRegistry({ env, store }),
      store,
      secrets: appSecrets,
    });
    const created = fixture("installation-created");
    expect(await send(router, appDelivery("installation", { ...created, action: "deleted" }))).toBe(204);
    expect(await store.invitedAccount(ACME.accountId)).toMatchObject({ login: "acme-corp" });
    expect((await store.invitedAccount(ACME.accountId))?.runtime).toBeUndefined();
  });

  it("admits without a runtime the invite names but the relay does not offer", async () => {
    const shared = {
      name: "shared", label: "SlopKit shared", url: "https://rig-runtime.slopkit.dev",
      tokenRef: "bao://platform/runtime/shared#token",
    };
    const env = { ...hostedEnv, KIT_HOSTED_RUNTIMES: JSON.stringify([shared]) };
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp", runtime: "slopkit-gone" });
    const router = createRelayRouter(env, {}, {
      registry: createTenantRegistry({ env, store }),
      store,
      secrets: appSecrets,
      tokensFor: (connection) => ({
        connection,
        forRole: () => Promise.resolve("ghs_installation"),
        service: () => Promise.resolve("ghs_installation"),
        webhookSecret: () => appSecrets.get(connection.webhookSecretRef ?? ""),
      }),
      handlerFor: () => (_req: IncomingMessage, res: ServerResponse) => {
        res.writeHead(204).end();
        return Promise.resolve();
      },
    });
    expect(await send(router, appDelivery("installation", fixture("installation-created")))).toBe(204);
    expect((await store.list())[0]?.defaultRuntime).toBeUndefined();
  });

  it("makes tenant gh-<account id> when an invited account installs the App", async () => {
    const { router, tenants, waitlist } = hostedSetup([ACME]);
    expect(await send(router, appDelivery("installation", fixture("installation-created")))).toBe(204);
    expect([...tenants.keys()]).toEqual(["gh-98123401"]);
    expect(tenants.get("gh-98123401")?.connections).toEqual([{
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
    expect(waitlist.size).toBe(0);
  });

  it("waitlists an account that is not invited, and makes no tenant", async () => {
    const { router, tenants, waitlist } = hostedSetup();
    expect(await send(router, appDelivery("installation", fixture("installation-created")))).toBe(202);
    expect(tenants.size).toBe(0);
    expect([...waitlist]).toEqual([["acme-corp", 61834020]]);
  });

  it("removes the tenant when the App is uninstalled, and marks a suspension", async () => {
    const { router, tenants } = hostedSetup([ACME]);
    const created = fixture("installation-created");
    await send(router, appDelivery("installation", created));
    await send(router, appDelivery("installation", { ...created, action: "suspend" }));
    expect(tenants.get("gh-98123401")?.suspended).toBe(true);
    await send(router, appDelivery("installation", { ...created, action: "unsuspend" }));
    expect(tenants.get("gh-98123401")?.suspended).toBeUndefined();
    expect(await send(router, appDelivery("installation", { ...created, action: "deleted" }))).toBe(204);
    expect(tenants.size).toBe(0);
  });

  it("routes an issues delivery to its tenant's handler, signed body intact", async () => {
    const { router, built, seen } = hostedSetup([ACME]);
    await send(router, appDelivery("installation", fixture("installation-created")));
    const issue = fixture("issues-opened");
    expect(await send(router, appDelivery("issues", issue))).toBe(204);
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

  it("answers 202 and wakes nothing for an account with no tenant, or a suspended one", async () => {
    const { router, built } = hostedSetup([ACME]);
    const issue = fixture("issues-opened");
    const stranger = {
      ...issue,
      repository: { full_name: "someone/else", owner: { id: 555, login: "someone" } },
      organization: undefined,
    };
    expect(await send(router, appDelivery("issues", stranger))).toBe(202);
    const created = fixture("installation-created");
    await send(router, appDelivery("installation", created));
    await send(router, appDelivery("installation", { ...created, action: "suspend" }));
    expect(await send(router, appDelivery("issues", issue))).toBe(202);
    expect(built).toHaveLength(0);
  });

  it("admits a waitlisted account on its next delivery once it is invited", async () => {
    const { router, store, tenants, built } = hostedSetup();
    await send(router, appDelivery("installation", fixture("installation-created")));
    await store.invite({ accountId: ACME.accountId, login: "Acme-Corp" });
    expect(await send(router, appDelivery("issues", fixture("issues-opened")))).toBe(204);
    expect([...tenants.keys()]).toEqual(["gh-98123401"]);
    expect(built).toHaveLength(1);
  });

  it("finds no tenant still keyed by its login: the offline migration moves it", async () => {
    const { router, store, tenants, built } = hostedSetup();
    await store.putTenant({ id: "gh-acme-corp", name: "Acme-Corp" });
    expect(await send(router, appDelivery("issues", fixture("issues-opened")))).toBe(202);
    expect([...tenants.keys()]).toEqual(["gh-acme-corp"]);
    expect(built).toHaveLength(0);
  });

  it("keeps a renamed account's tenant, and gives its old login to nobody who registers it again", async () => {
    const { router, tenants, waitlist, built } = hostedSetup([ACME]);
    const created = fixture("installation-created") as {
      installation: { id: number; account: { id: number; login: string } };
    };
    await send(router, appDelivery("installation", created));
    // A renames: the next delivery names the same id with the new login.
    const renamed = structuredClone(created);
    renamed.installation.account.login = "acme-renamed";
    expect(await send(router, appDelivery("installation", { ...renamed, action: "new_permissions_accepted" }))).not.toBe(401);
    expect(tenants.get("gh-98123401")?.name).toBe("acme-renamed");
    // B registers A's old login and installs the App: B has another id, so
    // the invite (by A's id) does not admit B and A's tenant is untouched.
    const taken = structuredClone(created);
    taken.installation.id = 777;
    taken.installation.account = { ...taken.installation.account, id: 555, login: "acme-corp" };
    expect(await send(router, appDelivery("installation", taken))).toBe(202);
    expect([...tenants.keys()]).toEqual(["gh-98123401"]);
    expect([...waitlist]).toEqual([["acme-corp", 777]]);
    const issue = fixture("issues-opened") as Record<string, unknown>;
    const fromB = { ...issue, repository: { full_name: "acme-corp/app", owner: { id: 555, login: "acme-corp" } }, organization: undefined };
    expect(await send(router, appDelivery("issues", fromB))).toBe(202);
    expect(built).toHaveLength(0);
  });

  it("refuses a bad signature before it reads the delivery", async () => {
    const { router, built, waitlist } = hostedSetup();
    expect(await send(router, appDelivery("installation", fixture("installation-created"), "wrong"))).toBe(401);
    expect(await send(router, appDelivery("issues", fixture("issues-opened"), "wrong"))).toBe(401);
    expect(waitlist.size).toBe(0);
    expect(built).toHaveLength(0);
  });

  it("ignores a login that fits no tenant id", async () => {
    const { router, tenants, waitlist } = hostedSetup();
    const created = fixture("installation-created") as { installation: { account: { login: string } } };
    created.installation.account.login = "x".repeat(61);
    expect(await send(router, appDelivery("installation", created))).toBe(202);
    expect(tenants.size + waitlist.size).toBe(0);
  });

  it("closes the env tenant's hooks and the cross-tenant routes", async () => {
    const { router } = hostedSetup();
    for (const path of ["/hooks/github", "/hooks/gitlab", "/debug", "/api/state", "/api/events", "/api/operator/env"]) {
      expect((await call(router, path, path.startsWith("/hooks") ? "POST" : "GET")).status, path).toBe(404);
    }
    expect((await call(router, "/health", "GET")).status).toBe(200);
  });
});
