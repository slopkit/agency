import type { IncomingMessage, ServerResponse } from "node:http";
import type { RouteHandler } from "./types.ts";

/** The hosted console's account routes (`createHostedAdmin`). */
export type HostedAdminHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  url: URL,
) => Promise<boolean>;

/**
 * `/api/hosted/*` — the hosted account routes. Built only when the relay is
 * hosted with a store, and claims only the `/api/hosted/` prefix; a request
 * the account routes do not claim falls through to the next group.
 */
export function createHostedAccountHandler(admin: HostedAdminHandler): RouteHandler {
  return async (req, res, url) => {
    if (!url.pathname.startsWith("/api/hosted/")) return false;
    return admin(req, res, url);
  };
}
