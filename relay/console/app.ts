/**
 * Console HTTP surface.
 *
 * Routes: `/` (the app shell), `/debug` (the old relay dashboard, now gated),
 * `/auth/login`, `/auth/callback`, `/auth/logout`, and `/api/*`. `/health`, the
 * event read and the re-drive route are answered before the console sees the
 * request, and the operator prefix and the webhook come after it, so this
 * module never has to reason about them.
 *
 * Returns `false` for any path it does not own, so the ordered route list falls
 * through to the next group or its 404.
 */
import { readFile } from "node:fs/promises";
import { join } from "node:path";
import type { IncomingMessage, ServerResponse } from "node:http";
import { readBody } from "../http-body.ts";
import { sendHtml as replyHtml, sendJson as replyJson } from "../reply.ts";
import {
  decrypt,
  encrypt,
  keyFromSecret,
  sameSecret,
} from "./crypto.ts";
import type { ConsoleSession, SessionStore } from "./sessions.ts";
import {
  beginAuthorization,
  exchangeCode,
  fetchCurrentUser,
  forgeName,
  GitLabOAuthError,
  refreshAccessToken,
} from "./oauth.ts";
import type {
  GitLabTokens,
  GitLabUser,
  OAuthChallenge,
  OAuthConfig,
} from "./oauth.ts";
import type { CollectResult } from "./collect.ts";
import type { CollectSpecsOptions } from "./specs.ts";
import type { SpecRun } from "./tree.ts";
import type { TaskView } from "./task.ts";
import { errorMessage } from "../../src/errors.ts";
import type { ChangeDiff } from "../../src/forge/types.ts";
import { isTaskAction, type TaskAction } from "./actions.ts";
import type { TaskActionResult } from "./live.ts";

export type ConsoleDeps = {
  env: NodeJS.ProcessEnv;
  store: SessionStore;
  /** null when the OAuth app is not configured; the gate then fails closed. */
  oauth: OAuthConfig | null;
  collect(options: { token: string; sessionId: string }): Promise<CollectResult>;
  /** Spec runs for one project, optionally one slug. */
  collectSpecs(options: CollectSpecsOptions & { sessionId: string }): Promise<SpecRun[]>;
  /** One MR with its conversation, for the task screen. */
  collectTask(options: {
    projectId: number;
    iid: number;
    token: string;
  }): Promise<TaskView>;
  /** Post a note as the signed-in person. */
  postComment(options: {
    projectId: number;
    iid: number;
    token: string;
    body: string;
  }): Promise<{ id: number }>;
  /**
   * A status action, a merge or a stop on one task, as the signed-in person
   * (`relay/console/actions.ts`). Absent: the routes answer 501.
   */
  actOnTask?(options: {
    projectId: number;
    iid: number;
    token: string;
    action: TaskAction;
    note?: string;
  }): Promise<TaskActionResult>;
  /** One task's file diffs. Absent: the route answers 501. */
  taskDiff?(options: {
    projectId: number;
    iid: number;
    token: string;
  }): Promise<ChangeDiff[]>;
  /** Renders `/debug`. Injected so tests do not need the relay modules. */
  debugPage(): string | Promise<string>;
  /**
   * Payload behind `/api/state`, kept for the debug page's poller. Async now
   * that the events it carries can come from Postgres.
   */
  stateJson(): Promise<unknown>;
  runtimeUrl: string;
  /** Canonical origin; the fallback when a request's host is not allowed. */
  publicOrigin: string;
  /**
   * Extra origins this deployment may be served from, comma separated, `*`
   * allowed in the host (`https://kit-relay-rev-*.slopkit.dev`). Review apps use
   * it so the redirect and the cookie stay on the host being reviewed.
   */
  allowedOrigins?: string;
  fetchFn?: typeof fetch;
  /** Directory holding the app files; defaults to `relay/ui`. */
  uiDir?: string;
  now?: () => number;
};

const SESSION_COOKIE = "kit_console";
const STATE_COOKIE = "kit_console_oauth";
const SESSION_TTL_SECONDS = 30 * 24 * 60 * 60;
const STATE_TTL_SECONDS = 10 * 60;

