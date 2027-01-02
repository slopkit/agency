import type { RuntimeApi, DispatchDeps } from "../dispatch.ts";
import { serveRedriveRequest, type RedriveRequestDeps } from "../redrive.ts";
import { sendJson } from "../reply.ts";
import { REDRIVE_PATH } from "../../src/integration/stall-redrive.ts";
import { isDraining, trackInflight } from "../shutdown.ts";
import { webhookTokenRefusal } from "../webhook.ts";
import type { RouteHandler } from "./types.ts";

export type RedriveRouteDeps = {
  env: NodeJS.ProcessEnv;
  resolveClient: () => RuntimeApi | null;
  buildDispatchDeps: (client: RuntimeApi) => DispatchDeps;
  readMr: RedriveRequestDeps["readMr"];
  readMrLabelEvents: RedriveRequestDeps["readMrLabelEvents"];
  readMrPipelines: RedriveRequestDeps["readMrPipelines"];
  readProjectPath: RedriveRequestDeps["readProjectPath"];
  now?: () => number;
};

/**
 * `POST /api/redrive` — the nightly report's one wake request. Gated like
 * `/api/events`: the same webhook token, failing closed when it is unset,
 * because the token holder could already forge a webhook that dispatches a
 * role. Request handling stays in `relay/redrive.ts` (`serveRedriveRequest`).
 */
export function createRedriveHandler(deps: RedriveRouteDeps): RouteHandler {
  return async (req, res, url) => {
    if (req.method !== "POST" || url.pathname !== REDRIVE_PATH) return false;
    const refusal = webhookTokenRefusal(req, deps.env);
    if (refusal) {
      sendJson(res, 401, { outcome: "refused", reason: refusal });
      return true;
    }
    if (isDraining()) {
      // Refused, so the report counts no attempt and asks again tomorrow.
      sendJson(res, 503, { outcome: "refused", reason: "relay restarting" });
      return true;
    }
    const client = deps.resolveClient();
    await trackInflight(serveRedriveRequest(req, res, {
      env: deps.env,
      client,
      dispatchDeps: client ? deps.buildDispatchDeps(client) : null,
      readMr: deps.readMr,
      readMrLabelEvents: deps.readMrLabelEvents,
      readMrPipelines: deps.readMrPipelines,
      readProjectPath: deps.readProjectPath,
      ...(deps.now ? { now: deps.now } : {}),
    }));
    return true;
  };
}
