/**
 * Steps for the indexer daily job's session create.
 *
 * The product is a CLI with no URL of its own: its external call is the Rig
 * runtime (session create). The suite runs the real job entry from this
 * checkout (`src/cli/indexer-daily.ts`) against a local HTTP server that speaks
 * the runtime contract, so the create request a session is made from is
 * produced by the product, not by a copy of it.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";

type Session = { id: string; name: string; agent: string; status: string };

type IndexerState = {
  servers: Array<{ close: () => Promise<void> }>;
  sessions: Map<string, Session>;
  nextId: number;
  creates: Array<Record<string, unknown>>;
  deletes: string[];
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);

function run(ctx: Context): IndexerState {
  return ctx.state.indexer as IndexerState;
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
  s: IndexerState,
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
        status: "running",
      };
      s.sessions.set(body.name, created);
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
    json(res, 404, { error: `no fake runtime route for ${method} ${url.pathname}` });
  });
}

After(async (ctx: Context) => {
  const current = ctx.state.indexer as Partial<IndexerState> | undefined;
  for (const server of current?.servers ?? []) await server.close();
});

Given("the indexer's daily session does not exist yet", async (ctx: Context) => {
  const s: IndexerState = {
    servers: [],
    sessions: new Map(),
    nextId: 1,
    creates: [],
    deletes: [],
  };
  ctx.state.indexer = s;
  const runtime = await runtimeServer(s);
  s.servers = [runtime];
  ctx.state.runtimeUrl = runtime.url;
});

When(
  "the indexer daily job runs with the enforced projects list {string}",
  async (ctx: Context, enforcedProjects: string) => {
    const s = run(ctx);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      RIG_RUNTIME_URL: String(ctx.state.runtimeUrl),
      RIG_RUNTIME_TOKEN: "runtime-token",
      KIT_TOKEN_INDEXER: "secret-indexer-pat",
      KIT_MEMORY_GROUP: "slopkit",
      CI_PROJECT_ID: "102",
      CI_PROJECT_PATH: "slopkit/agency",
      CI_PROJECT_URL: "https://gitlab.techtailors.net/slopkit/agency",
      CI_DEFAULT_BRANCH: "main",
    };
    if (enforcedProjects === "none") {
      delete env.KIT_INDEXER_ENFORCED_PROJECTS;
    } else {
      env.KIT_INDEXER_ENFORCED_PROJECTS = enforcedProjects;
    }
    // A role child token or a memory-layer setting inherited from the shell
    // would change the client path or the create env; keep the scenario plain.
    delete env.RIG_TOKEN_INDEXER;
    delete env.KIT_MEMORY_BACKEND;
    delete env.KIT_MEMORY_LAYER_GROUPS;
    delete env.KIT_MEMORY_TIERED_PROJECTS;
    delete env.KIT_INDEXER_ENFORCED;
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
          path.join(REPO_ROOT, "src/cli/indexer-daily.ts"),
        ],
        { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`indexer-daily did not exit in 15s: ${stderr}`));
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
  },
);

Then(
  "the created indexer session carries the check state {string}",
  (ctx: Context, expected: string) => {
    const s = run(ctx);
    assert.equal(s.creates.length, 1, "one session create");
    const env = (s.creates[0]?.env ?? {}) as Record<string, string>;
    if (expected === "enforced") {
      assert.equal(env.KIT_INDEXER_ENFORCED, "1");
    } else {
      assert.equal(env.KIT_INDEXER_ENFORCED, undefined);
    }
    assert.equal(env.GITLAB_TOKEN, "secret-indexer-pat");
    assert.equal(env.KIT_MEMORY_GROUP, "slopkit");
  },
);

Then(
  "the session's brief points at the indexer skill's checks and the checked write tool",
  (ctx: Context) => {
    const s = run(ctx);
    const prompt = String(
      (s.creates[0]?.work as { prompt?: string } | undefined)?.prompt ?? "",
    );
    assert.ok(prompt.includes("`indexer` skill"), "the brief names the skill");
    assert.ok(
      prompt.includes("`memory_write`") && prompt.includes("`mcp__memory__write`"),
      "the brief names the checked write tool on both backends",
    );
    for (const op of ["path-exists", "path-gone", "pipeline-green"]) {
      assert.ok(!prompt.includes(op), `the brief must not restate ${op}`);
    }
  },
);

Then(
  "the job exits with status 0 and names the created session",
  (ctx: Context) => {
    const s = run(ctx);
    assert.equal(s.stderr, "", `stderr should be empty: ${s.stderr}`);
    assert.equal(s.exitCode, 0);
    assert.ok((s.stdout ?? "").includes("new-1"), "the trace names the session");
  },
);