type ConsoleContext = {
  deps: ConsoleDeps;
  key: Buffer | null;
  url: URL;
  req: IncomingMessage;
  res: ServerResponse;
};

export function createConsoleHandler(deps: ConsoleDeps) {
  let key: Buffer | null = null;
  const secret = (deps.env.KIT_CONSOLE_SECRET || "").trim();
  if (secret) {
    try {
      key = keyFromSecret(secret);
    } catch {
      key = null;
    }
  }

  const ctxBase = { deps, key };

  return async function handleConsole(
    req: IncomingMessage,
    res: ServerResponse,
    url: URL,
  ): Promise<boolean> {
    const path = url.pathname;
    const ctx: ConsoleContext = { ...ctxBase, url, req, res };

    if (path === "/auth/login" && req.method === "GET") {
      login(ctx);
      return true;
    }
    if (path === "/auth/callback" && req.method === "GET") {
      await callback(ctx);
      return true;
    }
    if (path === "/auth/logout" && req.method === "POST") {
      await logout(ctx);
      return true;
    }
    if (path === "/api/session" && req.method === "GET") {
      await apiSession(ctx);
      return true;
    }
    if (path === "/api/inbox" && req.method === "GET") {
      await withSession(ctx, (session) => apiInbox(ctx, session));
      return true;
    }
    if (path === "/api/task" && req.method === "GET") {
      await withSession(ctx, (session) => apiTask(ctx, session));
      return true;
    }
    if (path === "/api/task/comment" && req.method === "POST") {
      await withSession(ctx, (session) => apiComment(ctx, session));
      return true;
    }
    if (path === "/api/task/action" && req.method === "POST") {
      await withSession(ctx, (session) => apiTaskAction(ctx, session));
      return true;
    }
    if (path === "/api/task/diff" && req.method === "GET") {
      await withSession(ctx, (session) => apiTaskDiff(ctx, session));
      return true;
    }
    if (path === "/api/specs" && req.method === "GET") {
      await withSession(ctx, (session) => apiSpecs(ctx, session));
      return true;
    }
    if (path === "/api/projects" && req.method === "GET") {
      await withSession(ctx, (session) => apiProjects(ctx, session));
      return true;
    }
    if (path === "/api/state" && req.method === "GET") {
      await withSession(ctx, async () => {
        sendJson(res, 200, await deps.stateJson());
      });
      return true;
    }
    if (path === "/debug" && req.method === "GET") {
      await withSession(ctx, async () => {
        sendHtml(res, 200, await deps.debugPage());
      });
      return true;
    }
    if (path === "/" && req.method === "GET") {
      await serveApp(ctx, "index.html");
      return true;
    }
    if (req.method === "GET" && ASSETS[path]) {
      await serveApp(ctx, ASSETS[path]);
      return true;
    }
    return false;
  };
}

const ASSETS: Record<string, string> = {
  "/app.js": "app.js",
  "/hosted-views.js": "hosted-views.js",
  "/styles.css": "styles.css",
  "/fonts/bricolage.woff2": "fonts/bricolage.woff2",
  "/fonts/geist-mono.woff2": "fonts/geist-mono.woff2",
};

const CONTENT_TYPES: Record<string, string> = {
  html: "text/html; charset=utf-8",
  js: "text/javascript; charset=utf-8",
  css: "text/css; charset=utf-8",
  woff2: "font/woff2",
};

async function serveApp(ctx: ConsoleContext, file: string): Promise<void> {
  const dir = ctx.deps.uiDir || join(import.meta.dirname, "..", "ui");
  const ext = file.split(".").pop() || "";
  try {
    const body = await readFile(join(dir, file));
    ctx.res.writeHead(200, {
      "Content-Type": CONTENT_TYPES[ext] || "application/octet-stream",
      "Cache-Control": ext === "html" ? "no-cache" : "public, max-age=300",
      "X-Content-Type-Options": "nosniff",
    }).end(body);
  } catch {
    ctx.res.writeHead(404, { "Content-Type": "text/plain" }).end("not found");
  }
}

