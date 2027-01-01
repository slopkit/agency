/**
 * Steps for the nightly report's retried GitLab reads.
 *
 * The product is a CLI with no URL of its own: `scripts/report-webhook-deliveries.ts`
 * reads GitLab's REST API. The suite runs the real job entry from this
 * checkout against a local GitLab API server that answers the group listing
 * and a project's hook read with the Scenario's transient or permanent status,
 * so the retry trace lines, the unread line and the failure message a person
 * reads in the nightly job are produced by the product.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import {
  groupRoute,
  jobEnv,
  projectListingRoute,
  runScript,
  startRouteServer,
  type LocalServer,
  type Route,
} from "../support.ts";

const RELAY_HOOK_URL = "https://relay.example/hooks/gitlab";
const TOKEN = "gitlab-token";

type FailureMode = {
  status: number;
  /** Attempts still to fail; `Infinity` fails every attempt. */
  remaining: number;
};

type RetryState = {
  servers: LocalServer[];
  group: string;
  projectId: number;
  project: string;
  listingFailure: FailureMode | null;
  hookFailure: FailureMode | null;
  baseUrl: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

function state(ctx: Context): RetryState {
  return ctx.state as unknown as RetryState;
}

function answerFor(
  mode: FailureMode | null,
  answer: { json: unknown },
): { status?: number; json: unknown } {
  if (mode && mode.remaining > 0) {
    if (Number.isFinite(mode.remaining)) mode.remaining -= 1;
    return { status: mode.status, json: { message: "boom" } };
  }
  return answer;
}

function gitlabRoutes(s: RetryState): Route[] {
  return [
    groupRoute(`/api/v4/groups/${s.group}`),
    projectListingRoute("/api/v4/groups/42/projects", () => ({
      json: [{ id: s.projectId, path_with_namespace: s.project, archived: false }],
    })),
    projectListingRoute(`/api/v4/groups/${s.group}/projects`, () =>
      answerFor(s.listingFailure, {
        json: [{ id: s.projectId, path_with_namespace: s.project, archived: false }],
      })),
    {
      method: "GET",
      path: new RegExp(`^/api/v4/projects/${s.projectId}/hooks$`),
      answer: () =>
        answerFor(s.hookFailure, {
          json: [{ id: 47, url: RELAY_HOOK_URL }],
        }),
    },
    {
      method: "GET",
      path: new RegExp(`^/api/v4/projects/${s.projectId}/hooks/47/events$`),
      answer: { json: [] },
    },
  ];
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<RetryState>;
  for (const server of current.servers ?? []) await server.close();
});

Given(
  "a GitLab group {string} lists only its project {string}",
  async (ctx: Context, group: string, project: string) => {
    const s: RetryState = {
      servers: [],
      group,
      projectId: 102,
      project,
      listingFailure: null,
      hookFailure: null,
      baseUrl: "",
    };
    const server = await startRouteServer(gitlabRoutes(s));
    s.servers = [server];
    s.baseUrl = server.url;
    ctx.state = s as unknown as Record<string, unknown>;
  },
);

Given(
  "the group project listing answers {int} every time",
  (ctx: Context, status: number) => {
    state(ctx).listingFailure = { status, remaining: Infinity };
  },
);

Given(
  "the hooks of {string} answer {int} once",
  (ctx: Context, project: string, status: number) => {
    const s = state(ctx);
    assert.equal(s.project, project, `unexpected project ${project}`);
    s.hookFailure = { status, remaining: 1 };
  },
);

Given(
  "the hooks of {string} answer {int} every time",
  (ctx: Context, project: string, status: number) => {
    const s = state(ctx);
    assert.equal(s.project, project, `unexpected project ${project}`);
    s.hookFailure = { status, remaining: Infinity };
  },
);

When("the delivery report runs", async (ctx: Context) => {
  const s = state(ctx);
  const env = jobEnv(
    {
      CI_API_V4_URL: `${s.baseUrl}/api/v4`,
      GITLAB_TOKEN: TOKEN,
      KIT_WEBHOOK_URL: RELAY_HOOK_URL,
      KIT_WEBHOOK_TOKEN: "hook-secret",
    },
    { drop: ["CI_PROJECT_ID", "CI_PROJECT_ROOT_NAMESPACE"] },
  );
  const result = await runScript({
    script: "scripts/report-webhook-deliveries.ts",
    args: ["--group", s.group, "--hours", "24"],
    env,
    timeoutMs: 30_000,
    label: "report-webhook-deliveries",
  });
  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
});

