/**
 * The operator start panel's HTTP surface: list projects, list a project's open
 * MRs, report which operator secrets are present, and start a conversation
 * session.
 *
 * The relay is a secret holder for the operator's model key now, so every route
 * here sits behind `requireStartAuth`: an `Authorization: Bearer` header (curl,
 * tests) or the `kit_relay_token` cookie the dashboard sets through
 * `POST /api/session`. Nothing in this module returns a secret value, only the
 * booleans `operatorEnvAudit` produces.
 */

import { createHash, timingSafeEqual } from "node:crypto";
import { assertConversationId } from "../src/agent-ci/conversation-id.ts";
import { errorMessage } from "../src/errors.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import { gitlabRequest } from "../src/gitlab/http.ts";
import {
  defaultConversationId,
  startOperatorSession,
  type OperatorStartResult,
  type RuntimeApi,
} from "./dispatch.ts";
import { getRelayObservability } from "./observability.ts";

export const START_COOKIE = "kit_relay_token";
/** Guard for the free-text opening message; the API takes no larger body. */
export const MAX_PROMPT_CHARS = 8000;
const PROJECTS_TTL_MS = 60_000;
const MRS_TTL_MS = 25_000;

export type OperatorProject = { id: string; path: string; name: string };
export type OperatorMr = {
  iid: number;
  title: string;
  url: string;
  author: string;
  branch: string;
  labels: string[];
};

/** Constant-time string compare that does not leak length through early exit. */
/**
 * Constant-time compare of two secrets.
 *
 * Both sides are hashed to a fixed width first, so the comparison reveals
 * nothing about where two values differ — and nothing about their lengths
 * either, because `timingSafeEqual` only ever sees two 32-byte digests. The
 * length is not a kept secret here (one side is a constant the relay owns), but
 * a digest compare costs nothing and removes the question.
 */
function safeEqual(got: string, expected: string): boolean {
  const a = createHash("sha256").update(got, "utf8").digest();
  const b = createHash("sha256").update(expected, "utf8").digest();
  return timingSafeEqual(a, b);
}

/** `name=value` from a Cookie header. */
export function cookieValue(
  header: string | string[] | undefined,
  name: string,
): string | undefined {
  const raw = Array.isArray(header) ? header.join("; ") : header;
  if (!raw) return undefined;
  for (const part of raw.split(";")) {
    const at = part.indexOf("=");
    if (at < 0) continue;
    if (part.slice(0, at).trim() !== name) continue;
    return decodeURIComponent(part.slice(at + 1).trim());
  }
  return undefined;
}

export function cookieHeader(token: string): string {
  return `${START_COOKIE}=${encodeURIComponent(token)}; Path=/; HttpOnly; ` +
    `SameSite=Strict; Secure; Max-Age=2592000`;
}

/**
 * True when the request carries the runtime token either as a bearer header or
 * as the dashboard cookie. A relay with no `RIG_RUNTIME_TOKEN` accepts nothing:
 * the same fail-closed rule the webhook token follows.
 */
export function requireStartAuth(
  headers: { authorization?: string; cookie?: string | string[] },
  env: NodeJS.ProcessEnv,
): boolean {
  const expected = (env.RIG_RUNTIME_TOKEN || "").trim();
  if (!expected) return false;
  const header = headers.authorization ?? "";
  const bearer = header.startsWith("Bearer ") ? header.slice(7).trim() : "";
  const got = bearer || cookieValue(headers.cookie, START_COOKIE) || "";
  return !!got && safeEqual(got, expected);
}

type GitLabRead = (opts: {
  path: string;
  error: string;
}) => Promise<unknown>;

/** One GitLab read with the relay's own token; `null` means "not configured". */
function gitlabReader(
  env: NodeJS.ProcessEnv,
  fetchFn?: typeof fetch,
): GitLabRead | null {
  const token = gitlabToken(env);
  if (!token) return null;
  return (opts) =>
    gitlabRequest<unknown>({
      apiUrl: gitlabApiUrl(env),
      token,
      path: opts.path,
      error: opts.error,
      ...(fetchFn ? { fetchFn } : {}),
    });
}

/** Trimmed project list; anything shaped wrong is dropped, not rendered. */
export function mapProjects(raw: unknown): OperatorProject[] {
  if (!Array.isArray(raw)) return [];
  const out: OperatorProject[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const id = String(row.id ?? "").trim();
    const path = String(row.path_with_namespace ?? "").trim();
    if (!id || !path) continue;
    out.push({ id, path, name: String(row.name ?? path).trim() || path });
  }
  return out;
}