/* ── origin ────────────────────────────────────────────────────────────── */

function patternToRegExp(pattern: string): RegExp {
  const escaped = pattern.trim().replace(/\/$/, "").replace(
    /[.*+?^${}()|[\]\\]/g,
    "\\$&",
  );
  return new RegExp(`^${escaped.replaceAll("\\*", "[a-z0-9-]+")}$`, "i");
}

/**
 * The origin this request is being served from, if we are allowed to trust it.
 *
 * A review app has its own host, and a cookie or redirect pointing at production
 * would strand the person on the wrong site. Only hosts we name are trusted;
 * anything else falls back to the canonical origin, so a forged Host header
 * cannot turn sign-in into an open redirect.
 */
export function requestOrigin(
  req: IncomingMessage,
  deps: Pick<ConsoleDeps, "publicOrigin" | "allowedOrigins">,
): string {
  const canonical = deps.publicOrigin.replace(/\/$/, "");
  const forwardedHost = String(
    req.headers["x-forwarded-host"] || "",
  ).split(",")[0].trim();
  const host = forwardedHost || String(req.headers.host || "").trim();
  if (!host) return canonical;
  const proto = String(req.headers["x-forwarded-proto"] || "").split(",")[0]
    .trim() || (canonical.startsWith("https://") ? "https" : "http");
  const candidate = `${proto}://${host}`.replace(/\/$/, "");
  if (candidate === canonical) return canonical;
  const patterns = (deps.allowedOrigins || "")
    .split(",")
    .map((part) => part.trim())
    .filter(Boolean);
  for (const pattern of patterns) {
    if (patternToRegExp(pattern).test(candidate)) return candidate;
  }
  return canonical;
}

/* ── auth ──────────────────────────────────────────────────────────────── */

function login(ctx: ConsoleContext): void {
  const { deps } = ctx;
  if (!deps.oauth || !ctx.key) {
    sendLoginUnavailable(ctx);
    return;
  }
  const { url, challenge } = beginAuthorization(
    deps.oauth,
    requestOrigin(ctx.req, deps),
  );
  const payload = encrypt(
    ctx.key,
    JSON.stringify({ ...challenge, at: Date.now() }),
  );
  ctx.res.writeHead(302, {
    Location: url,
    "Set-Cookie": cookie(STATE_COOKIE, payload, {
      maxAge: STATE_TTL_SECONDS,
      secure: deps.publicOrigin.startsWith("https://"),
    }),
    "Cache-Control": "no-store",
  }).end();
}

function sendLoginUnavailable(ctx: ConsoleContext): void {
  sendHtml(
    ctx.res,
    503,
    `<!doctype html><meta charset="utf-8"><title>kit-relay</title>
     <body style="font:16px system-ui;background:#0a0c0f;color:#e8ecf0;padding:2rem">
     <h1 style="font-size:20px">Console sign-in is not configured</h1>
     <p style="color:#919ba8">The relay is missing KIT_CONSOLE_OAUTH_CLIENT_ID,
     KIT_CONSOLE_OAUTH_CLIENT_SECRET, KIT_CONSOLE_SECRET, or RELAY_PUBLIC_ORIGIN.
     Webhooks and /health are unaffected.</p></body>`,
  );
}

