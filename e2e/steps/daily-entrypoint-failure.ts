/**
 * Steps for the daily job entry point's failure path.
 *
 * The product is a CLI with no URL of its own: the suite runs the real job
 * entry from this checkout (`src/cli/indexer-daily.ts`) against a local HTTP
 * server that speaks the runtime contract and answers badly, so the exit code
 * and the failure line a pipeline reads come from the product, not a copy.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { json, listen, readBody, runScript } from "../support.ts";

type DailyState = {
  servers: Array<{ close: () => Promise<void> }>;
  mode: "refuse" | "unconfirmed";
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

function run(ctx: Context): DailyState {
  return ctx.state.daily as DailyState;
}

/** The Rig runtime contract, answering each session request as the scenario says. */
async function runtimeServer(
  mode: DailyState["mode"],
): Promise<{ url: string; close: () => Promise<void> }> {
  return await listen(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const method = req.method ?? "GET";
    const parts = url.pathname.split("/").filter(Boolean);

    if (mode === "refuse") {
      json(res, 403, { error: "forbidden" });
      return;
    }
    if (
      method === "GET" && parts[0] === "v1" && parts[1] === "sessions" &&
      parts[2] === "by-name"
    ) {
      json(res, 404, { error: "not found" });
      return;
    }
    if (method === "GET" && parts[0] === "v1" && parts[1] === "sessions") {
      json(res, 200, { sessions: [] });
      return;
    }
    if (method === "POST" && parts[0] === "v1" && parts[1] === "sessions") {
      await readBody(req);
      json(res, 503, { error: "draining" });
      return;
    }
    json(res, 404, { error: `no fake runtime route for ${method} ${url.pathname}` });
  });
}

After(async (ctx: Context) => {
  const current = ctx.state.daily as Partial<DailyState> | undefined;
  for (const server of current?.servers ?? []) await server.close();
});

Given(
  "the indexer's runtime refuses every session request with status 403",
  async (ctx: Context) => {
    const s: DailyState = { servers: [], mode: "refuse" };
    ctx.state.daily = s;
    const runtime = await runtimeServer(s.mode);
    s.servers = [runtime];
    ctx.state.runtimeUrl = runtime.url;
  },
);

Given(
  "the indexer's runtime answers session creation with status 503 and reads back no session",
  async (ctx: Context) => {
    const s: DailyState = { servers: [], mode: "unconfirmed" };
    ctx.state.daily = s;
    const runtime = await runtimeServer(s.mode);
    s.servers = [runtime];
    ctx.state.runtimeUrl = runtime.url;
  },
);

When("the indexer daily job runs", async (ctx: Context) => {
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
  // A role child token or a memory-layer setting inherited from the shell
  // would change the client path or the create env; keep the scenario plain.
  delete env.RIG_TOKEN_INDEXER;
  delete env.KIT_MEMORY_BACKEND;
  delete env.KIT_MEMORY_LAYER_GROUPS;
  delete env.KIT_MEMORY_TIERED_PROJECTS;
  delete env.KIT_INDEXER_ENFORCED;
  delete env.KIT_INDEXER_ENFORCED_PROJECTS;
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
});

Then(
  "the job exits with status {int} naming the refused dispatch in its error output",
  (ctx: Context, status: number) => {
    const s = run(ctx);
    assert.equal(s.exitCode, status, `job exit code (stderr: ${s.stderr})`);
    const err = s.stderr ?? "";
    assert.match(err, /indexer-review dispatch rejected/);
    assert.match(err, /status=403/);
  },
);

Then(
  "the job exits with status {int} naming the unconfirmed dispatch in its error output",
  (ctx: Context, status: number) => {
    const s = run(ctx);
    assert.equal(s.exitCode, status, `job exit code (stderr: ${s.stderr})`);
    const err = s.stderr ?? "";
    assert.match(err, /indexer-review create unconfirmed/);
    assert.match(err, /the call answered 503/);
    assert.match(err, /no session exists under that name/);
  },
);

Then(
  "the job's error output carries no stack trace and no summary line",
  (ctx: Context) => {
    const s = run(ctx);
    const err = s.stderr ?? "";
    assert.equal(
      /\n\s+at /.test(err),
      false,
      `error output is the dispatch line alone: ${err}`,
    );
    assert.equal(
      (s.stdout ?? "").trim(),
      "",
      `no summary line on stdout: ${s.stdout}`,
    );
  },
);
