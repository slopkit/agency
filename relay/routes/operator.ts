import type { IncomingMessage } from "node:http";
import type { RuntimeApi } from "../dispatch.ts";
import { bodyOr413 } from "../http-body.ts";
import { handleOperatorStart, requireStartAuth } from "../operator-api.ts";
import type { OperatorApiResult } from "../operator-api.ts";
import { sendHtml, sendJson } from "../reply.ts";
import { renderStartResult } from "../web.ts";
import { operatorEnvAudit } from "../../src/runtime/operator-env.ts";
import type { RouteHandler } from "./types.ts";

const OPERATOR_PREFIX = "/api/operator/";

export type OperatorRouteDeps = {
  env: NodeJS.ProcessEnv;
  /** Console session lookup; called only when the bearer token does not match. */
  consoleSession: (req: IncomingMessage) => Promise<unknown>;
  lists: {
    projects: () => Promise<OperatorApiResult>;
    mrs: (
      projectId: string | null,
      knownIds?: readonly string[],
    ) => Promise<OperatorApiResult>;
  };
  resolveClient: () => RuntimeApi | null;
  gitlabRead?: (path: string) => Promise<unknown>;
  now?: () => number;
};

/**
 * The operator start panel's routes under `/api/operator/*`: readiness (`env`),
 * the project and MR pickers, `start` and its no-JS form reply, and the 404
 * JSON for an unknown path on the prefix. The relay bearer or a console session
 * gates the whole prefix before any path is matched, so an unauthenticated
 * request to an unknown operator path gets 401 rather than 404.
 */
export function createOperatorHandler(deps: OperatorRouteDeps): RouteHandler {
  const startDeps = () => ({
    ...(deps.gitlabRead
      ? { gitlab: (read: { path: string }) => deps.gitlabRead!(read.path) }
      : {}),
    ...(deps.now ? { now: deps.now } : {}),
  });

  return async (req, res, url) => {
    const path = url.pathname;
    if (!path.startsWith(OPERATOR_PREFIX)) return false;

    if (
      !requireStartAuth(req.headers, deps.env) &&
      !(await deps.consoleSession(req))
    ) {
      sendJson(res, 401, {
        error:
          "sign in to the relay console, or send the relay's runtime token as Authorization: Bearer",
      });
      return true;
    }

    if (req.method === "GET" && path === "/api/operator/env") {
      sendJson(res, 200, { names: operatorEnvAudit(deps.env) });
      return true;
    }

    if (req.method === "GET" && path === "/api/operator/projects") {
      const result = await deps.lists.projects();
      sendJson(res, result.status, result.json);
      return true;
    }

    if (req.method === "GET" && path === "/api/operator/mrs") {
      // Only ids the project list just served are offered to the picker, so an
      // unknown one is a 400 here rather than a GitLab read the picker never
      // asked for.
      const known = await deps.lists.projects();
      const knownIds = known.status === 200
        ? (known.json as { projects: Array<{ id: string }> }).projects.map(
          (x) => x.id,
        )
        : undefined;
      const result = await deps.lists.mrs(
        url.searchParams.get("projectId"),
        knownIds,
      );
      sendJson(res, result.status, result.json);
      return true;
    }

    if (req.method === "POST" && path === "/api/operator/start") {
      const raw = await bodyOr413(req, res, true);
      if (raw === null) return true;
      let body: unknown;
      try {
        body = JSON.parse(raw || "{}");
      } catch {
        sendJson(res, 400, { error: "body must be JSON" });
        return true;
      }
      // A form POST sends Accept: text/html (or nothing); fetch() sends
      // application/json. Anything that names text/html gets the page.
      const accept = String(req.headers.accept ?? "").toLowerCase();
      const acceptsJson = !accept.includes("text/html");
      const client = deps.resolveClient();
      const result = await handleOperatorStart(
        body,
        {
          ...(client ? { client } : {}),
          ...startDeps(),
        },
        { acceptsJson, env: deps.env },
      );
      if (acceptsJson || result.status !== 200) {
        sendJson(res, result.status, result.json);
        return true;
      }
      // No-JS fallback: the form POST lands here and gets a small page back
      // that links the session and returns to the dashboard.
      const data = result.json as {
        action: string;
        name: string;
        id: string;
        sessionUrl: string;
      };
      sendHtml(res, 200, renderStartResult(data));
      return true;
    }

    sendJson(res, 404, { error: "not found" });
    return true;
  };
}
