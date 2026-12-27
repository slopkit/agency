import { sendText } from "../reply.ts";
import type { RouteHandler } from "./types.ts";

export type HealthRouteDeps = {
  env: NodeJS.ProcessEnv;
};

/**
 * `GET /health` — the probe route, no auth. It answers before every other
 * route so a dead console or a bad webhook token never makes the pod look
 * down.
 */
export function createHealthHandler(deps: HealthRouteDeps): RouteHandler {
  return (req, res, url) => {
    if (req.method !== "GET" || url.pathname !== "/health") {
      return Promise.resolve(false);
    }
    const commit = (deps.env.RELAY_GIT_COMMIT || "").trim();
    const body = commit ? `ok ${commit}\n` : "ok\n";
    sendText(res, 200, body, { "Content-Type": "text/plain" });
    return Promise.resolve(true);
  };
}
