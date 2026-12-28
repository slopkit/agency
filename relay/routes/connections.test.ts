import { createHmac } from "node:crypto";
import { readFileSync } from "node:fs";
import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createTenantRegistry } from "../../src/tenants/registry.ts";
import type { SecretStore } from "../../src/tenants/secrets.ts";
import type { TenantStore } from "../../src/tenants/store.ts";
import type { Tenant } from "../../src/tenants/types.ts";
import { createConnectionsHandler, type ConnectionsRouteDeps } from "./connections.ts";
import type { RouteHandler } from "./types.ts";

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

const secrets: SecretStore = { get: (ref) => Promise.resolve(`value-of-${ref}`) };

function call(handler: RouteHandler, req: IncomingMessage) {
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
  return handler(req, res, new URL(req.url ?? "/", "http://relay.local"))
    .then(() => ({ status, headers, body }));
}

/** A plain request, for the GitLab hook and the refusal paths. */
function request(
  url: string,
  method = "POST",
  headers: Record<string, string> = {},
): IncomingMessage {
  const req = { method, url, headers, on: () => req } as unknown as IncomingMessage;
  return req;
}

/** A signed GitHub delivery carrying `raw`. */
function signed(
  url: string,
  raw: string,
  secret = "value-of-bao://acme#ghhook",
): IncomingMessage {
  const signature = "sha256=" + createHmac("sha256", secret).update(raw).digest("hex");
  return Object.assign(Readable.from([Buffer.from(raw)]), {
    method: "POST",
    url,
    headers: { "x-github-event": "issue_comment", "x-hub-signature-256": signature },
  }) as unknown as IncomingMessage;
}

function delivery(url: string, payload: unknown, secret?: string): IncomingMessage {
  return signed(url, JSON.stringify(payload), secret);
}

function setup(secretStore: SecretStore) {
  const store = { list: () => Promise.resolve([acme]) } as unknown as TenantStore;
  const built: Array<{
    env: NodeJS.ProcessEnv;
    deps: Parameters<ConnectionsRouteDeps["handlerFor"]>[1];
  }> = [];
  const seen: string[] = [];
  const handler = createConnectionsHandler({
    env: { KIT_WEBHOOK_URL: "https://relay.test/hooks/gitlab", RELAY_GIT_COMMIT: "abc" },
    registry: createTenantRegistry({ env: {}, store }),
    secrets: secretStore,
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
  });
  return { handler, built, seen };
}