function requests(s: RetryState): Array<{ method: string; path: string }> {
  return s.servers[0]?.requests ?? [];
}

function stdoutLines(s: RetryState): string[] {
  return (s.stdout ?? "").split("\n").filter(Boolean);
}

function retryLines(s: RetryState): string[] {
  return stdoutLines(s).filter((line) => line.startsWith("gitlab read retry:"));
}

Then(
  "the delivery report exits with status {int}",
  (ctx: Context, id: number) => {
    assert.equal(state(ctx).exitCode, id, `stderr: ${state(ctx).stderr}`);
  },
);

Then(
  "the delivery report trace has {int} retry line(s)",
  (ctx: Context, count: number) => {
    const lines = retryLines(state(ctx));
    assert.equal(
      lines.length,
      count,
      `expected ${count} retry lines, got:\n${lines.join("\n")}`,
    );
  },
);

Then(
  "the delivery report retry line {int} names {string} at attempt {int} with a wait of about {int} seconds",
  (
    ctx: Context,
    index: number,
    call: string,
    attempt: number,
    seconds: number,
  ) => {
    const lines = retryLines(state(ctx));
    const line = lines[index - 1];
    assert.ok(line, `no retry line ${index}: ${lines.join("\n")}`);
    assert.ok(
      line.includes(`${call} attempt ${attempt}/3`),
      `expected ${call} attempt ${attempt}/3 in: ${line}`,
    );
    const wait = /waiting (\d+)ms/.exec(line);
    assert.ok(wait, `no wait in: ${line}`);
    const ms = Number(wait[1]);
    assert.ok(
      ms >= seconds * 1_000 && ms <= seconds * 1_000 + 1_000,
      `expected a wait between ${seconds * 1_000} and ${
        seconds * 1_000 + 1_000
      }ms in: ${line}`,
    );
  },
);

Then(
  "the delivery report trace names {string}",
  (ctx: Context, expected: string) => {
    const text = stdoutLines(state(ctx)).join("\n");
    assert.ok(text.includes(expected), `expected ${expected} in:\n${text}`);
  },
);

function outputText(s: RetryState): string {
  return `${s.stdout ?? ""}\n${s.stderr ?? ""}`.trim();
}

Then(
  "the delivery report output names {string}",
  (ctx: Context, expected: string) => {
    const text = outputText(state(ctx));
    assert.ok(text.includes(expected), `expected ${expected} in:\n${text}`);
  },
);

Then(
  "the delivery report read the group listing {int} time(s)",
  (ctx: Context, count: number) => {
    const s = state(ctx);
    const calls = requests(s).filter(
      (r) => r.path === `/api/v4/groups/${s.group}/projects`,
    );
    assert.equal(calls.length, count, `listing calls: ${calls.length}`);
  },
);

Then(
  "the delivery report read the hooks of {string} {int} time(s)",
  (ctx: Context, project: string, count: number) => {
    const s = state(ctx);
    assert.equal(s.project, project, `unexpected project ${project}`);
    const calls = requests(s).filter(
      (r) => r.path === `/api/v4/projects/${s.projectId}/hooks`,
    );
    assert.equal(calls.length, count, `hook calls: ${calls.length}`);
  },
);

Then("the delivery report trace carries no GitLab token", (ctx: Context) => {
  const s = state(ctx);
  assert.ok(
    !outputText(s).includes(TOKEN),
    `token leaked in output:\n${outputText(s)}`,
  );
});

function normalised(lines: string[]): string[] {
  return lines.map((line) =>
    line
      .replace(/since=\S+/, "since=<now>")
      .replace(/waiting \d+ms/, "waiting <ms>")
      .replace(/127\.0\.0\.1:\d+/g, "127.0.0.1:<port>")
  );
}

Then("the delivery report output is recorded", async (ctx: Context) => {
  const s = state(ctx);
  const stdout = normalised(stdoutLines(s));
  const stderr = normalised((s.stderr ?? "").split("\n").filter(Boolean));
  await ctx.expect({ exitCode: s.exitCode, stdout, stderr })
    .toMatchSnapshot("delivery report output");
});
