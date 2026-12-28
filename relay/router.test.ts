import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createTenantRegistry, type TenantRegistry } from "../src/tenants/registry.ts";
import type { SecretStore } from "../src/tenants/secrets.ts";
import { createMemoryTenantStore } from "../src/tenants/memory-store.ts";
import type { TenantStore } from "../src/tenants/store.ts";
import type { Tenant } from "../src/tenants/types.ts";
import { REDRIVE_PATH } from "../src/integration/stall-redrive.ts";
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
  let headers: Record<string, string> = {};
  let body = "";
  const req = { method, url, headers: {}, on: () => req } as unknown as IncomingMessage;
  const res = {
    headersSent: false,
    writeHead(code: number, h?: Record<string, string>) {
      status = code;
      headers = h ?? {};
      return res;
    },
    end(chunk?: string) {
      body = chunk ?? "";
      return res;
    },
  } as unknown as ServerResponse;
  return handler(req, res).then(() => ({ status, headers, body, url: req.url }));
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
  let headers: Record<string, string> = {};
  let body = "";
  const res = {
    headersSent: false,
    writeHead(code: number, h?: Record<string, string>) {
      status = code;
      headers = h ?? {};
      return res;
    },
    end(chunk?: string) {
      body = chunk ?? "";
      return res;
    },
  } as unknown as ServerResponse;
  return handler(req, res).then(() => ({ status, headers, body }));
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
  it("serves a connection hook before the env handler and hands it the rewritten url", async () => {
    const { router, built, seen } = setup(secrets);
    const res = await call(router, "/hooks/gitlab/acme-gl?x=1");
    expect(res).toEqual({
      status: 204,
      headers: {},
      body: "",
      url: "/hooks/gitlab?x=1",
    });
    expect(built).toHaveLength(1);
    expect(built[0]?.deps.connection?.id).toBe("acme-gl");
    expect(seen).toEqual(["/hooks/gitlab?x=1"]);
  });

  it("leaves every other route to the env tenant's handler", async () => {
    const { router, built } = setup(secrets);
    const health = await call(router, "/health", "GET");
    expect(health.status).toBe(200);
    expect(health.body).toBe("ok abc\n");
    const events = await call(router, "/api/events", "GET");
    expect(events.status).toBe(401);
    expect(events.headers).toEqual({ "Content-Type": "application/json" });
    expect(built).toHaveLength(0);
  });

  it("answers /hooks/github/app 404 not found with no Content-Type when not hosted", async () => {
    const { router, built } = setup(secrets);
    const res = await call(router, "/hooks/github/app");
    expect(res).toEqual({
      status: 404,
      headers: {},
      body: "not found",
      url: "/hooks/github/app",
    });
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
    expect((await send(router, req)).status).not.toBe(401);
  });

  it("leaves an unclaimed path and /health to the main handler", async () => {
    const router = createRelayRouter({ RELAY_GIT_COMMIT: "abc" }, {}, {
      registry: createTenantRegistry({ env: {}, store: { list: () => Promise.resolve([]) } as unknown as TenantStore }),
      secrets: { get: () => Promise.resolve(null) },
    });
    const unknown = await call(router, "/no-such-path", "GET");
    expect(unknown).toEqual({
      status: 404,
      headers: {},
      body: "not found",
      url: "/no-such-path",
    });
    const health = await call(router, "/health", "GET");
    expect(health.status).toBe(200);
    expect(health.body).toBe("ok abc\n");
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

  function hostedSetup(
    opts: {
      store?: TenantStore | null;
      env?: NodeJS.ProcessEnv;
      registry?: TenantRegistry;
      consoleSession?: () => Promise<null>;
    } = {},
  ) {
    const env = opts.env ?? hostedEnv;
    const store = opts.store !== undefined ? opts.store : createMemoryTenantStore();
    const built: Array<{ env: NodeJS.ProcessEnv; deps: RelayDeps }> = [];
    const seen: string[] = [];
    const router = createRelayRouter(env, {}, {
      registry: opts.registry ?? createTenantRegistry({ env, store }),
      store,
      secrets: appSecrets,
      ...(opts.consoleSession ? { consoleSession: opts.consoleSession } : {}),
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
    return { router, built, seen, store };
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

  function get(url: string): IncomingMessage {
    return Object.assign(Readable.from([]), {
      method: "GET",
      url,
      headers: {},
    }) as unknown as IncomingMessage;
  }

  it("shares one handler cache between the hosted App and a stored connection hook", async () => {
    const store = createMemoryTenantStore();
    await store.invite({ accountId: ACME.accountId, login: "acme-corp" });
    const { router, built, seen } = hostedSetup({ store });
    await send(router, appDelivery("installation", fixture("installation-created")));
    expect((await send(router, appDelivery("issues", fixture("issues-opened")))).status).toBe(204);
    expect(built).toHaveLength(1);
    const sameRepo = delivery(
      "/hooks/github/gh-98123401?x=1",
      { repository: { full_name: "Acme-Corp/app" } },
      appSecret,
    );
    expect((await send(router, sameRepo)).status).toBe(204);
    expect(built).toHaveLength(1);
    expect(seen[1]).toBe(
      `/hooks/github?x=1 issue_comment ${Buffer.byteLength(JSON.stringify({ repository: { full_name: "Acme-Corp/app" } }))}`,
    );
  });

  it("gives /hooks/github/app to the App group before the connection match, and a trailing slash to the connection lookup", async () => {
    const store = createMemoryTenantStore();
    await store.putTenant({ id: "acme", name: "Acme" });
    await store.putConnection({
      id: "app",
      tenantId: "acme",
      forge: "github",
      apiUrl: "https://api.github.com",
      webUrl: "https://github.com",
      identityMode: "single",
      shared: { username: "app[bot]", tokenRef: "bao://app#key" },
      webhookSecretRef: "bao://app#hook",
    });
    const { router, built } = hostedSetup({ store });
    // Signed with the App's secret: only the App group accepts it, and it
    // answers before any stored connection with the id `app` is looked up.
    expect(await send(router, appDelivery("issues", fixture("issues-opened")))).toEqual({
      status: 202,
      headers: { "Content-Type": "text/plain" },
      body: "no tenant",
    });
    expect(built).toHaveLength(0);
    // `/hooks/github/app/` is not the App path: the connection match takes it.
    const connectionSecret = "value-of-bao://app#hook";
    const req = delivery(
      "/hooks/github/app/",
      { repository: { full_name: "Acme-Corp/app" } },
      connectionSecret,
    );
    expect((await send(router, req)).status).toBe(204);
    expect(built).toHaveLength(1);
    expect(built[0]?.deps.connection?.id).toBe("app");
  });

  it("answers a closed path 404 without a registry lookup or handler build", async () => {
    const registryCalls: string[] = [];
    const registry: TenantRegistry = {
      tenants: () => {
        registryCalls.push("tenants");
        return Promise.resolve([]);
      },
      connection: () => {
        registryCalls.push("connection");
        return Promise.resolve(null);
      },
      tenantOf: () => {
        registryCalls.push("tenantOf");
        return Promise.resolve(null);
      },
      runtime: () => {
        registryCalls.push("runtime");
        return Promise.reject(new Error("no runtime"));
      },
      invalidate: () => {
        registryCalls.push("invalidate");
      },
    };
    const { router, built } = hostedSetup({ store: null, registry });
    for (const [path, method] of [
      ["/hooks/github", "POST"],
      ["/hooks/gitlab", "POST"],
      ["/debug", "GET"],
      ["/api/state", "GET"],
      ["/api/events", "GET"],
      [REDRIVE_PATH, "POST"],
      ["/api/operator/env", "GET"],
    ] as const) {
      expect(await call(router, path, method), path).toEqual({
        status: 404,
        headers: {},
        body: "not found",
        url: path,
      });
    }
    expect(registryCalls).toEqual([]);
    expect(built).toHaveLength(0);
  });

  it("claims /api/hosted/ only when hosted with a store, and lets an unclaimed request fall through", async () => {
    const { router } = hostedSetup({
      env: githubConsoleEnv,
      consoleSession: async () => null,
    });
    expect((await send(router, get("/api/hosted/me"))).status).toBe(401);
    expect(await send(router, get("/api/hosted/nope"))).toEqual({
      status: 404,
      headers: {},
      body: "not found",
    });
    const noStore = hostedSetup({
      store: null,
      env: githubConsoleEnv,
      consoleSession: async () => null,
    });
    expect(await send(noStore.router, get("/api/hosted/me"))).toEqual({
      status: 404,
      headers: {},
      body: "not found",
    });
  });

  it("answers /health and an unclaimed path from the env handler in hosted mode", async () => {
    const { router, built } = hostedSetup();
    const health = await call(router, "/health", "GET");
    expect(health.status).toBe(200);
    expect(health.body).toBe("ok abc\n");
    expect(await call(router, "/no-such-path", "GET")).toEqual({
      status: 404,
      headers: {},
      body: "not found",
      url: "/no-such-path",
    });
    expect(built).toHaveLength(0);
  });
});
