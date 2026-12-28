/**
 * Shared harness for the Step definitions.
 *
 * Every Step file that runs a checkout CLI or stands up a fake forge needs the
 * same support: the checkout root, a loopback HTTP server that records every
 * request, JSON, raw and 204 replies, a request body reader, a process runner
 * for jobs and long-running servers, fake Rig and forge servers, and the
 * inherited-environment scrub. This module sits outside `steps/**`, so Hunt
 * does not load it as step definitions.
 */
import { spawn, type ChildProcess } from "node:child_process";
import { createServer, type IncomingHttpHeaders, type IncomingMessage, type ServerResponse } from "node:http";
import net from "node:net";
import path from "node:path";
import { fileURLToPath } from "node:url";

export const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "..",
);

export type RecordedRequest = {
  method: string;
  path: string;
  query: string;
  headers: IncomingHttpHeaders;
};

export type LocalServer = {
  url: string;
  close: () => Promise<void>;
  requests: RecordedRequest[];
};

export type ServerHandler = (
  req: IncomingMessage,
  res: ServerResponse,
  request: RecordedRequest,
) => void | Promise<void>;

function decodePath(pathname: string): string {
  try {
    return decodeURIComponent(pathname);
  } catch {
    return pathname;
  }
}

/** Reserve a free loopback port for a server started as a child process. */
export async function freeLoopbackPort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("could not reserve a local port");
  }
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

/** Start a loopback server on an ephemeral port, recording every request. */
export async function listen(handler: ServerHandler): Promise<LocalServer> {
  const requests: RecordedRequest[] = [];
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const request: RecordedRequest = {
      method: req.method ?? "GET",
      path: decodePath(url.pathname),
      query: url.search,
      headers: req.headers,
    };
    requests.push(request);
    Promise.resolve()
      .then(() => handler(req, res, request))
      .catch((error: unknown) => {
        if (res.headersSent) {
          res.end();
          return;
        }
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
    requests,
  };
}

/** Answer JSON with its content type and byte length. */
export function json(
  res: ServerResponse,
  status: number,
  body: unknown,
  headers: Record<string, string> = {},
): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
    ...headers,
  });
  res.end(text);
}

/** Answer with an exact raw body and the caller's headers. */
export function raw(
  res: ServerResponse,
  status: number,
  body: string,
  headers: Record<string, string> = {},
): void {
  res.writeHead(status, headers);
  res.end(body);
}

/** Answer an empty 204. */
export function noContent(res: ServerResponse): void {
  res.writeHead(204);
  res.end();
}

/** Read a request body as JSON, or an empty object when it is empty. */
export async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  const text = Buffer.concat(chunks).toString("utf8");
  return text ? JSON.parse(text) : {};
}

export type RouteAnswer =
  | { status?: number; headers?: Record<string, string>; json: unknown }
  | { status?: number; headers?: Record<string, string>; body: string };

export type RouteHandler = (
  request: RecordedRequest,
  match: RegExpMatchArray | null,
) => RouteAnswer | Promise<RouteAnswer>;

export type Route = {
  method: string;
  path: string | RegExp;
  answer: RouteAnswer | RouteHandler;
};

export type RouteServer = LocalServer;

function sendAnswer(res: ServerResponse, answer: RouteAnswer): void {
  if ("json" in answer) {
    json(res, answer.status ?? 200, answer.json, answer.headers);
    return;
  }
  raw(res, answer.status ?? 200, answer.body, answer.headers);
}

/**
 * A local fake forge backed by a route table: a matching method and path
 * pattern answers its status, headers and JSON or raw body; a miss answers
 * 404 and a throwing handler answers 500.
 */
export async function startRouteServer(routes: Route[]): Promise<RouteServer> {
  return await listen(async (_req: IncomingMessage, res: ServerResponse, request: RecordedRequest) => {
    for (const route of routes) {
      if (route.method !== request.method) continue;
      let match: RegExpMatchArray | null = null;
      if (typeof route.path === "string") {
        if (route.path !== request.path) continue;
      } else {
        match = request.path.match(route.path);
        if (!match) continue;
      }
      const answer =
        typeof route.answer === "function"
          ? await route.answer(request, match)
          : route.answer;
      sendAnswer(res, answer);
      return;
    }
    json(res, 404, { message: "not found" });
  });
}

/** GitLab's repository compare endpoint, answering the Scenario's diff. */
export function compareRoute(changedPaths: () => string[]): Route {
  return {
    method: "GET",
    path: /\/repository\/compare$/,
    answer: () => ({
      json: {
        diffs: changedPaths().map((changed) => ({
          old_path: changed,
          new_path: changed,
        })),
      },
    }),
  };
}

