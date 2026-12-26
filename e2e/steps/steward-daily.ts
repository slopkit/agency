/**
 * Steps for the steward daily job's watch trace.
 *
 * The product is a CLI with no URL of its own: its external calls go to the Rig
 * runtime (sessions) and GitLab (the wiki page). The suite runs the real job
 * entry from this checkout (`src/cli/steward-daily.ts`) against two local HTTP
 * servers that speak those two contracts, so the trace a person reads in a
 * maintenance job is produced by the product, not by a copy of it.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";

type Session = { id: string; name: string; agent: string; status: string };

/** The runtime's answer when a recovery prompt is refused. */
type PromptRefusal = { status: number; body: unknown };

type WatchState = {
  servers: Array<{ close: () => Promise<void> }>;
  sessions: Map<string, Session>;
  nextId: number;
  creates: Array<Record<string, unknown>>;
  deletes: string[];
  prompts: string[];
  pageReads: string[];
  date: string;
  /** The status the created session is read back with. */
  createStatus: string;
  /** Refuses a prompt with this runtime answer instead of accepting it. */
  promptRefusal?: PromptRefusal;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

function state(ctx: Context): WatchState {
  return ctx.state as unknown as WatchState;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<any> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) : {};
}

async function listen(
  handler: (req: IncomingMessage, res: ServerResponse) => Promise<void> | void,
): Promise<{ url: string; close: () => Promise<void> }> {
  const server = createServer((req: IncomingMessage, res: ServerResponse) => {
    Promise.resolve(handler(req, res)).catch((error: unknown) => {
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
  };
}

/** The Rig runtime contract the job's client speaks, recording every call. */
async function runtimeServer(
  s: WatchState,
): Promise<{ url: string; close: () => Promise<void> }> {
  return await listen(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = req.method ?? "GET";
    const parts = url.pathname.split("/").filter(Boolean);

    if (method === "GET" && parts.length === 4 && parts[0] === "v1" &&
      parts[1] === "sessions" && parts[2] === "by-name") {
      const name = decodeURIComponent(parts[3]);
      const found = s.sessions.get(name);
      if (!found) return json(res, 404, { error: "not found" });
      return json(res, 200, found);
    }
    if (method === "GET" && parts.length === 2 && parts[0] === "v1" &&
      parts[1] === "sessions") {
      return json(res, 200, { sessions: [...s.sessions.values()] });
    }
    if (method === "POST" && parts.length === 2 && parts[0] === "v1" &&
      parts[1] === "sessions") {
      const body = await readBody(req);
      const id = `new-${s.nextId++}`;
      s.creates.push(body);
      const created: Session = {
        id,
        name: body.name,
        agent: body.agent,
        status: "creating",
      };
      // The session is accepted, then the job's next read sees its status:
      // `failed` (the 2026-12-19 shape) or `idle` so the watch prompts it.
      s.sessions.set(body.name, { ...created, status: s.createStatus });
      return json(res, 200, created);
    }
    if (method === "DELETE" && parts.length === 3 && parts[0] === "v1" &&
      parts[1] === "sessions") {
      const id = decodeURIComponent(parts[2]);
      s.deletes.push(id);
      for (const [name, session] of s.sessions) {
        if (session.id === id) s.sessions.delete(name);
      }
      res.writeHead(204);
      res.end();
      return;
    }
    if (method === "POST" && parts.length === 4 && parts[0] === "v1" &&
      parts[1] === "sessions" && parts[3] === "acp") {
      const id = decodeURIComponent(parts[2]);
      s.prompts.push(id);
      const session = [...s.sessions.values()].find((x) => x.id === id);
      if (!session || session.status === "failed") {
        return json(res, 409, {
          error: {
            code: -32000,
            message: `session/prompt failed: 409 session ${id} is failed`,
          },
        });
      }
      if (s.promptRefusal) {
        return json(res, s.promptRefusal.status, s.promptRefusal.body);
      }
      return json(res, 200, {
        result: { stopReason: "end_turn", updates: [] },
      });
    }
    json(res, 404, { error: `no fake runtime route for ${method} ${url.pathname}` });
  });
}

/** GitLab's raw-file endpoint: the wiki page is missing this night. */
async function gitlabServer(
  s: WatchState,
): Promise<{ url: string; close: () => Promise<void> }> {
  return await listen((req: IncomingMessage, res: ServerResponse) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    s.pageReads.push(url.pathname + url.search);
    if (req.method === "GET" && url.pathname.includes("/repository/files/")) {
      return json(res, 404, { message: "404 File Not Found" });
    }
    json(res, 404, { message: "not found" });
  });
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<WatchState>;
  for (const server of current.servers ?? []) await server.close();
});

