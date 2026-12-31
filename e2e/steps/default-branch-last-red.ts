/**
 * Steps for the nightly default-branch report's `last-red` line.
 *
 * The product is a CLI with no URL of its own: `scripts/report-default-branch.ts`
 * reads GitLab's REST API. The suite runs the real script against a local HTTP
 * server that answers the branch, pipeline, job and trace reads, so the line a
 * person reads in the nightly report is produced by the product.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import {
  jobEnv,
  REPO_ROOT,
  runScript,
  startRouteServer,
  type LocalServer,
  type Route,
} from "../support.ts";

const HEAD_SHA = "fcb952f43a2d93582586245c8d517fc3cd3f3844";
const RED_SHA = "3bd7a6241111111111111111111111111111111";
const PROJECT_PATH = "/api/v4/projects/102";
const PAGE_SIZE = 5;

type RedPipeline = {
  id: number;
  sha: string;
  status: string;
  source: string;
  updated_at: string;
};

type ReportState = {
  servers: LocalServer[];
  reds: RedPipeline[];
  jobsByPipeline: Record<number, unknown[]>;
  jobsStatusByPipeline: Record<number, number>;
  jobReads: number[];
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

function state(ctx: Context): ReportState {
  return ctx.state as unknown as ReportState;
}

function red(id: number): RedPipeline {
  return {
    id,
    sha: RED_SHA,
    status: "failed",
    source: "push",
    updated_at: "2026-11-12T21:22:36.000Z",
  };
}

function reportRoutes(s: ReportState): Route[] {
  const pipelines: Route = {
    method: "GET",
    path: `${PROJECT_PATH}/pipelines`,
    answer: (request) => {
      const query = new URLSearchParams(request.query);
      if (query.get("status") === "failed") {
        const page = Number(query.get("page") ?? "1");
        const start = (page - 1) * PAGE_SIZE;
        const batch = s.reds.slice(start, start + PAGE_SIZE);
        const headers: Record<string, string> = {
          "x-per-page": String(PAGE_SIZE),
        };
        if (start + PAGE_SIZE < s.reds.length) {
          headers["x-next-page"] = String(page + 1);
        }
        return { json: batch, headers };
      }
      return {
        json: [{
          id: 17412,
          sha: HEAD_SHA,
          status: "success",
          source: "push",
        }],
      };
    },
  };
  const jobs: Route = {
    method: "GET",
    path: new RegExp(`^${PROJECT_PATH}/pipelines/(\\d+)/jobs$`),
    answer: (_request, match) => {
      const id = Number(match?.[1]);
      s.jobReads.push(id);
      const status = s.jobsStatusByPipeline[id] ?? 200;
      if (status !== 200) return { status, json: { message: "boom" } };
      return { json: s.jobsByPipeline[id] ?? [] };
    },
  };
  const trace: Route = {
    method: "GET",
    path: new RegExp(`^${PROJECT_PATH}/jobs/\\d+/trace$`),
    answer: () => ({
      body: "2026-11-12T21:22:36.000000Z 01O Found 0 warnings and 3 errors.",
      headers: { "content-type": "text/plain" },
    }),
  };
  return [
    {
      method: "GET",
      path: `${PROJECT_PATH}/repository/branches/main`,
      answer: { json: { commit: { id: HEAD_SHA } } },
    },
    pipelines,
    jobs,
    trace,
  ];
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<ReportState>;
  for (const server of current.servers ?? []) await server.close();
});

async function addPipeline(
  ctx: Context,
  id: string,
  jobs: unknown[] | null,
): Promise<void> {
  let s = ctx.state as unknown as Partial<ReportState> | undefined;
  if (!s || !Array.isArray(s.reds)) {
    const server = await startRouteServer([]);
    s = {
      servers: [server],
      reds: [],
      jobsByPipeline: {},
      jobsStatusByPipeline: {},
      jobReads: [],
    };
    ctx.state = s as unknown as Record<string, unknown>;
    (ctx.state as Record<string, unknown>).gitlabUrl = server.url;
  }
  s = s as ReportState;
  s.reds.push(red(Number(id)));
  if (jobs === null) s.jobsStatusByPipeline[Number(id)] = 500;
  else s.jobsByPipeline[Number(id)] = jobs;
}

async function startReport(ctx: Context): Promise<void> {
  const s = state(ctx);
  // Replace the placeholder with the Scenario's route table.
  for (const server of s.servers) await server.close();
  const gitlab = await startRouteServer(reportRoutes(s));
  s.servers = [gitlab];
  ctx.state.gitlabUrl = gitlab.url;
}

Given(
  "the default branch's failed push pipeline {string} has jobs that all passed",
  async (ctx: Context, id: string) => {
    await addPipeline(ctx, id, [
      { id: 1, name: "test-node", status: "success" },
      { id: 2, name: "lint", status: "success" },
    ]);
  },
);

Given(
  "the default branch's failed push pipeline {string} has jobs that all skipped",
  async (ctx: Context, id: string) => {
    await addPipeline(ctx, id, [
      { id: 1, name: "test-node", status: "skipped" },
    ]);
  },
);

Given(
  "the default branch's failed push pipeline {string} has a failed job {string}",
  async (ctx: Context, id: string, job: string) => {
    await addPipeline(ctx, id, [
      { id: 1, name: "test-node", status: "success" },
      { id: 2, name: job, status: "failed" },
    ]);
  },
);

Given(
  "the default branch's failed push pipeline {string} has an unreadable job list",
  async (ctx: Context, id: string) => {
    await addPipeline(ctx, id, null);
  },
);

When("the default-branch report runs", async (ctx: Context) => {
  const s = state(ctx);
  await startReport(ctx);
  const env = jobEnv({
    CI_API_V4_URL: `${String(ctx.state.gitlabUrl)}/api/v4`,
    GITLAB_TOKEN: "gitlab-token",
    GITLAB_PROJECT_ID: "102",
    CI_DEFAULT_BRANCH: "main",
  });
  const result = await runScript({
    script: "scripts/report-default-branch.ts",
    env,
    timeoutMs: 30_000,
    label: "report-default-branch",
  });
  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
});

function reportLine(s: ReportState): string {
  const lines = (s.stdout ?? "")
    .split("\n")
    .filter((line) => line.startsWith("default-branch:"));
  assert.equal(lines.length, 1, `one report line expected, got: ${s.stdout}`);
  return lines[0];
}

Then(
  "the report line names last-red {string} on job {string}",
  (ctx: Context, id: string, job: string) => {
    const s = state(ctx);
    assert.equal(s.exitCode, 0, `report must exit 0: ${s.stderr}`);
    const line = reportLine(s);
    assert.ok(
      line.includes(`last-red=${id} ${job}`),
      `expected last-red=${id} ${job} in: ${line}`,
    );
    assert.ok(
      line.includes("| fleet="),
      `expected the fleet segment in: ${line}`,
    );
  },
);

Then(
  "the report line names last-red {string} unknown",
  (ctx: Context, id: string) => {
    const s = state(ctx);
    assert.equal(s.exitCode, 0, `report must exit 0: ${s.stderr}`);
    const line = reportLine(s);
    assert.ok(
      line.includes(`last-red=${id} unknown (`),
      `expected last-red=${id} unknown in: ${line}`,
    );
  },
);

Then("the report line says last-red is none", (ctx: Context) => {
  const s = state(ctx);
  assert.equal(s.exitCode, 0, `report must exit 0: ${s.stderr}`);
  const line = reportLine(s);
  assert.ok(
    line.includes("| last-red=none |"),
    `expected last-red=none in: ${line}`,
  );
});

Then(
  "the report read the jobs of {string} and {string}",
  (ctx: Context, first: string, second: string) => {
    assert.deepEqual(state(ctx).jobReads, [Number(first), Number(second)]);
  },
);

Then(
  "the report did not read the jobs of {string}",
  (ctx: Context, id: string) => {
    assert.ok(
      !state(ctx).jobReads.includes(Number(id)),
      `jobs of ${id} must not be read`,
    );
  },
);

Then(
  "the report read the jobs of {string} last",
  (ctx: Context, id: string) => {
    const reads = state(ctx).jobReads;
    assert.equal(reads.at(-1), Number(id));
  },
);

// Keep the checkout root referenced so the Step’s intent stays tied to the script.
void REPO_ROOT;