async function callback(ctx: ConsoleContext): Promise<void> {
  const { deps, url, req, res } = ctx;
  if (!deps.oauth || !ctx.key) return sendLoginUnavailable(ctx);

  const state = url.searchParams.get("state") || "";
  const code = url.searchParams.get("code") || "";
  const raw = readCookie(req, STATE_COOKIE);
  if (!raw || !code || !state) return fail(ctx, "sign-in expired; try again");

  let challenge: OAuthChallenge & { at?: number };
  try {
    challenge = JSON.parse(decrypt(ctx.key, raw));
  } catch {
    return fail(ctx, "sign-in state is unreadable; try again");
  }
  if (!sameSecret(challenge.state, state)) {
    return fail(ctx, "sign-in state did not match; try again");
  }
  if (challenge.at && Date.now() - challenge.at > STATE_TTL_SECONDS * 1000) {
    return fail(ctx, "sign-in took too long; try again");
  }

  let tokens: GitLabTokens;
  try {
    tokens = await exchangeCode(
      deps.oauth,
      {
        code,
        verifier: challenge.verifier,
        origin: requestOrigin(req, deps),
      },
      deps.fetchFn ?? fetch,
    );
  } catch (error) {
    console.error(`relay: console token exchange failed: ${errorMessage(error)}`);
    return fail(ctx, describeOAuthError(error, forgeName(deps.oauth)));
  }

  let user: GitLabUser;
  try {
    user = await fetchCurrentUser(
      deps.oauth,
      tokens.accessToken,
      deps.fetchFn ?? fetch,
    );
  } catch (error) {
    console.error(`relay: console user lookup failed: ${errorMessage(error)}`);
    return fail(
      ctx,
      `${forgeName(deps.oauth)} accepted the sign-in but would not return your profile. ` +
        "The relay log has the status; try again.",
    );
  }

  // The GitLab grant is spent by now, so a store failure is the relay's
  // problem, not the person's: say so and answer 500 instead of blaming the
  // OAuth exchange.
  let session;
  try {
    session = await deps.store.create({
      userId: user.id,
      username: user.username,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken,
      accessExpiresAt: tokens.accessExpiresAt,
    });
  } catch (error) {
    console.error(`relay: console session store failed: ${errorMessage(error)}`);
    return fail(
      ctx,
      `You signed in to ${forgeName(deps.oauth)}, but the relay could not save the session. ` +
        "The relay log has the detail; an operator has to fix the console " +
        "database before sign-in works.",
      { status: 500, title: "Could not keep you signed in" },
    );
  }

  res.writeHead(302, {
    Location: "/",
    "Set-Cookie": [
      cookie(SESSION_COOKIE, session.id, {
        maxAge: SESSION_TTL_SECONDS,
        secure: deps.publicOrigin.startsWith("https://"),
      }),
      cookie(STATE_COOKIE, "", { maxAge: 0 }),
    ],
    "Cache-Control": "no-store",
  }).end();
}

/**
 * What the person can act on. `invalid_grant` after a failed first attempt is
 * the common one: the code was already spent (a reload of this URL replays it),
 * so the fix is to start again rather than retry the same link.
 */
function describeOAuthError(error: unknown, forge = "GitLab"): string {
  if (!(error instanceof GitLabOAuthError)) {
    return `${forge} could not be reached for the token exchange. ` +
      "The relay log has the detail; try again.";
  }
  switch (error.code) {
    // GitHub says `bad_verification_code` for a spent or expired code.
    case "invalid_grant":
    case "bad_verification_code":
      return "The sign-in code expired or was already used. " +
        "Start the sign-in again from the console.";
    case "invalid_client":
    case "incorrect_client_credentials":
      return `${forge} rejected the relay's OAuth client. ` +
        "An operator has to check the console client id and secret.";
    default: {
      const reason = error.code || (error.status ? `HTTP ${error.status}` : "");
      return reason
        ? `${forge} refused the sign-in (${reason}). The relay log has the detail.`
        : `${forge} refused the sign-in. The relay log has the detail.`;
    }
  }
}

async function logout(ctx: ConsoleContext): Promise<void> {
  if (!originAllowed(ctx.req, ctx.deps)) {
    return sendJson(ctx.res, 403, { error: "bad origin" });
  }
  const raw = readCookie(ctx.req, SESSION_COOKIE);
  if (raw) await ctx.deps.store.destroy(raw);
  ctx.res.writeHead(204, {
    "Set-Cookie": cookie(SESSION_COOKIE, "", { maxAge: 0 }),
  }).end();
}

function fail(
  ctx: ConsoleContext,
  message: string,
  options: { status?: number; title?: string } = {},
): void {
  sendHtml(
    ctx.res,
    options.status ?? 400,
    `<!doctype html><meta charset="utf-8"><title>kit-relay</title>
     <body style="font:16px system-ui;background:#0a0c0f;color:#e8ecf0;padding:2rem">
     <h1 style="font-size:20px">${escapeHtml(options.title ?? "Could not sign you in")}</h1>
     <p style="color:#919ba8">${escapeHtml(message)}</p>
     <p><a href="/" style="color:#b6f04a">Back to the console</a></p></body>`,
  );
}