async function startNight(
  ctx: Context,
  opts: { createStatus: string; promptRefusal?: PromptRefusal },
): Promise<void> {
  const date = new Date().toISOString().slice(0, 10);
  const s: WatchState = {
    servers: [],
    sessions: new Map(),
    nextId: 1,
    creates: [],
    deletes: [],
    prompts: [],
    pageReads: [],
    date,
    createStatus: opts.createStatus,
    ...(opts.promptRefusal ? { promptRefusal: opts.promptRefusal } : {}),
  };
  ctx.state = s as unknown as Record<string, unknown>;
  const runtime = await runtimeServer(s);
  const gitlab = await gitlabServer(s);
  s.servers = [runtime, gitlab];
  ctx.state.runtimeUrl = runtime.url;
  ctx.state.gitlabUrl = gitlab.url;
}

Given(
  "the steward's daily page is missing and its session fails before its first turn",
  async (ctx: Context) => {
    await startNight(ctx, { createStatus: "failed" });
  },
);

Given(
  "the steward's daily page is missing and the recovery prompt is refused for insufficient balance",
  async (ctx: Context) => {
    await startNight(ctx, {
      createStatus: "idle",
      promptRefusal: {
        status: 402,
        body: {
          error: {
            type: "insufficient_balance_error",
            message: "Insufficient Balance",
          },
        },
      },
    });
  },
);

async function followMissingPage(ctx: Context, watchS: number): Promise<void> {
  const s = state(ctx);
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    RIG_RUNTIME_URL: String(ctx.state.runtimeUrl),
    RIG_RUNTIME_TOKEN: "runtime-token",
    CI_API_V4_URL: `${String(ctx.state.gitlabUrl)}/api/v4`,
    GITLAB_TOKEN: "gitlab-token",
    KIT_TOKEN_STEWARD: "secret-steward-pat",
    BRAVE_API_KEY: "secret-brave-key",
    KIT_MEMORY_GROUP: "slopkit",
    CI_PROJECT_ID: "102",
    CI_PROJECT_PATH: "slopkit/agency",
    CI_DEFAULT_BRANCH: "main",
  };
  // A role child token or a memory-layer setting inherited from the shell
  // would change the client path or the create env; keep the scenario plain.
  delete env.RIG_TOKEN_STEWARD;
  delete env.KIT_MEMORY_BACKEND;
  delete env.KIT_MEMORY_LAYER_GROUPS;
  delete env.KIT_MEMORY_TIERED_PROJECTS;
  delete env.GITLAB_GROUP_ACCESS_TOKEN;
  delete env.CI_PIPELINE_ID;
  delete env.CI_PIPELINE_CREATED_AT;

  const result = await new Promise<{
    stdout: string;
    stderr: string;
    code: number | null;
  }>((resolve, reject) => {
    const child = spawn(
      process.execPath,
      [
        "--experimental-strip-types",
        path.join(REPO_ROOT, "src/cli/steward-daily.ts"),
        "--watch-s",
        String(watchS),
      ],
      { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
    );
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
    child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(new Error(`steward-daily did not exit in 15s: ${stderr}`));
    }, 15_000);
    child.on("error", (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code: number | null) => {
      clearTimeout(timer);
      resolve({ stdout, stderr, code });
    });
  });

  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
}