/** GitLab's raw-file endpoint, missing by default. */
export function rawFileRoute(
  answer: RouteAnswer | RouteHandler = {
    status: 404,
    json: { message: "404 File Not Found" },
  },
): Route {
  return { method: "GET", path: /\/repository\/files\//, answer };
}

/** GitLab's group lookup. */
export function groupRoute(path: string | RegExp, id = 42): Route {
  return { method: "GET", path, answer: { json: { id } } };
}

/** GitLab's group project listing. */
export function projectListingRoute(
  path: string | RegExp,
  answer: RouteAnswer | RouteHandler,
): Route {
  return { method: "GET", path, answer };
}

export type MembershipPage = {
  status: number;
  body: string;
  headers?: Record<string, string>;
};

/** One page of an org membership listing, its body already serialized. */
export function membershipPage(
  status: number,
  body: string,
  headers: Record<string, string> = {},
): MembershipPage {
  return { status, body, headers };
}

/** GitHub's org membership listing, paged by `?page=`. */
export function accountMembershipRoute(
  pages: () => MembershipPage[],
): Route {
  return {
    method: "GET",
    path: "/user/memberships/orgs",
    answer: (request) => {
      const page = Number(new URLSearchParams(request.query).get("page") ?? "1");
      const list = pages();
      const reply =
        list[Math.min(page, list.length) - 1] ?? membershipPage(200, "[]");
      return {
        status: reply.status,
        headers: { "content-type": "application/json", ...(reply.headers ?? {}) },
        body: reply.body,
      };
    },
  };
}

/** The inherited variables a Scenario must never carry into a job entry. */
const SCRUBBED_ENV = [
  "GITLAB_HOST",
  "GITLAB_GROUP_ACCESS_TOKEN",
  "GITLAB_WEBHOOK_TOKEN",
  "KIT_MEMORY_BACKEND",
  "KIT_MEMORY_LAYER_GROUPS",
  "KIT_MEMORY_TIERED_PROJECTS",
  "CI_PIPELINE_ID",
  "CI_PIPELINE_CREATED_AT",
];

/** Role child tokens (`RIG_TOKEN_<ROLE>`) inherited from the shell. */
const SCRUBBED_ENV_PREFIXES = ["RIG_TOKEN_"];

/**
 * Build a job environment: drop the shared inherited variables, then any
 * Scenario-only drops, then apply the Scenario's own values so they win.
 */
export function jobEnv(
  values: Record<string, string | undefined> = {},
  options: { drop?: string[] } = {},
): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = { ...process.env };
  for (const key of SCRUBBED_ENV) delete env[key];
  for (const key of Object.keys(env)) {
    if (SCRUBBED_ENV_PREFIXES.some((prefix) => key.startsWith(prefix))) {
      delete env[key];
    }
  }
  for (const key of options.drop ?? []) delete env[key];
  for (const [key, value] of Object.entries(values)) {
    if (value !== undefined) env[key] = value;
  }
  return env;
}