describe("createConnectionsHandler", () => {
  it("sends a connection's hook to a handler built from its env, once", async () => {
    const { handler, built, seen } = setup(secrets);
    const res = await call(handler, request("/hooks/gitlab/acme-gl?x=1"));
    expect(res).toEqual({ status: 204, headers: {}, body: "" });
    await call(handler, request("/hooks/gitlab/acme-gl"));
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

  it("answers 404 not found with no Content-Type for an unknown, GitHub, or default id", async () => {
    const { handler, built } = setup(secrets);
    for (const url of [
      "/hooks/gitlab/nope",
      "/hooks/gitlab/acme-gh",
      "/hooks/github/acme-gl",
      "/hooks/gitlab/gitlab",
    ]) {
      const res = await call(handler, request(url));
      expect(res, url).toEqual({ status: 404, headers: {}, body: "not found" });
    }
    expect(built).toHaveLength(0);
  });

  it("answers /hooks/github/app 404 not found, matching the connection pattern", async () => {
    const { handler, built } = setup(secrets);
    const res = await call(handler, request("/hooks/github/app"));
    expect(res).toEqual({ status: 404, headers: {}, body: "not found" });
    expect(built).toHaveLength(0);
  });

  it("refuses a non-POST GitHub delivery with 404 not found", async () => {
    const { handler, built } = setup(secrets);
    const res = await call(handler, request("/hooks/github/acme-gh", "GET"));
    expect(res).toEqual({ status: 404, headers: {}, body: "not found" });
    expect(built).toHaveLength(0);
  });

  it("answers 503 when a secret cannot be read, and retries next time", async () => {
    let fail = true;
    const { handler, built } = setup({
      get: (ref) => fail ? Promise.reject(new Error("bao down")) : Promise.resolve(ref),
    });
    const failed = await call(handler, request("/hooks/gitlab/acme-gl"));
    expect(failed.status).toBe(503);
    expect(failed.headers).toEqual({ "Content-Type": "text/plain" });
    expect(failed.body).toBe("connection unavailable");
    fail = false;
    expect((await call(handler, request("/hooks/gitlab/acme-gl"))).status).toBe(204);
    expect(built).toHaveLength(1);
  });

  it("answers an oversized GitHub body 413 with no Content-Type", async () => {
    const { handler, built } = setup(secrets);
    const res = await call(handler, request("/hooks/github/acme-gh", "POST", {
      "content-length": String(4 * 1024 * 1024 + 1),
    }));
    expect(res).toEqual({ status: 413, headers: {}, body: "body too large" });
    expect(built).toHaveLength(0);
  });

  it("answers a signed non-JSON GitHub body 400 with no Content-Type", async () => {
    const { handler, built } = setup(secrets);
    const res = await call(handler, signed("/hooks/github/acme-gh", "not json"));
    expect(res).toEqual({ status: 400, headers: {}, body: "body is not JSON" });
    expect(built).toHaveLength(0);
  });

  it("sends a signed GitHub delivery to its repository's handler, body intact", async () => {
    const { handler, built, seen } = setup(secrets);
    const payload = { action: "created", repository: { full_name: "acme/app" } };
    const first = await call(handler, delivery("/hooks/github/acme-gh?x=1", payload));
    expect(first).toEqual({ status: 204, headers: {}, body: "" });
    expect((await call(handler, delivery("/hooks/github/acme-gh", payload))).status).toBe(204);
    expect((await call(handler, delivery("/hooks/github/acme-gh", {
      repository: { full_name: "acme/other" },
    }))).status).toBe(204);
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

  it("refuses a bad signature with 401 text/plain and builds nothing", async () => {
    const { handler, built } = setup(secrets);
    const req = delivery("/hooks/github/acme-gh", {
      repository: { full_name: "acme/app" },
    }, "wrong");
    const res = await call(handler, req);
    expect(res).toEqual({
      status: 401,
      headers: { "Content-Type": "text/plain" },
      body: "unauthorized",
    });
    expect(built).toHaveLength(0);
  });

  it("acknowledges a delivery that names no repository with a bare 204", async () => {
    const { handler, built } = setup(secrets);
    const res = await call(handler, delivery("/hooks/github/acme-gh", { zen: "z" }));
    expect(res).toEqual({ status: 204, headers: {}, body: "" });
    expect(built).toHaveLength(0);
  });

  it("shares one pending build between concurrent requests for a connection", async () => {
    let release!: () => void;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const { handler, built } = setup({
      get: async (ref) => {
        await gate;
        return `value-of-${ref}`;
      },
    });
    const first = call(handler, request("/hooks/gitlab/acme-gl"));
    const second = call(handler, request("/hooks/gitlab/acme-gl"));
    release();
    expect((await Promise.all([first, second])).map((r) => r.status)).toEqual([204, 204]);
    expect(built).toHaveLength(1);
  });

  it("imports no server module at runtime", () => {
    for (
      const file of [
        "./connections.ts",
        "../connection-handlers.ts",
        "../agent-dispatch/dispatcher.ts",
        "../agent-dispatch/ci.ts",
        "../agent-dispatch/note.ts",
        "../agent-dispatch/open.ts",
        "../agent-dispatch/update.ts",
        "../agent-dispatch/reopen.ts",
        "../agent-dispatch/close.ts",
        "../agent-dispatch/merge.ts",
        "../agent-dispatch/wipe.ts",
        "../agent-dispatch/shared.ts",
        "../agent-dispatch/types.ts",
      ]
    ) {
      const source = readFileSync(new URL(file, import.meta.url), "utf8");
      const runtimeImports = [...source.matchAll(
        /^import\s+(?!type\b)[^;]*?from\s+"([^"]+)"/gm,
      )].map((m) => m[1]);
      expect(runtimeImports, file).not.toContain("../server.ts");
      expect(runtimeImports, file).not.toContain("./server.ts");
    }
  });
});
