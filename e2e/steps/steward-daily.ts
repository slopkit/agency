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
import {
  jobEnv,
  rawFileRoute,
  runScript,
  startRigServer,
  startRouteServer,
  type LocalServer,
  type RigSession,
} from "../support.ts";

/** The runtime's answer when a recovery prompt is refused. */
type PromptRefusal = { status: number; body: unknown };

type WatchState = {
  servers: LocalServer[];
  gitlab?: LocalServer;
  sessions: Map<string, RigSession>;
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

function state(ctx: Context): WatchState {
  return ctx.state as unknown as WatchState;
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
  const runtime = await startRigServer(s, {
    createReplyStatus: "creating",
    // The session is accepted, then the job's next read sees its status:
    // `failed` (the 2026-12-19 shape) or `idle` so the watch prompts it.
    storedStatus: opts.createStatus,
    ...(opts.promptRefusal ? { promptRefusal: opts.promptRefusal } : {}),
  });
  const gitlab = await startRouteServer([rawFileRoute()]);
  s.servers = [runtime, gitlab];
  s.gitlab = gitlab;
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
  const env = jobEnv({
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
  });

  const result = await runScript({
    script: "src/cli/steward-daily.ts",
    args: ["--watch-s", String(watchS)],
    env,
    timeoutMs: 15_000,
    label: "steward-daily",
  });

  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
  s.pageReads = (s.gitlab?.requests ?? []).map((r) => r.path + r.query);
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
