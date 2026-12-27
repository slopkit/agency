import type { IncomingMessage, ServerResponse } from "node:http";
import { afterEach, describe, expect, it } from "vitest";
import { createConsoleHandler, type ConsoleDeps } from "./app.ts";
import { createMemorySessionStore } from "./sessions.ts";
import type { CollectResult } from "./collect.ts";
import type { OAuthConfig } from "./oauth.ts";
import { createRelayHandler } from "../server.ts";
import { mockReqRes, resetRelayState } from "../test-support.ts";

afterEach(resetRelayState);

const ORIGIN = "https://relay.example";
const OAUTH: OAuthConfig = {
  baseUrl: "https://gitlab.example",
  clientId: "client-id",
  clientSecret: "client-secret",
  origin: ORIGIN,
};

const EMPTY_INBOX: CollectResult = {
  projects: [{ id: 8, path: "slopkit/agency", name: "agency" }],
  inbox: {
    needs: [],
    flight: [],
    quiet: [],
    counts: { needs: 0, flight: 0, quiet: 0, projects: 1 },
  },
};

type Call = {
  method?: string;
  url: string;
  headers?: Record<string, string>;
  body?: string;
};

type Result = {
  handled: boolean;
  status: number;
  body: string;
  headers: Record<string, string | string[]>;
};

function makeCall() {
  let resolveDone!: (value: { status: number; body: string }) => void;
  const done = new Promise<{ status: number; body: string }>((resolve) => {
    resolveDone = resolve;
  });
  return { done, resolveDone };
}

async function call(deps: ConsoleDeps, input: Call): Promise<Result> {
  const handler = createConsoleHandler(deps);
  const payload = input.body ?? "";
  const headers: Record<string, string | string[]> = {};
  const req = {
    method: input.method ?? "GET",
    url: input.url,
    headers: input.headers ?? {},
    on(event: string, cb: (chunk?: Buffer) => void) {
      if (event === "data") queueMicrotask(() => cb(Buffer.from(payload)));
      if (event === "end") queueMicrotask(() => cb());
      return req;
    },
  } as unknown as IncomingMessage;

  const { done, resolveDone } = makeCall();
  let status = 0;
  let body = "";
  const res = {
    headersSent: false,
    writeHead(next: number, nextHeaders?: Record<string, string | string[]>) {
      status = next;
      for (const [key, value] of Object.entries(nextHeaders ?? {})) {
        headers[key.toLowerCase()] = value;
      }
      return res;
    },
    end(chunk?: string | Buffer) {
      body = chunk == null
        ? ""
        : Buffer.isBuffer(chunk)
        ? chunk.toString("utf8")
        : String(chunk);
      resolveDone({ status, body });
      return res;
    },
  } as unknown as ServerResponse;

  const handled = await handler(
    req,
    res,
    new URL(input.url, ORIGIN),
  );
  if (!handled) return { handled, status: 404, body: "", headers };
  const finished = await done;
  return { handled, status: finished.status, body: finished.body, headers };
}

function baseDeps(overrides: Partial<ConsoleDeps> = {}): ConsoleDeps {
  return {
    env: {
      KIT_CONSOLE_SECRET: "a-test-secret-that-is-long-enough",
      RELAY_PUBLIC_ORIGIN: ORIGIN,
    },
    store: createMemorySessionStore(),
    oauth: OAUTH,
    collect: async () => EMPTY_INBOX,
    collectSpecs: async () => [],
    collectTask: async () => ({}) as never,
    postComment: async () => ({ id: 1 }),
    debugPage: () => "<html>debug</html>",
    stateJson: async () => ({ ok: true }),
    runtimeUrl: "https://runtime.example",
    publicOrigin: ORIGIN,
    ...overrides,
  };
}

async function seedSession(deps: ConsoleDeps, ttlMs = 60_000) {
  const session = await deps.store.create({
    userId: 7,
    username: "wsosnowski",
    accessToken: "access-1",
    accessExpiresAt: Date.now() + ttlMs,
  });
  return session;
}