When("the steward daily job follows the missing page", async (ctx: Context) => {
  await followMissingPage(ctx, 1);
});

When(
  "the steward daily job follows the missing page across a longer watch",
  async (ctx: Context) => {
    // Two polls' worth of window: a refused provider answer must end the watch
    // on the first poll instead of sleeping toward the second.
    await followMissingPage(ctx, 31);
  },
);

Then(
  "the trace names one replacement with its new session id and no prompt",
  async (ctx: Context) => {
    const s = state(ctx);
    assert.equal(s.stderr, "", `stderr should be empty: ${s.stderr}`);
    const lines = (s.stdout ?? "")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => line.replaceAll(s.date, "<date>"));
    await ctx.expect(lines).toMatchSnapshot("watch trace");
    assert.equal(
      lines.filter((line) => line.startsWith("watch replace=")).length,
      1,
      "one replacement line",
    );
    assert.ok(
      lines.includes("watch replace=accepted id=new-2"),
      "the replacement names its outcome and new session id",
    );
    assert.ok(
      lines.includes(
        "watch page=missing session=failed prompted=0 replaced=1",
      ),
      "the closing line carries both counts",
    );
    assert.deepEqual(
      s.prompts,
      [],
      "no prompt is sent to a failed session",
    );
    assert.deepEqual(
      s.deletes,
      ["new-1"],
      "only the failed same-day session is deleted",
    );
    assert.equal(s.creates.length, 2, "the dispatch and one replacement create");
    assert.deepEqual(
      s.creates[1],
      s.creates[0],
      "the replacement sends the first dispatch's inputs unchanged",
    );
  },
);

Then(
  "no secret from the session's environment appears in the trace",
  (ctx: Context) => {
    const s = state(ctx);
    const trace = s.stdout ?? "";
    for (const secret of ["secret-steward-pat", "secret-brave-key", "runtime-token"]) {
      assert.ok(!trace.includes(secret), `trace must not contain ${secret}`);
    }
    const creates = s.creates as Array<{ env?: Record<string, string> }>;
    assert.equal(creates[0]?.env?.GITLAB_TOKEN, "secret-steward-pat");
    assert.equal(creates[1]?.env?.GITLAB_TOKEN, "secret-steward-pat");
  },
);

Then("the job exits with status 0 without failing the pipeline", (ctx: Context) => {
  const s = state(ctx);
  assert.equal(s.exitCode, 0, "the watch exits 0; the page guard owns the red");
});

Then(
  "the trace names the refused recovery prompt with the provider's answer",
  async (ctx: Context) => {
    const s = state(ctx);
    const lines = (s.stdout ?? "")
      .trim()
      .split("\n")
      .filter(Boolean)
      .map((line) => line.replaceAll(s.date, "<date>"));
    await ctx.expect(lines).toMatchSnapshot("refused prompt trace");
    assert.equal(s.prompts.length, 1, "the recovery prompt is sent once");
    assert.deepEqual(s.deletes, [], "a billing refusal deletes no session");
    assert.equal(s.creates.length, 1, "only the dispatch creates a session");
    assert.equal(s.pageReads.length, 1, "no further page poll after the refusal");
  },
);

Then(
  "the job exits with status 1 naming the provider's answer",
  (ctx: Context) => {
    const s = state(ctx);
    assert.equal(s.exitCode, 1, `steward-daily must exit 1: ${s.stderr}`);
    const lines = (s.stderr ?? "").trim().split("\n").filter(Boolean);
    assert.equal(lines.length, 1, `one failure line, no stack: ${s.stderr}`);
    assert.ok(
      lines[0].includes("watch prompt refused") &&
        lines[0].includes("insufficient_balance_error") &&
        lines[0].includes("Insufficient Balance"),
      `the failure line names the provider's answer: ${lines[0]}`,
    );
  },
);
