/**
 * Steps for the hosted console's account ownership read.
 *
 * The console's `/api/hosted/*` routes are served by the relay's router in
 * this checkout (`relay/server.ts`), here over a memory tenant store with a
 * signed-in GitHub session. GitHub is a local HTTP server whose membership
 * listing the Scenario sets up, so the owner's answers come from the product's
 * own membership read, not from a copy of it.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { createRelayRouter } from "../../relay/server.ts";
import { createMemoryTenantStore } from "../../src/tenants/memory-store.ts";
import type { ConsoleSession } from "../../relay/console/sessions.ts";

type Reply = {
  status: number;
  body: string;
  headers?: Record<string, string>;
};

type HostedState = {
  servers: Array<{ close: () => Promise<void> }>;
  store: ReturnType<typeof createMemoryTenantStore>;
  consoleUrl?: string;
  githubUrl?: string;
  githubRequests: Array<{ path: string; authorization: string | null }>;
  pages: Reply[];
  answer?: { status: number; body: unknown };
};

const OWNER = { login: "bob", id: 77 };

function state(ctx: Context): HostedState {
  return ctx.state as unknown as HostedState;
}

function membershipPage(status: number, body: string, headers: Record<string, string> = {}): Reply {
  return { status, body, headers };
}

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    Promise.resolve(handler(req, res)).catch((error: unknown) => {
      res.writeHead(500, { "content-type": "text/plain" });
      res.end(String(error));
    });
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("local fake server did not bind a port");
  }
  return {
    url: `http://127.0.0.1:${address.port}`,
    close: () => new Promise<void>((resolve) => server.close(() => resolve())),
  };
}

/** GitHub's membership listing: page 1 by default, the next page when `page=2`. */
async function githubServer(s: HostedState): Promise<{ url: string; close: () => Promise<void> }> {
  return await listen((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    s.githubRequests.push({ path: url.pathname + url.search, authorization: req.headers.authorization ?? null });
    if (url.pathname !== "/user/memberships/orgs") {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ message: "not found" }));
      return;
    }
    const page = Number(url.searchParams.get("page") ?? "1");
    const reply = s.pages[Math.min(page, s.pages.length) - 1] ?? membershipPage(200, "[]");
    res.writeHead(reply.status, { "content-type": "application/json", ...(reply.headers ?? {}) });
    res.end(reply.body);
  });
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<HostedState>;
  for (const server of current.servers ?? []) await server.close();
});

Given(
  "a hosted console signed in to GitHub as {string} with id {int}",
  async (ctx: Context, login: string, userId: number) => {
    const s: HostedState = {
      servers: [],
      store: createMemoryTenantStore(),
      githubRequests: [],
      pages: [membershipPage(200, "[]")],
    };
    ctx.state = s as unknown as Record<string, unknown>;
    const github = await githubServer(s);
    const env: NodeJS.ProcessEnv = {
      KIT_HOSTED: "1",
      RELAY_PUBLIC_ORIGIN: "https://relay.cloud.test",
      KIT_CONSOLE_FORGE: "github",
      KIT_CONSOLE_OAUTH_CLIENT_ID: "Iv1.test",
      KIT_CONSOLE_OAUTH_CLIENT_SECRET: "test-client-secret",
      KIT_HOSTED_ADMINS: "boss:1",
      KIT_HOSTED_RUNTIMES: JSON.stringify([
        { name: "shared", label: "Shared", url: "https://rig-runtime.slopkit.dev", tokenRef: "bao://platform/runtime/shared#token" },
      ]),
      GITHUB_API_URL: github.url,
    };
    const session = async (_req: IncomingMessage): Promise<ConsoleSession | null> => ({
      id: "session",
      userId,
      username: login,
      accessToken: "gho_scenario",
      accessExpiresAt: Date.now() + 60_000,
    });
    const handler = createRelayRouter(env, {}, {
      store: s.store,
      secrets: {
        get: async () => null,
        put: async () => {},
      },
      consoleSession: session,
    });
    const relay = await listen(async (req: IncomingMessage, res: ServerResponse) => {
      await handler(req, res);
    });
    s.servers = [github, relay];
    s.consoleUrl = relay.url;
    s.githubUrl = github.url;
  },
);

Given(
  "the account {string} with id {int} is waiting for approval",
  async (ctx: Context, login: string, accountId: number) => {
    await state(ctx).store.putWaitlist({ login, installationId: 9, accountId });
  },
);

Given(
  "GitHub's membership listing names the organization {string} with id {int}",
  (ctx: Context, login: string, id: number) => {
    const s = state(ctx);
    s.pages = [membershipPage(200, JSON.stringify([
      { state: "active", role: "admin", organization: { id, login } },
    ]))];
  },
);

Given("GitHub's membership listing has a next page", (ctx: Context) => {
  const s = state(ctx);
  const first = s.pages[0];
  if (!first) throw new Error("no membership listing to extend");
  first.headers = {
    ...(first.headers ?? {}),
    link: `<${String(s.githubUrl)}/user/memberships/orgs?page=2>; rel="next"`,
  };
  s.pages[1] = membershipPage(200, "[]");
});

Given("the next membership page is refused with {int}", (ctx: Context, status: number) => {
  state(ctx).pages[1] = membershipPage(status, JSON.stringify({ message: "forbidden" }));
});

Given("GitHub's membership listing is rate limited with {int}", (ctx: Context, status: number) => {
  state(ctx).pages = [membershipPage(status, JSON.stringify({ message: "API rate limit exceeded" }), status === 403
    ? { "x-ratelimit-remaining": "0" }
    : { "retry-after": "60" })];
});

Given("GitHub's membership listing answers with a body that is not JSON", (ctx: Context) => {
  state(ctx).pages = [membershipPage(200, "<html>proxy error</html>")];
});

When("the owner asks the console which accounts they manage", async (ctx: Context) => {
  const s = state(ctx);
  const res = await fetch(`${String(s.consoleUrl)}/api/hosted/me`);
  const body = await res.json().catch(() => null) as unknown;
  s.answer = { status: res.status, body };
});

Then(
  "the console lists the account {string} with tenant id {string} as {string}",
  (ctx: Context, login: string, tenantId: string, accountState: string) => {
    const s = state(ctx);
    const body = s.answer?.body as { accounts?: Array<{ login?: string; tenantId?: string; state?: string }> } | null;
    const listed = body?.accounts?.find((a) => a.tenantId === tenantId);
    assert.ok(listed, `expected ${tenantId} in ${JSON.stringify(body)}`);
    assert.equal(listed.login, login);
    assert.equal(listed.state, accountState);
    assert.equal(s.answer?.status, 200);
  },
);

Then("the console answers that the service is unavailable", (ctx: Context) => {
  const s = state(ctx);
  assert.equal(s.answer?.status, 503);
  assert.deepEqual(s.answer?.body, { error: "unavailable; try again" });
});

Then("the console lists no accounts", (ctx: Context) => {
  const s = state(ctx);
  const body = s.answer?.body as { accounts?: unknown[] } | null;
  assert.equal(s.answer?.status, 200);
  assert.deepEqual(body?.accounts, []);
});

Then("the console's answer is recorded", async (ctx: Context) => {
  await ctx.expect(state(ctx).answer).toMatchSnapshot("console answer");
});