describe("route gate", () => {
  it("answers 401 for /api/inbox without a session", async () => {
    const result = await call(baseDeps(), { url: "/api/inbox" });
    expect(result.status).toBe(401);
    expect(JSON.parse(result.body)).toEqual({ error: "sign in required" });
  });

  it("answers 401 for the old /api/state without a session", async () => {
    const result = await call(baseDeps(), { url: "/api/state" });
    expect(result.status).toBe(401);
  });

  it("answers 401 for /debug without a session", async () => {
    const result = await call(baseDeps(), { url: "/debug" });
    expect(result.status).toBe(401);
  });

  it("awaits an async /debug page before answering", async () => {
    // The relay reads the operator panel's project list through this hook, so
    // the page has to finish before the body is written.
    const deps = baseDeps({
      debugPage: async () => {
        await new Promise((resolve) => setTimeout(resolve, 1));
        return "<html>panel</html>";
      },
    });
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/debug",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(200);
    expect(result.body).toContain("panel");
  });

  it("serves the app shell at / without a session", async () => {
    const result = await call(baseDeps(), { url: "/" });
    expect(result.status).toBe(200);
    expect(String(result.headers["content-type"])).toContain("text/html");
    expect(result.body).toContain("app.js");
  });

  it("leaves unknown paths to the caller", async () => {
    const result = await call(baseDeps(), { url: "/hooks/gitlab" });
    expect(result.handled).toBe(false);
  });
});