function spawnNode(
  script: string,
  options: { args?: string[]; env?: NodeJS.ProcessEnv },
): {
  child: ChildProcess;
  output: () => { stdout: string; stderr: string };
} {
  const child = spawn(
    process.execPath,
    [
      "--experimental-strip-types",
      path.resolve(REPO_ROOT, script),
      ...(options.args ?? []),
    ],
    {
      cwd: REPO_ROOT,
      env: options.env ?? { ...process.env },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  return { child, output: () => ({ stdout, stderr }) };
}

export type ScriptResult = {
  stdout: string;
  stderr: string;
  code: number | null;
};

/**
 * Run a checkout entry point (`script` is repo-relative) under Node's
 * strip-types mode to completion, capturing stdout, stderr and exit code;
 * the child is killed on timeout. `label` names the run in a timeout line and
 * defaults to the script path.
 */
export async function runScript(opts: {
  script: string;
  args?: string[];
  env: NodeJS.ProcessEnv;
  label?: string;
  timeoutMs?: number;
}): Promise<ScriptResult> {
  const label = opts.label ?? opts.script;
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const { child, output } = spawnNode(opts.script, opts);
  return await new Promise<ScriptResult>((resolve, reject) => {
    let settled = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (done: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      done();
    };
    timer = setTimeout(() => {
      child.kill("SIGKILL");
      finish(() =>
        reject(
          new Error(
            `${label} did not exit in ${timeoutMs / 1000}s: ${output().stderr}`,
          ),
        ),
      );
    }, timeoutMs);
    child.on("error", (error: Error) => finish(() => reject(error)));
    child.on("close", (code: number | null) => {
      finish(() => resolve({ ...output(), code }));
    });
  });
}

export type RunningProcess = {
  child: ChildProcess;
  stop: () => void;
};

/**
 * Start a long-running checkout script, wait for its readiness line within
 * the caller's timeout, and return a stop handle for `After`.
 */
export async function startNode(
  script: string,
  options: {
    args?: string[];
    env?: NodeJS.ProcessEnv;
    readyLine: string;
    timeoutMs: number;
    label: string;
  },
): Promise<RunningProcess> {
  const { child, output } = spawnNode(script, options);
  const stop = (): void => {
    if (!child.killed) child.kill("SIGKILL");
  };
  await new Promise<void>((resolve, reject) => {
    let settled = false;
    let ready = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const finish = (done: () => void): void => {
      if (settled) return;
      settled = true;
      if (timer) clearTimeout(timer);
      done();
    };
    const markReady = (): void => {
      if (ready || !output().stdout.includes(options.readyLine)) return;
      ready = true;
      finish(resolve);
    };
    timer = setTimeout(() => {
      stop();
      finish(() =>
        reject(
          new Error(
            `${options.label} did not start in ${options.timeoutMs / 1000}s: ${output().stdout}\n${output().stderr}`,
          ),
        ),
      );
    }, options.timeoutMs);
    child.stdout.on("data", markReady);
    child.on("error", (error: Error) => finish(() => reject(error)));
    child.on("close", (code: number | null) => {
      if (!ready) finish(() => reject(new Error(`${options.label} exited with ${code}: ${output().stderr}`)));
    });
    markReady();
  });
  return { child, stop };
}

export type RigSession = {
  id: string;
  name: string;
  agent: string;
  status: string;
};

export type PromptRefusal = { status: number; body: unknown };

export type RigServerState = {
  sessions: Map<string, RigSession>;
  nextId: number;
  creates: Array<Record<string, unknown>>;
  deletes: string[];
  prompts: string[];
};

export type RigServerOptions = {
  /** Status in the create reply; defaults to `running`. */
  createReplyStatus?: string;
  /** Status read back later; defaults to the create reply status. */
  storedStatus?: string;
  /** Refuse a prompt with this answer instead of accepting it. */
  promptRefusal?: PromptRefusal;
};

/** The Rig runtime session contract the job clients speak, recording calls. */
export async function startRigServer(
  state: RigServerState,
  options: RigServerOptions = {},
): Promise<LocalServer> {
  const createReplyStatus = options.createReplyStatus ?? "running";
  const storedStatus = options.storedStatus ?? createReplyStatus;
  return await listen(async (req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = req.method ?? "GET";
    const parts = url.pathname.split("/").filter(Boolean);

    if (
      method === "GET" &&
      parts.length === 4 &&
      parts[0] === "v1" &&
      parts[1] === "sessions" &&
      parts[2] === "by-name"
    ) {
      const name = decodeURIComponent(parts[3]);
      const found = state.sessions.get(name);
      if (!found) return json(res, 404, { error: "not found" });
      return json(res, 200, found);
    }
    if (
      method === "GET" &&
      parts.length === 2 &&
      parts[0] === "v1" &&
      parts[1] === "sessions"
    ) {
      return json(res, 200, { sessions: [...state.sessions.values()] });
    }
    if (
      method === "POST" &&
      parts.length === 2 &&
      parts[0] === "v1" &&
      parts[1] === "sessions"
    ) {
      const body = await readBody(req);
      const id = `new-${state.nextId++}`;
      state.creates.push(body);
      const created: RigSession = {
        id,
        name: body.name,
        agent: body.agent,
        status: createReplyStatus,
      };
      state.sessions.set(body.name, { ...created, status: storedStatus });
      return json(res, 200, created);
    }
    if (
      method === "DELETE" &&
      parts.length === 3 &&
      parts[0] === "v1" &&
      parts[1] === "sessions"
    ) {
      const id = decodeURIComponent(parts[2]);
      state.deletes.push(id);
      for (const [name, session] of state.sessions) {
        if (session.id === id) state.sessions.delete(name);
      }
      noContent(res);
      return;
    }
    if (
      method === "POST" &&
      parts.length === 4 &&
      parts[0] === "v1" &&
      parts[1] === "sessions" &&
      parts[3] === "acp"
    ) {
      const id = decodeURIComponent(parts[2]);
      state.prompts.push(id);
      const session = [...state.sessions.values()].find((x) => x.id === id);
      if (!session || session.status === "failed") {
        return json(res, 409, {
          error: {
            code: -32000,
            message: `session/prompt failed: 409 session ${id} is failed`,
          },
        });
      }
      if (options.promptRefusal) {
        return json(res, options.promptRefusal.status, options.promptRefusal.body);
      }
      return json(res, 200, {
        result: { stopReason: "end_turn", updates: [] },
      });
    }
    json(res, 404, {
      error: `no fake runtime route for ${method} ${url.pathname}`,
    });
  });
}
