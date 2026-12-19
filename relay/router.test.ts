import type { IncomingMessage, ServerResponse } from "node:http";
import { describe, expect, it } from "vitest";
import { createTenantRegistry } from "../src/tenants/registry.ts";
import type { SecretStore } from "../src/tenants/secrets.ts";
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
        return (req: IncomingMessage, res: ServerResponse) => {
          seen.push(String(req.url));
          res.writeHead(204).end();
          return Promise.resolve();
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
});
