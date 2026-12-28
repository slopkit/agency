/**
 * Steps for signed GitHub deliveries.
 *
 * The relay router from this checkout runs on a loopback port with a memory
 * tenant store, a fake secret store and a recording connection handler. The
 * stored-connection hook and the hosted App hook therefore reject signatures,
 * oversized bodies and unparsable deliveries through the product's own reader,
 * over real HTTP.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { createHmac } from "node:crypto";
import http, { type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import { listen } from "../support.ts";
import { createRelayRouter } from "../../relay/server.ts";
import { createMemoryTenantStore } from "../../src/tenants/memory-store.ts";
import { createTenantRegistry } from "../../src/tenants/registry.ts";
import type { SecretStore } from "../../src/tenants/secrets.ts";

const CONNECTION_SECRET = "connection-webhook-secret";
const APP_SECRET = "app-webhook-secret";
const OVERSIZED = 4 * 1024 * 1024 + 1;

type Answer = {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
};

type SignedState = {
  servers: Array<{ close: () => Promise<void> }>;
  base?: string;
  answers?: Record<string, Answer>;
  delivered?: Array<{ url: string; raw: string }>;
  built?: number;
};

function state(ctx: Context): SignedState {
  return ctx.state as unknown as SignedState;
}

function signature(secret: string, raw: string): string {
  return "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
}

function post(
  base: string,
  url: string,
  headers: Record<string, string>,
  body = "",
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${base}${url}`,
      // A refused oversized body leaves the connection unusable, so every
      // delivery gets its own socket.
      { method: "POST", headers, agent: false },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(body);
  });
}

function signedHeaders(secret: string, raw: string): Record<string, string> {
  return {
    "x-github-event": "issues",
    "x-hub-signature-256": signature(secret, raw),
    "content-length": String(Buffer.byteLength(raw)),
  };
}

function oversizedHeaders(): Record<string, string> {
  return { "x-github-event": "issues", "content-length": String(OVERSIZED) };
}

async function serveRouter(
  s: SignedState,
  env: NodeJS.ProcessEnv,
  opts: {
    store: ReturnType<typeof createMemoryTenantStore>;
    secrets: SecretStore;
  },
): Promise<void> {
  const registry = createTenantRegistry({ env, store: opts.store });
  const router = createRelayRouter(env, {}, {
    store: opts.store,
    registry,
    secrets: opts.secrets,
    consoleSession: async () => null,
    handlerFor: () => {
      s.built = (s.built ?? 0) + 1;
      return async (req: IncomingMessage, res: ServerResponse) => {
        const chunks: Buffer[] = [];
        for await (const chunk of req) chunks.push(Buffer.from(chunk as Buffer));
        s.delivered!.push({
          url: req.url ?? "",
          raw: Buffer.concat(chunks).toString("utf8"),
        });
        res.writeHead(204).end();
      };
    },
  });
  const server = await listen(async (req, res) => {
    await router(req, res);
  });
  s.servers.push(server);
  s.base = server.url;
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<SignedState>;
  for (const server of current.servers ?? []) await server.close();
});

Given("a relay with a stored GitHub connection", async (ctx: Context) => {
  const s: SignedState = { servers: [], delivered: [], built: 0 };
  ctx.state = s as unknown as Record<string, unknown>;
  const env: NodeJS.ProcessEnv = {
    KIT_WEBHOOK_TOKEN: "hook-token",
    RIG_RUNTIME_TOKEN: "rig-token",
    RIG_RUNTIME_URL: "https://rig.example",
    KIT_WEBHOOK_URL: "https://relay.test/hooks/gitlab",
    RELAY_GIT_COMMIT: "abc",
  };
  const store = createMemoryTenantStore();
  await store.putTenant({ id: "acme", name: "Acme" });
  await store.putConnection({
    id: "acme-gh",
    tenantId: "acme",
    forge: "github",
    apiUrl: "https://api.github.com",
    webUrl: "https://github.com",
    identityMode: "single",
    shared: { username: "acme[bot]", tokenRef: "bao://acme#app" },
    webhookSecretRef: "bao://acme#ghhook",
  });
  const secrets: SecretStore = {
    get: async (ref) =>
      ref === "bao://acme#ghhook" ? CONNECTION_SECRET : null,
  };
  await serveRouter(s, env, { store, secrets });
});

Given("a hosted relay with its GitHub App configured", async (ctx: Context) => {
  const s: SignedState = { servers: [], delivered: [], built: 0 };
  ctx.state = s as unknown as Record<string, unknown>;
  const env: NodeJS.ProcessEnv = {
    KIT_HOSTED: "1",
    KIT_FORGE: "github",
    KIT_WEBHOOK_TOKEN: "hook-token",
    RIG_RUNTIME_TOKEN: "rig-token",
    RIG_RUNTIME_URL: "https://rig.example",
    RELAY_PUBLIC_ORIGIN: "https://relay.cloud.test",
    RELAY_GIT_COMMIT: "abc",
    KIT_GITHUB_APP_ID: "1203344",
    KIT_GITHUB_APP_SLUG: "slopkit-agency",
    KIT_GITHUB_APP_KEY_REF: "bao://platform/github-app#private_key",
    KIT_GITHUB_APP_WEBHOOK_SECRET_REF: "bao://platform/github-app#webhook_secret",
  };
  const store = createMemoryTenantStore();
  const secrets: SecretStore = {
    get: async (ref) =>
      ref === env.KIT_GITHUB_APP_WEBHOOK_SECRET_REF
        ? APP_SECRET
        : `value-of-${ref}`,
  };
  await serveRouter(s, env, { store, secrets });
});

When(
  "a client sends oversized, wrongly signed, unparsable and signed GitHub deliveries to the connection",
  async (ctx: Context) => {
    const s = state(ctx);
    const base = String(s.base);
    const payload = {
      action: "created",
      repository: { full_name: "acme/app" },
    };
    const raw = JSON.stringify(payload);
    const wrong = "not the webhook secret";
    s.answers = {
      oversized: await post(base, "/hooks/github/acme-gh", oversizedHeaders()),
      badSignature: await post(base, "/hooks/github/acme-gh", {
        "x-github-event": "issues",
        "x-hub-signature-256": signature(wrong, raw),
        "content-length": String(Buffer.byteLength(raw)),
      }, raw),
      badJson: await post(base, "/hooks/github/acme-gh", signedHeaders(CONNECTION_SECRET, "not json"), "not json"),
      signed: await post(base, "/hooks/github/acme-gh?x=1", signedHeaders(CONNECTION_SECRET, raw), raw),
    };
  },
);

Then(
  "the connection refuses an oversized delivery as too large without a content type",
  (ctx: Context) => {
    const answer = state(ctx).answers!.oversized;
    assert.deepEqual(
      { status: answer.status, body: answer.body, contentType: answer.headers["content-type"] },
      { status: 413, body: "body too large", contentType: undefined },
    );
  },
);

Then(
  "the connection refuses a bad signature as unauthorized plain text",
  (ctx: Context) => {
    const answer = state(ctx).answers!.badSignature;
    assert.deepEqual(
      {
        status: answer.status,
        body: answer.body,
        contentType: answer.headers["content-type"],
      },
      { status: 401, body: "unauthorized", contentType: "text/plain" },
    );
  },
);

Then(
  "the connection refuses a signed body that is not JSON without a content type",
  (ctx: Context) => {
    const answer = state(ctx).answers!.badJson;
    assert.deepEqual(
      { status: answer.status, body: answer.body, contentType: answer.headers["content-type"] },
      { status: 400, body: "body is not JSON", contentType: undefined },
    );
  },
);

Then(
  "a signed delivery reaches the connection handler with its body intact",
  (ctx: Context) => {
    const s = state(ctx);
    const payload = { action: "created", repository: { full_name: "acme/app" } };
    assert.equal(s.answers!.signed.status, 204);
    assert.equal(s.built, 1);
    assert.deepEqual(s.delivered, [
      { url: "/hooks/github?x=1", raw: JSON.stringify(payload) },
    ]);
  },
);

When(
  "a client sends unsigned, wrongly signed, unparsable and oversized GitHub deliveries to the App hook",
  async (ctx: Context) => {
    const s = state(ctx);
    const base = String(s.base);
    const raw = JSON.stringify({ action: "created" });
    const wrong = "not the App webhook secret";
    s.answers = {
      unsigned: await post(base, "/hooks/github/app", {
        "x-github-event": "issues",
        "content-length": String(Buffer.byteLength(raw)),
      }, raw),
      badSignature: await post(base, "/hooks/github/app", {
        "x-github-event": "issues",
        "x-hub-signature-256": signature(wrong, raw),
        "content-length": String(Buffer.byteLength(raw)),
      }, raw),
      badJson: await post(base, "/hooks/github/app", signedHeaders(APP_SECRET, "not json"), "not json"),
      oversized: await post(base, "/hooks/github/app", oversizedHeaders()),
    };
  },
);

Then(
  "the App hook refuses an unsigned and a wrongly signed delivery as unauthorized plain text",
  (ctx: Context) => {
    const answers = state(ctx).answers!;
    for (const key of ["unsigned", "badSignature"]) {
      const answer = answers[key];
      assert.deepEqual(
        {
          status: answer.status,
          body: answer.body,
          contentType: answer.headers["content-type"],
        },
        { status: 401, body: "unauthorized", contentType: "text/plain" },
        key,
      );
    }
  },
);

Then(
  "the App hook refuses a signed body that is not JSON without a content type",
  (ctx: Context) => {
    const answer = state(ctx).answers!.badJson;
    assert.deepEqual(
      { status: answer.status, body: answer.body, contentType: answer.headers["content-type"] },
      { status: 400, body: "body is not JSON", contentType: undefined },
    );
  },
);

Then(
  "the App hook refuses an oversized delivery as too large without a content type",
  (ctx: Context) => {
    const answer = state(ctx).answers!.oversized;
    assert.deepEqual(
      { status: answer.status, body: answer.body, contentType: answer.headers["content-type"] },
      { status: 413, body: "body too large", contentType: undefined },
    );
  },
);
