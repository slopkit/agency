import { REDRIVE_PATH } from "../../src/integration/stall-redrive.ts";
import { sendBody } from "../reply.ts";
import type { RouteHandler } from "./types.ts";

/**
 * Routes a hosted relay does not serve: the env tenant's hooks (it has none),
 * and the dashboard, event log, re-drive and operator routes, which read or
 * act across every tenant. The console's own pages stay: they act with the
 * signed-in person's forge token.
 */
function hostedClosedPath(path: string): boolean {
  const clean = path.replace(/\/+$/, "") || "/";
  return clean === "/hooks/gitlab" || clean === "/hooks/github" ||
    clean === "/debug" || clean === "/api/state" || clean === "/api/events" ||
    clean === REDRIVE_PATH || clean.startsWith("/api/operator");
}

/**
 * The hosted relay's closed paths: answered 404 before any registry lookup or
 * handler build. Registered only when hosted.
 */
export function createHostedClosedHandler(): RouteHandler {
  return (_req, res, url) => {
    if (!hostedClosedPath(url.pathname)) return Promise.resolve(false);
    sendBody(res, 404, "not found");
    return Promise.resolve(true);
  };
}