describe("authenticated requests", () => {
  it("returns the session and the inbox for a valid cookie", async () => {
    const deps = baseDeps();
    const session = await seedSession(deps);
    const cookie = `kit_console=${session.id}`;

    const who = await call(deps, {
      url: "/api/session",
      headers: { cookie },
    });
    expect(who.status).toBe(200);
    expect(JSON.parse(who.body).user).toEqual({
      id: 7,
      username: "wsosnowski",
    });

    const inbox = await call(deps, { url: "/api/inbox", headers: { cookie } });
    expect(inbox.status).toBe(200);
    expect(JSON.parse(inbox.body).projects[0].path).toBe("slopkit/agency");
  });

  it("passes the user's token to the collector, never the relay's", async () => {
    const seen: string[] = [];
    const deps = baseDeps({
      collect: async ({ token }) => {
        seen.push(token);
        return EMPTY_INBOX;
      },
    });
    const session = await seedSession(deps);
    await call(deps, {
      url: "/api/inbox",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(seen).toEqual(["access-1"]);
  });

  it("reports a GitLab failure as 502 rather than an empty inbox", async () => {
    const deps = baseDeps({
      collect: async () => {
        throw new Error("boom");
      },
    });
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/api/inbox",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(502);
  });
});

describe("token refresh", () => {
  it("refreshes an expired access token and serves the request", async () => {
    const deps = baseDeps({
      fetchFn: (async () =>
        new Response(
          JSON.stringify({ access_token: "access-2", expires_in: 7200 }),
          { status: 200, headers: { "content-type": "application/json" } },
        )) as unknown as typeof fetch,
    });
    const session = await deps.store.create({
      userId: 7,
      username: "wsosnowski",
      accessToken: "access-1",
      refreshToken: "refresh-1",
      accessExpiresAt: Date.now() - 1000,
    });
    const seen: string[] = [];
    deps.collect = async ({ token }) => {
      seen.push(token);
      return EMPTY_INBOX;
    };

    const result = await call(deps, {
      url: "/api/inbox",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(200);
    expect(seen).toEqual(["access-2"]);
    expect((await deps.store.get(session.id))?.accessToken).toBe("access-2");
  });

  it("destroys the session when the refresh is refused", async () => {
    const deps = baseDeps({
      fetchFn: (async () =>
        new Response(JSON.stringify({ error: "invalid_grant" }), {
          status: 400,
          headers: { "content-type": "application/json" },
        })) as unknown as typeof fetch,
    });
    const session = await deps.store.create({
      userId: 7,
      username: "wsosnowski",
      accessToken: "access-1",
      refreshToken: "refresh-1",
      accessExpiresAt: Date.now() - 1000,
    });

    const result = await call(deps, {
      url: "/api/inbox",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(401);
    expect(await deps.store.get(session.id)).toBeNull();
  });

  it("destroys a session with an expired token and no refresh token", async () => {
    const deps = baseDeps();
    const session = await deps.store.create({
      userId: 7,
      username: "wsosnowski",
      accessToken: "access-1",
      accessExpiresAt: Date.now() - 1000,
    });
    const result = await call(deps, {
      url: "/api/inbox",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(401);
    expect(await deps.store.get(session.id)).toBeNull();
  });
});

describe("specs", () => {
  it("requires a projectId unless it is asked to choose one", async () => {
    const deps = baseDeps();
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/api/specs",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(400);
  });

  it("?auto=1 picks the first project that has specs", async () => {
    const run = {
      slug: "operator-agent",
      title: "Operator",
      path: "p",
      sourceMrIid: 36,
      url: null,
      epics: [],
      orphans: [],
      counts: { merged: 0, active: 1, blocked: 0, total: 1 },
    };
    const probed: number[] = [];
    const deps = baseDeps({
      collect: async () => ({
        projects: [
          { id: 364, path: "slopkit/rig", name: "rig" },
          { id: 345, path: "slopkit/kit-memory", name: "kit-memory" },
          { id: 102, path: "slopkit/agency", name: "agency" },
        ],
        inbox: EMPTY_INBOX.inbox,
      }),
      collectSpecs: async ({ projectId }) => {
        probed.push(projectId);
        return projectId === 102 ? [run] : [];
      },
    });
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/api/specs?auto=1",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(200);
    const body = JSON.parse(result.body);
    expect(body.projectId).toBe(102);
    expect(body.specs).toHaveLength(1);
    // Stopped at the first hit rather than reading every project.
    expect(probed).toEqual([364, 345, 102]);
  });

  it("?auto=1 reports how far it looked when nothing has specs", async () => {
    const deps = baseDeps({
      collect: async () => ({
        projects: [
          { id: 364, path: "slopkit/rig", name: "rig" },
          { id: 345, path: "slopkit/kit-memory", name: "kit-memory" },
        ],
        inbox: EMPTY_INBOX.inbox,
      }),
      collectSpecs: async () => [],
    collectTask: async () => ({}) as never,
    postComment: async () => ({ id: 1 }),
    });
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/api/specs?auto=1",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body)).toMatchObject({
      projectId: null,
      probed: 2,
      specs: [],
    });
  });

  it("returns the list, then one run when a slug is named", async () => {
    const run = {
      slug: "operator-agent",
      title: "Operator: a chat agent",
      path: ".slopkit/specs/operator-agent/SPEC.md",
      sourceMrIid: 36,
      url: "https://gitlab.example/mr/36",
      epics: [],
      orphans: [],
      counts: { merged: 1, active: 2, blocked: 0, total: 3 },
    };
    const deps = baseDeps({ collectSpecs: async () => [run] });
    const session = await seedSession(deps);
    const cookie = `kit_console=${session.id}`;

    const list = await call(deps, {
      url: "/api/specs?projectId=8",
      headers: { cookie },
    });
    expect(list.status).toBe(200);
    expect(JSON.parse(list.body).specs[0]).toMatchObject({
      slug: "operator-agent",
      counts: { total: 3 },
    });

    const one = await call(deps, {
      url: "/api/specs?projectId=8&slug=operator-agent",
      headers: { cookie },
    });
    expect(one.status).toBe(200);
    expect(JSON.parse(one.body).spec.slug).toBe("operator-agent");
  });

  it("lists several projects at once for a group selection", async () => {
    const run = (slug: string) => ({
      slug,
      title: slug,
      path: `p/${slug}`,
      sourceMrIid: 1,
      url: null,
      epics: [],
      orphans: [],
      counts: { merged: 0, active: 0, blocked: 0, total: 0 },
    });
    const seen: number[] = [];
    const deps = baseDeps({
      collect: async () => ({
        projects: [
          { id: 8, path: "slopkit/agency", name: "agency" },
          { id: 2, path: "slopkit/rig", name: "rig" },
          { id: 9, path: "other/thing", name: "thing" },
        ],
        inbox: EMPTY_INBOX.inbox,
      }),
      collectSpecs: async ({ projectId }) => {
        seen.push(projectId);
        return projectId === 9 ? [] : [run(`spec-${projectId}`)];
      },
    });
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/api/specs?projectIds=8,2,9",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(200);
    const body = JSON.parse(result.body);
    expect([...seen].sort((a, b) => a - b)).toEqual([2, 8, 9]);
    expect(body.specs.map((spec: { projectPath: string }) => spec.projectPath))
      .toEqual(["slopkit/agency", "slopkit/rig"]);
  });

  it("keeps one unreadable project out of the list without emptying it", async () => {
    const deps = baseDeps({
      collect: async () => ({
        projects: [
          { id: 8, path: "slopkit/agency", name: "agency" },
          { id: 2, path: "slopkit/rig", name: "rig" },
        ],
        inbox: EMPTY_INBOX.inbox,
      }),
      collectSpecs: async ({ projectId }) => {
        if (projectId === 2) throw new Error("boom");
        return [{
          slug: "ok",
          title: "ok",
          path: "p",
          sourceMrIid: 1,
          url: null,
          epics: [],
          orphans: [],
          counts: { merged: 0, active: 0, blocked: 0, total: 0 },
        }];
      },
    });
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/api/specs?projectIds=8,2",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body).specs).toHaveLength(1);
  });

  it("refuses a slug that names more than one project", async () => {
    const deps = baseDeps();
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/api/specs?projectIds=8,2&slug=operator-agent",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(400);
  });

  it("answers 404 for a slug it does not have", async () => {
    const deps = baseDeps({ collectSpecs: async () => [] });
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/api/specs?projectId=8&slug=nope",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(404);
  });

  it("passes the user's token to the spec collector", async () => {
    const seen: string[] = [];
    const deps = baseDeps({
      collectSpecs: async ({ token }) => {
        seen.push(token);
        return [];
      },
    });
    const session = await seedSession(deps);
    await call(deps, {
      url: "/api/specs?projectId=8",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(seen).toEqual(["access-1"]);
  });
});

describe("task screen", () => {
  it("requires a project and an MR", async () => {
    const deps = baseDeps();
    const session = await seedSession(deps);
    const cookie = `kit_console=${session.id}`;
    const noProject = await call(deps, {
      url: "/api/task?iid=3",
      headers: { cookie },
    });
    expect(noProject.status).toBe(400);
    const noIid = await call(deps, {
      url: "/api/task?projectId=8",
      headers: { cookie },
    });
    expect(noIid.status).toBe(400);
  });

  it("passes the person's token to the task reader", async () => {
    const seen: string[] = [];
    const deps = baseDeps({
      collectTask: async ({ token }) => {
        seen.push(token);
        return { iid: 3, conversation: [] } as never;
      },
    });
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/api/task?projectId=8&iid=3",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(200);
    expect(seen).toEqual(["access-1"]);
  });

  it("posts a comment as the signed-in user", async () => {
    const posted: Array<{ iid: number; body: string; token: string }> = [];
    const deps = baseDeps({
      postComment: async ({ iid, body, token }) => {
        posted.push({ iid, body, token });
        return { id: 91 };
      },
    });
    const session = await seedSession(deps);
    const result = await call(deps, {
      method: "POST",
      url: "/api/task/comment",
      headers: {
        cookie: `kit_console=${session.id}`,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ projectId: 8, iid: 55, body: "  looks good  " }),
    });
    expect(result.status).toBe(201);
    expect(JSON.parse(result.body)).toEqual({ id: 91 });
    // Trimmed, so a stray newline does not become an empty-looking note.
    expect(posted).toEqual([{ iid: 55, body: "looks good", token: "access-1" }]);
  });

  it("runs a task action as the signed-in user and passes its answer through", async () => {
    const seen: unknown[] = [];
    const deps = baseDeps({
      actOnTask: async (options) => {
        seen.push(options);
        return options.action === "unblock"
          ? { ok: false, status: 409, error: "unblock needs status::blocked; the task is status::draft" }
          : { ok: true, message: "status::draft → status::ready" };
      },
    });
    const session = await seedSession(deps);
    const post = (body: unknown) => call(deps, {
      method: "POST",
      url: "/api/task/action",
      headers: { cookie: `kit_console=${session.id}`, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify(body),
    });
    const ok = await post({ projectId: 8, iid: 55, action: "approve-design" });
    expect(ok.status).toBe(200);
    expect(JSON.parse(ok.body)).toEqual({ message: "status::draft → status::ready" });
    expect(seen).toEqual([{ projectId: 8, iid: 55, token: "access-1", action: "approve-design" }]);
    expect((await post({ projectId: 8, iid: 55, action: "unblock" })).status).toBe(409);
    expect((await post({ projectId: 8, iid: 55, action: "delete-repo" })).status).toBe(400);
  });

  it("answers 501 for actions and diffs when the relay offers none", async () => {
    const deps = baseDeps();
    const session = await seedSession(deps);
    const action = await call(deps, {
      method: "POST",
      url: "/api/task/action",
      headers: { cookie: `kit_console=${session.id}`, origin: ORIGIN, "content-type": "application/json" },
      body: JSON.stringify({ projectId: 8, iid: 55, action: "merge" }),
    });
    expect(action.status).toBe(501);
    const diff = await call(deps, {
      url: "/api/task/diff?projectId=8&iid=55",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(diff.status).toBe(501);
  });

  it("serves a task's diff with the user's token", async () => {
    const deps = baseDeps({
      taskDiff: async ({ token }) => [{
        oldPath: "a.ts", newPath: "a.ts", diff: `+${token}`, newFile: false, deletedFile: false, renamedFile: false,
      }],
    });
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/api/task/diff?projectId=8&iid=55",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(200);
    expect(JSON.parse(result.body).files[0].diff).toBe("+access-1");
  });

  it("refuses an empty comment and a comment from another origin", async () => {
    const deps = baseDeps();
    const session = await seedSession(deps);
    const empty = await call(deps, {
      method: "POST",
      url: "/api/task/comment",
      headers: {
        cookie: `kit_console=${session.id}`,
        origin: ORIGIN,
        "content-type": "application/json",
      },
      body: JSON.stringify({ projectId: 8, iid: 55, body: "   " }),
    });
    expect(empty.status).toBe(400);

    const foreign = await call(deps, {
      method: "POST",
      url: "/api/task/comment",
      headers: {
        cookie: `kit_console=${session.id}`,
        origin: "https://evil.example",
        "content-type": "application/json",
      },
      body: JSON.stringify({ projectId: 8, iid: 55, body: "hi" }),
    });
    expect(foreign.status).toBe(403);
  });
});

describe("origin check", () => {
  it("refuses a POST from another origin", async () => {
    const deps = baseDeps();
    const session = await seedSession(deps);
    const result = await call(deps, {
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: `kit_console=${session.id}`, origin: "https://evil.example" },
    });
    expect(result.status).toBe(403);
    expect(await deps.store.get(session.id)).toBeTruthy();
  });

  it("refuses a POST with no origin and no same-origin hint", async () => {
    const deps = baseDeps();
    const session = await seedSession(deps);
    const result = await call(deps, {
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(403);
  });

  it("accepts a same-origin logout and clears the cookie", async () => {
    const deps = baseDeps();
    const session = await seedSession(deps);
    const result = await call(deps, {
      method: "POST",
      url: "/auth/logout",
      headers: { cookie: `kit_console=${session.id}`, origin: ORIGIN },
    });
    expect(result.status).toBe(204);
    expect(await deps.store.get(session.id)).toBeNull();
    expect(String(result.headers["set-cookie"])).toContain("Max-Age=0");
  });
});

describe("login", () => {
  it("redirects to GitLab with a PKCE challenge and a short-lived state cookie", async () => {
    const result = await call(baseDeps(), { url: "/auth/login" });
    expect(result.status).toBe(302);
    const location = new URL(String(result.headers.location));
    expect(location.origin).toBe("https://gitlab.example");
    expect(location.searchParams.get("code_challenge_method")).toBe("S256");
    expect(location.searchParams.get("scope")).toContain("api");
    const cookie = String(result.headers["set-cookie"]);
    expect(cookie).toContain("HttpOnly");
    expect(cookie).toContain("Secure");
    expect(cookie).toContain("Max-Age=600");
    expect(cookie).not.toContain("code_challenge");
  });

  it("redirects to the review host when the pattern allows it", async () => {
    const deps = baseDeps({ allowedOrigins: "https://kit-relay-rev-*.slopkit.dev" });
    const result = await call(deps, {
      url: "/auth/login",
      headers: {
        host: "kit-relay-rev-plan-relay-console.slopkit.dev",
        "x-forwarded-proto": "https",
      },
    });
    expect(result.status).toBe(302);
    const location = new URL(String(result.headers.location));
    expect(location.searchParams.get("redirect_uri")).toBe(
      "https://kit-relay-rev-plan-relay-console.slopkit.dev/auth/callback",
    );
    expect(String(result.headers["set-cookie"])).toContain("Secure");
  });

  it("refuses to redirect to a host nobody named", async () => {
    const deps = baseDeps({ allowedOrigins: "https://kit-relay-rev-*.slopkit.dev" });
    const result = await call(deps, {
      url: "/auth/login",
      headers: { host: "evil.example", "x-forwarded-proto": "https" },
    });
    const location = new URL(String(result.headers.location));
    expect(location.searchParams.get("redirect_uri")).toBe(
      `${ORIGIN}/auth/callback`,
    );
  });

  it("fails closed when the OAuth app is not configured", async () => {
    const deps = baseDeps({ oauth: null });
    const result = await call(deps, { url: "/auth/login" });
    expect(result.status).toBe(503);
    expect(result.body).toContain("not configured");
  });

  it("rejects a callback whose state does not match", async () => {
    const result = await call(baseDeps(), {
      url: "/auth/callback?code=abc&state=wrong",
    });
    expect(result.status).toBe(400);
    expect(result.body).toContain("sign-in expired");
  });

  it("rejects a callback with no state cookie", async () => {
    const result = await call(baseDeps(), {
      url: "/auth/callback?code=abc&state=whatever",
    });
    expect(result.status).toBe(400);
  });
});

describe("callback failures", () => {
  /** Start a sign-in and return the state cookie plus the state it carries. */
  async function start(deps: ConsoleDeps) {
    const login = await call(deps, { url: "/auth/login" });
    const state = new URL(String(login.headers.location)).searchParams.get(
      "state",
    );
    const setCookie = login.headers["set-cookie"];
    const raw = String(Array.isArray(setCookie) ? setCookie[0] : setCookie);
    const cookie = raw.split(";")[0];
    return { cookie, state: state ?? "" };
  }

  function jsonResponse(body: unknown, status = 200): Response {
    return new Response(JSON.stringify(body), {
      status,
      headers: { "content-type": "application/json" },
    });
  }

  it("names a spent sign-in code instead of blaming GitLab", async () => {
    const deps = baseDeps({
      fetchFn: (async () =>
        jsonResponse(
          { error: "invalid_grant", error_description: "grant is invalid" },
          400,
        )) as unknown as typeof fetch,
    });
    const { cookie, state } = await start(deps);
    const result = await call(deps, {
      url: `/auth/callback?code=abc&state=${state}`,
      headers: { cookie },
    });
    expect(result.status).toBe(400);
    expect(result.body).toContain("expired or was already used");
    expect(result.body).not.toContain("refused the sign-in; try again");
  });

  it("names a rejected OAuth client as a configuration problem", async () => {
    const deps = baseDeps({
      fetchFn: (async () =>
        jsonResponse({ error: "invalid_client" }, 401)) as unknown as typeof fetch,
    });
    const { cookie, state } = await start(deps);
    const result = await call(deps, {
      url: `/auth/callback?code=abc&state=${state}`,
      headers: { cookie },
    });
    expect(result.status).toBe(400);
    expect(result.body).toContain("client id and secret");
  });

  it("separates a profile lookup failure from a refused sign-in", async () => {
    const deps = baseDeps({
      fetchFn: (async (input: string | URL | Request) =>
        String(input).endsWith("/oauth/token")
          ? jsonResponse({ access_token: "tok", expires_in: 7200 })
          : jsonResponse({ message: "401 Unauthorized" }, 401)) as unknown as
          typeof fetch,
    });
    const { cookie, state } = await start(deps);
    const result = await call(deps, {
      url: `/auth/callback?code=abc&state=${state}`,
      headers: { cookie },
    });
    expect(result.status).toBe(400);
    expect(result.body).toContain("would not return your profile");
  });

  it("answers 500 when GitLab signed the person in but the store is down", async () => {
    const store = createMemorySessionStore();
    const deps = baseDeps({
      store: {
        ...store,
        create: () =>
          Promise.reject(new Error("connect ECONNREFUSED 127.0.0.1:5433")),
      },
      fetchFn: (async (input: string | URL | Request) =>
        String(input).endsWith("/oauth/token")
          ? jsonResponse({ access_token: "tok", expires_in: 7200 })
          : jsonResponse({ id: 7, username: "wsosnowski", name: "W" })) as unknown as
          typeof fetch,
    });
    const { cookie, state } = await start(deps);
    const result = await call(deps, {
      url: `/auth/callback?code=abc&state=${state}`,
      headers: { cookie },
    });
    expect(result.status).toBe(500);
    expect(result.body).toContain("Could not keep you signed in");
    expect(result.body).toContain("could not save the session");
  });
});

describe("console through the relay handler", () => {
  it("GET / serves the console app shell", async () => {
    const handler = createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig-runtime.slopkit.dev" },
      {},
    );
    const { req, res, done } = mockReqRes("", "GET", "/");
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(200);
    // The console owns `/`; the old dashboard moved to `/debug`.
    const body = String(result.body);
    expect(body).toContain("app.js");
    expect(body).not.toContain("Recent events");
  });

  it("gates /api/state behind a console session", async () => {
    const handler = createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig.example/" },
      {},
    );
    const { req, res, done } = mockReqRes("", "GET", "/api/state");
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    // It used to be a public JSON snapshot; the console now owns it and the
    // debug page reads it with the session cookie.
    expect(result.status).toBe(401);
  });

  it("gates /debug behind a console session", async () => {
    const handler = createRelayHandler(
      { RIG_RUNTIME_URL: "https://rig.example/" },
      {},
    );
    const { req, res, done } = mockReqRes("", "GET", "/debug");
    const handlerPromise = handler(req, res);
    const result = await done;
    await handlerPromise;
    expect(result.status).toBe(401);
  });
});

describe("console reply headers", () => {
  it("keeps no-store and nosniff on a JSON reply", async () => {
    const deps = baseDeps();
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/api/session",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(200);
    expect(result.headers).toEqual({
      "content-type": "application/json",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
  });

  it("keeps no-store and nosniff on an HTML reply", async () => {
    const deps = baseDeps();
    const session = await seedSession(deps);
    const result = await call(deps, {
      url: "/debug",
      headers: { cookie: `kit_console=${session.id}` },
    });
    expect(result.status).toBe(200);
    expect(result.headers).toEqual({
      "content-type": "text/html; charset=utf-8",
      "cache-control": "no-store",
      "x-content-type-options": "nosniff",
    });
  });
});