/** Trimmed MR list for the panel's second picker. */
export function mapMrs(raw: unknown): OperatorMr[] {
  if (!Array.isArray(raw)) return [];
  const out: OperatorMr[] = [];
  for (const entry of raw) {
    if (!entry || typeof entry !== "object") continue;
    const row = entry as Record<string, unknown>;
    const iid = Number(row.iid);
    if (!Number.isFinite(iid) || iid <= 0) continue;
    const author = row.author && typeof row.author === "object"
      ? String((row.author as Record<string, unknown>).username ?? "")
      : "";
    out.push({
      iid,
      title: String(row.title ?? "").trim(),
      url: String(row.web_url ?? "").trim(),
      author: author.trim(),
      branch: String(row.source_branch ?? "").trim(),
      labels: Array.isArray(row.labels)
        ? row.labels.map((l) => String(l)).filter(Boolean)
        : [],
    });
  }
  return out;
}

/** TTL cache keyed by string, for the two GitLab reads the 4s poll hits. */
export function ttlCache<T>(
  ttlMs: number,
  now: () => number = Date.now,
): { get: (key: string) => T | undefined; set: (key: string, value: T) => void } {
  const rows = new Map<string, { at: number; value: T }>();
  return {
    get(key) {
      const hit = rows.get(key);
      if (!hit) return undefined;
      if (now() - hit.at > ttlMs) {
        rows.delete(key);
        return undefined;
      }
      return hit.value;
    },
    set(key, value) {
      rows.set(key, { at: now(), value });
    },
  };
}

export type OperatorApiDeps = {
  /** Runtime client; the start route creates or prompts through it. */
  client?: RuntimeApi;
  /** GitLab read (tests inject a fake). */
  gitlab?: GitLabRead;
  now?: () => number;
};

/**
 * Every route here answers JSON. The one HTML reply (`/api/operator/start` for a
 * form POST) is built in server.ts, because it is a rendering concern.
 */
export type OperatorApiResult = { status: number; json: unknown };

/** What a start route needs from the request beyond its body. */
export type StartRequest = {
  acceptsJson: boolean;
  env: NodeJS.ProcessEnv;
};

let warnedNoRuntime = false;

function badRequest(error: string): OperatorApiResult {
  return { status: 400, json: { error } };
}

/**
 * `POST /api/operator/start`.
 *
 * The MR-belongs-to-project check runs before anything touches the runtime, so a
 * mismatched pair never creates or deletes a session.
 */
export async function handleOperatorStart(
  body: unknown,
  deps: OperatorApiDeps,
  req: StartRequest,
): Promise<OperatorApiResult> {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return badRequest("body must be a JSON object");
  }
  const input = body as Record<string, unknown>;
  const projectId = String(input.projectId ?? "").trim();
  if (!/^\d+$/.test(projectId) || projectId === "0") {
    return badRequest("projectId must be a numeric GitLab project id");
  }
  let mrIid: number | undefined;
  if (input.mrIid !== undefined && input.mrIid !== null && input.mrIid !== "") {
    mrIid = Number(input.mrIid);
    if (!Number.isFinite(mrIid) || mrIid <= 0) {
      return badRequest("mrIid must be a positive number");
    }
  }
  const rawPrompt = input.prompt === undefined || input.prompt === null
    ? ""
    : String(input.prompt);
  if (rawPrompt.length > MAX_PROMPT_CHARS) {
    return badRequest(`prompt is longer than ${MAX_PROMPT_CHARS} characters`);
  }
  const requestedId = String(input.conversationId ?? "").trim();
  let conversationId: string;
  try {
    // Validated here, not only in `startOperatorSession`: a bad id must be a
    // 400 before the GitLab reads and long before anything touches the runtime.
    conversationId = assertConversationId(
      requestedId || defaultConversationId({ projectId, mrIid }),
    );
  } catch (error) {
    return badRequest(errorMessage(error));
  }

  const gitlab = deps.gitlab ?? gitlabReader(req.env);
  let mr: OperatorMr | undefined;
  let projectPath = projectId;
  if (mrIid) {
    if (!gitlab) {
      return { status: 502, json: { error: "GitLab is not configured" } };
    }
    try {
      const project = await gitlab({
        path: `/projects/${encodeURIComponent(projectId)}`,
        error: `read project ${projectId}`,
      }) as Record<string, unknown> | null;
      projectPath = String(project?.path_with_namespace ?? "").trim() ||
        projectId;
      // The MR read is scoped to the project, so an iid that belongs to another
      // project answers 404 and lands in the catch below as a 400.
      const read = await gitlab({
        path: `/projects/${encodeURIComponent(projectId)}/merge_requests/${
          encodeURIComponent(String(mrIid))
        }`,
        error: `read MR !${mrIid} of project ${projectId}`,
      });
      mr = mapMrs([read])[0];
    } catch (error) {
      return badRequest(
        `MR !${mrIid} does not belong to project ${projectId}: ${
          errorMessage(error)
        }`,
      );
    }
    if (!mr) {
      return badRequest(
        `MR !${mrIid} does not belong to project ${projectId}`,
      );
    }
  }

  if (!deps.client) {
    if (!warnedNoRuntime) {
      warnedNoRuntime = true;
      console.error(
        "relay: operator start disabled (RIG_RUNTIME_URL/RIG_RUNTIME_TOKEN unset)",
      );
    }
    return {
      status: 502,
      json: { error: "Rig runtime is not configured; the relay cannot start sessions" },
    };
  }

  let result: OperatorStartResult;
  try {
    result = await startOperatorSession(
      {
        projectId,
        mrProjectPath: projectPath,
        ...(mrIid ? { mrIid } : {}),
        ...(mr ? { mr } : {}),
        conversationId,
        ...(rawPrompt ? { prompt: rawPrompt } : {}),
      },
      { client: deps.client },
    );
  } catch (error) {
    const message = errorMessage(error);
    console.error(`relay: operator start failed project=${projectId}: ${message}`);
    return { status: 502, json: { error: `session start failed: ${message}` } };
  }

  const runtimeUrl = (req.env.RIG_RUNTIME_URL || "").replace(/\/$/, "");
  const sessionUrl = runtimeUrl
    ? `${runtimeUrl}/sessions/${encodeURIComponent(result.name)}`
    : "";
  getRelayObservability().recordEvent({
    kind: "operator-start",
    projectId,
    ...(mrIid ? { mrIid } : {}),
    action: result.action,
    sessionName: result.name,
    sessionId: result.id,
    detail: `start from the dashboard (project ${projectPath})`,
    ok: true,
  });
  return {
    status: 200,
    json: {
      action: result.action,
      name: result.name,
      id: result.id,
      sessionUrl,
    },
  };
}

