import type { IncomingMessage, ServerResponse } from "node:http";
import { Readable } from "node:stream";
import { describe, expect, it } from "vitest";
import { createHostedAdmin } from "../console/hosted-admin.ts";
import type { ConsoleSession } from "../console/sessions.ts";
import { createMemoryTenantStore } from "../../src/tenants/memory-store.ts";
import type { SecretStore } from "../../src/tenants/secrets.ts";
import { createHostedAccountHandler, type HostedAdminHandler } from "./hosted-account.ts";

const appSecret = "app-webhook-secret";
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
/** The console signs in with GitHub; the account routes need it. */
const githubConsoleEnv: NodeJS.ProcessEnv = {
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

function call(admin: HostedAdminHandler, url: string, method = "GET") {
  let status = 0;
  let headers: Record<string, string> = {};
  let body = "";
  const req = Object.assign(Readable.from([]), {
    method,
    url,
    headers: {},
  }) as unknown as IncomingMessage;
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
  return createHostedAccountHandler(admin)(req, res, new URL(url, "http://relay.local"))
    .then((claimed) => ({ claimed, status, headers, body }));
}

function accountSetup(env: NodeJS.ProcessEnv, consoleSession: () => Promise<ConsoleSession | null>) {
  const store = createMemoryTenantStore();
  const admin = createHostedAdmin({
    env,
    store,
    secrets: appSecrets,
    session: consoleSession,
    invalidate: () => {},
    publicOrigin: hostedEnv.RELAY_PUBLIC_ORIGIN as string,
  });
  return { admin, store };
}

describe("createHostedAccountHandler", () => {
  it("serves the account routes, answering 401 without a session", async () => {
    const { admin } = accountSetup(githubConsoleEnv, async () => null);
    const res = await call(admin, "/api/hosted/me");
    expect(res.claimed).toBe(true);
    expect(res.status).toBe(401);
  });

  it("answers the account routes 404 unless the console signs in with GitHub", async () => {
    const { admin } = accountSetup(hostedEnv, async () => null);
    const res = await call(admin, "/api/hosted/me");
    expect(res.claimed).toBe(true);
    expect(res.status).toBe(404);
  });

  it("returns false when the account routes do not claim the request, so it falls through", async () => {
    const { admin } = accountSetup(githubConsoleEnv, async () => null);
    expect(await call(admin, "/api/hosted/nope")).toEqual({
      claimed: false,
      status: 0,
      headers: {},
      body: "",
    });
  });

  it("claims only the /api/hosted/ prefix and never consults the admin for another path", async () => {
    const seen: string[] = [];
    const recording: HostedAdminHandler = (_req, _res, url) => {
      seen.push(url.pathname);
      return Promise.resolve(true);
    };
    expect((await call(recording, "/health")).claimed).toBe(false);
    expect((await call(recording, "/api/hosted")).claimed).toBe(false);
    expect(seen).toEqual([]);
    expect((await call(recording, "/api/hosted/me")).claimed).toBe(true);
    expect(seen).toEqual(["/api/hosted/me"]);
  });

  it("returns false when the admin does not claim a hosted account path", async () => {
    const group = createHostedAccountHandler(async () => false);
    const req = Object.assign(Readable.from([]), {
      method: "GET",
      url: "/api/hosted/me",
      headers: {},
    }) as unknown as IncomingMessage;
    let wrote = false;
    const res = {
      headersSent: false,
      writeHead() {
        wrote = true;
        return res;
      },
      end() {
        wrote = true;
        return res;
      },
    } as unknown as ServerResponse;
    expect(await group(req, res, new URL("http://relay.local/api/hosted/me"))).toBe(false);
    expect(wrote).toBe(false);
  });
});