/* ── session resolution ────────────────────────────────────────────────── */

export async function resolveSession(
  req: IncomingMessage,
  deps: ConsoleDeps,
): Promise<ConsoleSession | null> {
  const raw = readCookie(req, SESSION_COOKIE);
  if (!raw) return null;
  const session = await deps.store.get(raw);
  if (!session) return null;
  if (session.accessExpiresAt > Date.now() + 5_000) return session;

  // Expired or about to expire: refresh once, and drop the session if GitLab
  // says the grant is gone.
  if (!deps.oauth || !session.refreshToken) {
    await deps.store.destroy(raw);
    return null;
  }
  try {
    const tokens = await refreshAccessToken(
      deps.oauth,
      session.refreshToken,
      deps.fetchFn ?? fetch,
    );
    await deps.store.updateTokens(raw, {
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? session.refreshToken,
      accessExpiresAt: tokens.accessExpiresAt,
    });
    return {
      ...session,
      accessToken: tokens.accessToken,
      refreshToken: tokens.refreshToken ?? session.refreshToken,
      accessExpiresAt: tokens.accessExpiresAt,
    };
  } catch {
    await deps.store.destroy(raw);
    return null;
  }
}

async function withSession(
  ctx: ConsoleContext,
  run: (session: ConsoleSession) => Promise<void> | void,
): Promise<void> {
  const session = await resolveSession(ctx.req, ctx.deps);
  if (!session) {
    sendJson(ctx.res, 401, { error: "sign in required" });
    return;
  }
  if (!originAllowed(ctx.req, ctx.deps)) {
    sendJson(ctx.res, 403, { error: "bad origin" });
    return;
  }
  await run(session);
}

/**
 * Whether this request may act on this origin. A safe method needs no check;
 * a write compares its Origin with the trusted origin, or, when the browser
 * sends none, admits only a top-level same-origin navigation (`Sec-Fetch-Site`).
 */
export function originAllowed(
  req: IncomingMessage,
  deps: Pick<ConsoleDeps, "publicOrigin" | "allowedOrigins">,
): boolean {
  const method = (req.method || "GET").toUpperCase();
  if (method === "GET" || method === "HEAD") return true;
  const origin = String(req.headers.origin || "");
  const expected = requestOrigin(req, deps);
  if (origin && expected) return origin.replace(/\/$/, "") === expected;
  return String(req.headers["sec-fetch-site"] || "") === "same-origin";
}

/* ── api ───────────────────────────────────────────────────────────────── */

async function apiSession(ctx: ConsoleContext): Promise<void> {
  const session = await resolveSession(ctx.req, ctx.deps);
  const forge = ctx.deps.oauth?.forge ?? "gitlab";
  if (!session) {
    sendJson(ctx.res, 401, { error: "sign in required", forge });
    return;
  }
  sendJson(ctx.res, 200, {
    user: { id: session.userId, username: session.username },
    runtimeUrl: ctx.deps.runtimeUrl,
    forge,
  });
}

async function apiInbox(
  ctx: ConsoleContext,
  session: ConsoleSession,
): Promise<void> {
  try {
    const result = await ctx.deps.collect({
      token: session.accessToken,
      sessionId: session.id,
    });
    sendJson(ctx.res, 200, result);
  } catch (error) {
    console.error(`relay: console inbox failed: ${errorMessage(error)}`);
    sendJson(ctx.res, 502, { error: "forge read failed" });
  }
}

/** How many projects `?auto=1` probes before giving up. */
const AUTO_PROBE_LIMIT = 8;

/** A rail group selection may name several projects; keep the fan-out bounded. */
const MAX_SPEC_PROJECTS = 12;

/** A positive integer id from a query or body value, or null. */
function positiveInt(value: unknown): number | null {
  const id = Number(value);
  return Number.isInteger(id) && id > 0 ? id : null;
}

