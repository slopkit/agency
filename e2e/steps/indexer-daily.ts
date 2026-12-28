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
import { json, listen, readBody, runScript } from "../support.ts";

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

function run(ctx: Context): IndexerState {
  return ctx.state.indexer as IndexerState;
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

    const result = await runScript({
      script: "src/cli/indexer-daily.ts",
      env,
      label: "indexer-daily",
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
