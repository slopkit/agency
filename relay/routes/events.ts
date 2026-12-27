import type { EventRead } from "../observability.ts";
import { sendJson } from "../reply.ts";
import { webhookTokenRefusal } from "../webhook-token.ts";
import type { RouteHandler } from "./types.ts";

export type EventsRouteDeps = {
  env: NodeJS.ProcessEnv;
  readEvents: (limit: number) => Promise<EventRead>;
};

/**
 * `GET /api/events` — the one `/api/*` route CI can read. The console's routes
 * need a signed-in browser; the integration job has no cookie but does hold the
 * webhook token, so the read is gated exactly like the write it reports on. An
 * unset token accepts nothing.
 */
export function createEventsHandler(deps: EventsRouteDeps): RouteHandler {
  return async (req, res, url) => {
    if (req.method !== "GET" || url.pathname !== "/api/events") return false;
    const refusal = webhookTokenRefusal(req, deps.env);
    if (refusal) {
      sendJson(res, 401, { error: refusal });
      return true;
    }
    const rawLimit = Number(url.searchParams.get("limit"));
    const limit = Number.isFinite(rawLimit) && rawLimit > 0
      ? Math.min(Math.trunc(rawLimit), 200)
      : 100;
    const { eventSource, caughtUp, events } = await deps.readEvents(limit);
    sendJson(res, 200, { eventSource, eventsCaughtUp: caughtUp, events });
    return true;
  };
}
