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
import {
  jobEnv,
  runScript,
  startRigServer,
  type LocalServer,
  type RigSession,
} from "../support.ts";

type IndexerState = {
  servers: LocalServer[];
  sessions: Map<string, RigSession>;
  nextId: number;
  creates: Array<Record<string, unknown>>;
  deletes: string[];
  prompts: string[];
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

function run(ctx: Context): IndexerState {
  return ctx.state.indexer as IndexerState;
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
    prompts: [],
  };
  ctx.state.indexer = s;
  const runtime = await startRigServer(s);
  s.servers = [runtime];
  ctx.state.runtimeUrl = runtime.url;
});

When(
  "the indexer daily job runs with the enforced projects list {string}",
  async (ctx: Context, enforcedProjects: string) => {
    const s = run(ctx);
    const env = jobEnv(
      {
        RIG_RUNTIME_URL: String(ctx.state.runtimeUrl),
        RIG_RUNTIME_TOKEN: "runtime-token",
        KIT_TOKEN_INDEXER: "secret-indexer-pat",
        KIT_MEMORY_GROUP: "slopkit",
        CI_PROJECT_ID: "102",
        CI_PROJECT_PATH: "slopkit/agency",
        CI_PROJECT_URL: "https://gitlab.techtailors.net/slopkit/agency",
        CI_DEFAULT_BRANCH: "main",
        KIT_INDEXER_ENFORCED_PROJECTS:
          enforcedProjects === "none" ? undefined : enforcedProjects,
      },
      {
        // Scenario-only drop: the shared scrub owns role tokens, memory-layer
        // settings and pipeline variables, but not the indexer check flag.
        drop: [
          "KIT_INDEXER_ENFORCED",
          ...(enforcedProjects === "none"
            ? ["KIT_INDEXER_ENFORCED_PROJECTS"]
            : []),
        ],
      },
    );

    const result = await runScript({
      script: "src/cli/indexer-daily.ts",
      env,
      timeoutMs: 15_000,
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