function summarise(runs: SpecRun[], project?: { id: number; path?: string }) {
  return runs.map((run) => ({
    slug: run.slug,
    title: run.title,
    counts: run.counts,
    url: run.url,
    epics: run.epics.length,
    ...(project ? { projectId: project.id, projectPath: project.path } : {}),
  }));
}

async function apiSpecs(
  ctx: ConsoleContext,
  session: ConsoleSession,
): Promise<void> {
  const slug = (ctx.url.searchParams.get("slug") || "").trim();
  if (ctx.url.searchParams.get("auto") === "1") {
    await autoSpecs(ctx, session);
    return;
  }

  // A rail selection can be one project, or every project under a group.
  const requestedIds = (ctx.url.searchParams.get("projectIds") || "")
    .split(",")
    .map((part) => positiveInt(part.trim()))
    .filter((id): id is number => id !== null);
  const single = positiveInt(ctx.url.searchParams.get("projectId"));
  const ids = [...new Set(
    requestedIds.length
      ? requestedIds
      : single !== null
      ? [single]
      : [],
  )];
  if (!ids.length) {
    sendJson(ctx.res, 400, { error: "projectId or projectIds is required" });
    return;
  }
  if (slug && ids.length !== 1) {
    sendJson(ctx.res, 400, { error: "slug needs exactly one project" });
    return;
  }
  const selected = ids.slice(0, MAX_SPEC_PROJECTS);
  const projectId = selected[0];
  if (!slug && selected.length > 1) {
    await listSpecsForProjects(ctx, session, selected);
    return;
  }
  try {
    const runs = await ctx.deps.collectSpecs({
      projectId,
      token: session.accessToken,
      sessionId: session.id,
      ...(slug ? { slug } : {}),
    });
    if (slug) {
      const found = runs[0];
      if (!found) {
        sendJson(ctx.res, 404, { error: "no such spec" });
        return;
      }
      sendJson(ctx.res, 200, { spec: found });
      return;
    }
    sendJson(ctx.res, 200, { projectId, specs: summarise(runs) });
  } catch (error) {
    console.error(`relay: console specs failed: ${errorMessage(error)}`);
    sendJson(ctx.res, 502, { error: "forge read failed" });
  }
}

/**
 * One spec list across several projects, for a group selection in the rail.
 *
 * Each project is read with the person's own token and a failure in one of them
 * is a gap in the list, not an empty page: the runs are labelled with the
 * project they came from so the list stays readable.
 */
async function listSpecsForProjects(
  ctx: ConsoleContext,
  session: ConsoleSession,
  projectIds: number[],
): Promise<void> {
  try {
    const { projects } = await ctx.deps.collect({
      token: session.accessToken,
      sessionId: session.id,
    });
    const pathById = new Map(projects.map((project) => [project.id, project.path]));
    const perProject = await Promise.all(
      projectIds.map((projectId) =>
        ctx.deps.collectSpecs({
          projectId,
          token: session.accessToken,
          sessionId: session.id,
        }).catch((error) => {
          console.error(
            `relay: console specs failed project=${projectId}: ${errorMessage(error)}`,
          );
          return [];
        })
      ),
    );
    const specs = perProject.flatMap((runs, index) =>
      summarise(runs, {
        id: projectIds[index],
        path: pathById.get(projectIds[index]),
      })
    );
    sendJson(ctx.res, 200, { projectIds, specs });
  } catch (error) {
    console.error(`relay: console specs list failed: ${errorMessage(error)}`);
    sendJson(ctx.res, 502, { error: "forge read failed" });
  }
}

/**
 * Pick a project that actually has specs.
 *
 * "All projects" is ordered by last activity, and the busiest project is not
 * the one with a spec tree — scoping the page to the first one showed an empty
 * list on a group with sixteen runs. Probe in order, cheapest call first (a
 * project with no `.slopkit` plans costs two tree reads), and stop at the first
 * project that has any.
 */