/**
 * `GET /api/operator/projects` and `GET /api/operator/mrs?projectId=`.
 *
 * Cached for the dashboard's 4s poll: an upstream failure is a 502 with an
 * `error` string so the panel can say "list unavailable" instead of drawing an
 * empty picker that looks like a project with no MRs.
 */
export function createOperatorListRoutes(
  deps: OperatorApiDeps,
  env: NodeJS.ProcessEnv,
): {
  projects: () => Promise<OperatorApiResult>;
  mrs: (
    projectId: string | null,
    /** Ids the project list just returned; a stray id is a 400, not a read. */
    knownIds?: readonly string[],
  ) => Promise<OperatorApiResult>;
} {
  const projectCache = ttlCache<OperatorProject[]>(PROJECTS_TTL_MS, deps.now);
  const mrCache = ttlCache<OperatorMr[]>(MRS_TTL_MS, deps.now);
  const gitlab = () => deps.gitlab ?? gitlabReader(env);

  return {
    async projects() {
      const cached = projectCache.get("all");
      if (cached) return { status: 200, json: { projects: cached } };
      const read = gitlab();
      if (!read) {
        return { status: 502, json: { error: "GitLab is not configured" } };
      }
      try {
        const raw = await read({
          path: "/projects?membership=true&per_page=100&simple=true",
          error: "list projects",
        });
        const projects = mapProjects(raw);
        projectCache.set("all", projects);
        return { status: 200, json: { projects } };
      } catch (error) {
        return { status: 502, json: { error: errorMessage(error) } };
      }
    },

    async mrs(projectId, knownIds) {
      const id = (projectId ?? "").trim();
      if (!/^\d+$/.test(id) || id === "0") {
        return badRequest("projectId must be a numeric GitLab project id");
      }
      // The picker only offers projects from the projects route, so an id
      // outside that list is a hand-crafted request, not a human choice.
      if (knownIds && !knownIds.includes(id)) {
        return badRequest("projectId is not one of the projects you can see");
      }
      const cached = mrCache.get(id);
      if (cached) return { status: 200, json: { mrs: cached } };
      const read = gitlab();
      if (!read) {
        return { status: 502, json: { error: "GitLab is not configured" } };
      }
      try {
        const raw = await read({
          path:
            `/projects/${encodeURIComponent(id)}/merge_requests?state=opened&per_page=20`,
          error: `list MRs of project ${id}`,
        });
        const mrs = mapMrs(raw);
        mrCache.set(id, mrs);
        return { status: 200, json: { mrs } };
      } catch (error) {
        return { status: 502, json: { error: errorMessage(error) } };
      }
    },
  };
}