async function autoSpecs(
  ctx: ConsoleContext,
  session: ConsoleSession,
): Promise<void> {
  try {
    const { projects } = await ctx.deps.collect({
      token: session.accessToken,
      sessionId: session.id,
    });
    for (const project of projects.slice(0, AUTO_PROBE_LIMIT)) {
      const runs = await ctx.deps.collectSpecs({
        projectId: project.id,
        token: session.accessToken,
        sessionId: session.id,
      }).catch(() => []);
      if (runs.length > 0) {
        sendJson(ctx.res, 200, {
          projectId: project.id,
          probed: projects.slice(0, AUTO_PROBE_LIMIT).length,
          specs: summarise(runs, project),
        });
        return;
      }
    }
    sendJson(ctx.res, 200, {
      projectId: null,
      probed: Math.min(projects.length, AUTO_PROBE_LIMIT),
      specs: [],
    });
  } catch (error) {
    console.error(`relay: console specs probe failed: ${errorMessage(error)}`);
    sendJson(ctx.res, 502, { error: "forge read failed" });
  }
}

/** Largest note the console will post; GitLab accepts more, nobody reads it. */
const MAX_COMMENT_BYTES = 60_000;

async function apiTask(
  ctx: ConsoleContext,
  session: ConsoleSession,
): Promise<void> {
  const projectId = positiveInt(ctx.url.searchParams.get("projectId"));
  const iid = positiveInt(ctx.url.searchParams.get("iid"));
  if (projectId === null) {
    sendJson(ctx.res, 400, { error: "projectId is required" });
    return;
  }
  if (iid === null) {
    sendJson(ctx.res, 400, { error: "iid is required" });
    return;
  }
  try {
    const task = await ctx.deps.collectTask({
      projectId,
      iid,
      token: session.accessToken,
    });
    sendJson(ctx.res, 200, { task });
  } catch (error) {
    console.error(`relay: console task failed: ${errorMessage(error)}`);
    sendJson(ctx.res, 502, { error: "forge read failed" });
  }
}

async function apiComment(
  ctx: ConsoleContext,
  session: ConsoleSession,
): Promise<void> {
  const body = await readJsonBody(ctx.req);
  if (!body) {
    sendJson(ctx.res, 400, { error: "expected a JSON body" });
    return;
  }
  const projectId = positiveInt(body.projectId);
  const iid = positiveInt(body.iid);
  const text = typeof body.body === "string" ? body.body.trim() : "";
  if (projectId === null) {
    sendJson(ctx.res, 400, { error: "projectId is required" });
    return;
  }
  if (iid === null) {
    sendJson(ctx.res, 400, { error: "iid is required" });
    return;
  }
  if (!text) {
    sendJson(ctx.res, 400, { error: "a comment needs a body" });
    return;
  }
  if (Buffer.byteLength(text, "utf8") > MAX_COMMENT_BYTES) {
    sendJson(ctx.res, 413, { error: "comment is too long" });
    return;
  }
  try {
    const note = await ctx.deps.postComment({
      projectId,
      iid,
      token: session.accessToken,
      body: text,
    });
    sendJson(ctx.res, 201, { id: note.id });
  } catch (error) {
    console.error(`relay: console comment failed: ${errorMessage(error)}`);
    sendJson(ctx.res, 502, { error: "gitlab write failed" });
  }
}

async function apiTaskAction(
  ctx: ConsoleContext,
  session: ConsoleSession,
): Promise<void> {
  if (!ctx.deps.actOnTask) {
    sendJson(ctx.res, 501, { error: "task actions are not available here" });
    return;
  }
  const body = await readJsonBody(ctx.req);
  if (!body) {
    sendJson(ctx.res, 400, { error: "expected a JSON body" });
    return;
  }
  const projectId = positiveInt(body.projectId);
  const iid = positiveInt(body.iid);
  if (projectId === null) {
    sendJson(ctx.res, 400, { error: "projectId is required" });
    return;
  }
  if (iid === null) {
    sendJson(ctx.res, 400, { error: "iid is required" });
    return;
  }
  if (!isTaskAction(body.action)) {
    sendJson(ctx.res, 400, { error: "unknown action" });
    return;
  }
  const note = typeof body.note === "string" ? body.note.trim() : "";
  if (Buffer.byteLength(note, "utf8") > MAX_COMMENT_BYTES) {
    sendJson(ctx.res, 413, { error: "note is too long" });
    return;
  }
  try {
    const result = await ctx.deps.actOnTask({
      projectId,
      iid,
      token: session.accessToken,
      action: body.action,
      ...(note ? { note } : {}),
    });
    if (result.ok) sendJson(ctx.res, 200, { message: result.message });
    else sendJson(ctx.res, result.status, { error: result.error });
  } catch (error) {
    console.error(`relay: console action ${body.action} failed: ${errorMessage(error)}`);
    sendJson(ctx.res, 502, { error: "the forge refused the change" });
  }
}

async function apiTaskDiff(
  ctx: ConsoleContext,
  session: ConsoleSession,
): Promise<void> {
  if (!ctx.deps.taskDiff) {
    sendJson(ctx.res, 501, { error: "diffs are not available here" });
    return;
  }
  const projectId = positiveInt(ctx.url.searchParams.get("projectId"));
  const iid = positiveInt(ctx.url.searchParams.get("iid"));
  if (projectId === null || iid === null) {
    sendJson(ctx.res, 400, { error: "projectId and iid are required" });
    return;
  }
  try {
    const files = await ctx.deps.taskDiff({ projectId, iid, token: session.accessToken });
    sendJson(ctx.res, 200, { files });
  } catch (error) {
    console.error(`relay: console diff failed: ${errorMessage(error)}`);
    sendJson(ctx.res, 502, { error: "forge read failed" });
  }
}

/**
 * Read and parse a JSON body, bounded.
 *
 * The bytes are read by the relay's one body reader (`readBody`), so a route
 * that streams a body cannot invent its own cap; a body past the comment cap
 * or one that does not parse is `null`, and the caller answers 400.
 */
async function readJsonBody(
  req: IncomingMessage,
): Promise<Record<string, unknown> | null> {
  let raw: string;
  try {
    raw = await readBody(req, MAX_COMMENT_BYTES + 1024);
  } catch {
    return null;
  }
  try {
    const parsed = JSON.parse(raw);
    return parsed && typeof parsed === "object"
      ? parsed as Record<string, unknown>
      : null;
  } catch {
    return null;
  }
}

async function apiProjects(
  ctx: ConsoleContext,
  session: ConsoleSession,
): Promise<void> {
  try {
    const result = await ctx.deps.collect({
      token: session.accessToken,
      sessionId: session.id,
    });
    sendJson(ctx.res, 200, { projects: result.projects });
  } catch {
    sendJson(ctx.res, 502, { error: "forge read failed" });
  }
}

/* ── http helpers ──────────────────────────────────────────────────────── */

export function readCookie(
  req: IncomingMessage,
  name: string,
): string | null {
  const header = req.headers.cookie;
  if (!header) return null;
  for (const part of String(header).split(";")) {
    const index = part.indexOf("=");
    if (index === -1) continue;
    if (part.slice(0, index).trim() === name) {
      return decodeURIComponent(part.slice(index + 1).trim());
    }
  }
  return null;
}

export function cookie(
  name: string,
  value: string,
  options: { maxAge: number; secure?: boolean },
): string {
  const parts = [
    `${name}=${encodeURIComponent(value)}`,
    "Path=/",
    "HttpOnly",
    "SameSite=Lax",
    `Max-Age=${options.maxAge}`,
  ];
  if (options.secure) parts.push("Secure");
  return parts.join("; ");
}

const CONSOLE_REPLY_HEADERS = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
};

function sendJson(
  res: ServerResponse,
  status: number,
  body: unknown,
): void {
  replyJson(res, status, body, CONSOLE_REPLY_HEADERS);
}

function sendHtml(
  res: ServerResponse,
  statusOrBody: number | string,
  maybeBody?: string,
): void {
  const status = typeof statusOrBody === "number" ? statusOrBody : 200;
  const body = typeof statusOrBody === "number" ? maybeBody ?? "" : statusOrBody;
  replyHtml(res, status, body, CONSOLE_REPLY_HEADERS);
}

function escapeHtml(value: string): string {
  return value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(
    ">",
    "&gt;",
  );
}
