/**
 * Steps for the nightly group sweeps skipping shared projects.
 *
 * The product is a CLI with no URL of its own: `scripts/reconcile-project-hooks.ts`
 * and `scripts/report-webhook-deliveries.ts` read the GitLab group project
 * listing and act on each project. The suite runs the real job entries from
 * this checkout against a local GitLab API server, so the trace a person reads
 * in `kit:refresh-webhooks` and `webhook-deliveries` is produced by the product.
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

type ProjectRow = {
  id: number;
  path_with_namespace: string;
  archived: boolean;
};

type SweepState = {
  servers: LocalServer[];
  group: string;
  projects: ProjectRow[];
  hooksForbidden: Set<number>;
  requests: string[];
  baseUrl: string;
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

const RELAY_HOOK_URL = "https://relay.example/hooks/gitlab";

function state(ctx: Context): SweepState {
  return ctx.state as unknown as SweepState;
}

/** The GitLab REST contract the two nightly jobs read. */
function gitlabRoutes(s: SweepState): Route[] {
  return [
    groupRoute(`/api/v4/groups/${s.group}`),
    projectListingRoute("/api/v4/groups/42/projects", () => ({
      json: s.projects,
    })),
    projectListingRoute(`/api/v4/groups/${s.group}/projects`, () => ({
      json: s.projects,
    })),
    {
      method: "GET",
      path: /^\/api\/v4\/projects\/(\d+)\/hooks$/,
      answer: (_request, match) => {
        const id = Number(match?.[1]);
        if (s.hooksForbidden.has(id)) {
          return { status: 403, json: { message: "403 Forbidden" } };
        }
        return { json: [{ id: 47, url: RELAY_HOOK_URL }] };
      },
    },
    {
      method: "POST",
      path: /^\/api\/v4\/projects\/\d+\/hooks$/,
      answer: { status: 201, json: { id: 48 } },
    },
    {
      method: "PUT",
      path: /^\/api\/v4\/projects\/\d+\/hooks\/\d+$/,
      answer: { json: { id: 47 } },
    },
    {
      method: "GET",
      path: /^\/api\/v4\/projects\/\d+\/hooks\/\d+\/events$/,
      answer: { json: [] },
    },
  ];
}

async function runJob(
  s: SweepState,
  script: string,
  args: string[],
): Promise<void> {
  const env = jobEnv(
    {
      CI_API_V4_URL: `${s.baseUrl}/api/v4`,
      GITLAB_TOKEN: "gitlab-token",
      KIT_WEBHOOK_URL: RELAY_HOOK_URL,
      KIT_WEBHOOK_TOKEN: "hook-secret",
      KIT_GROUP: s.group,
    },
    { drop: ["CI_PROJECT_ID", "CI_PROJECT_ROOT_NAMESPACE"] },
  );

  const result = await runScript({
    script,
    args,
    env,
    timeoutMs: 15_000,
    label: script,
  });

  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
  s.requests = (s.servers[0]?.requests ?? []).map(
    (r) => `${r.method} ${r.path.replace(/^\/api\/v4/, "")}${r.query}`,
  );
}

function traceLines(s: SweepState): string[] {
  assert.equal(s.stderr, "", `stderr should be empty: ${s.stderr}`);
  return (s.stdout ?? "").trim().split("\n").filter(Boolean);
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<SweepState>;
  for (const server of current.servers ?? []) await server.close();
});

Given(
  "a GitLab group {string} lists its project {string} beside the shared project {string}",
  async (ctx: Context, group: string, own: string, shared: string) => {
    const s: SweepState = {
      servers: [],
      group,
      projects: [
        { id: 102, path_with_namespace: own, archived: false },
        { id: 275, path_with_namespace: shared, archived: false },
      ],
      hooksForbidden: new Set(),
      requests: [],
      baseUrl: "",
    };
    const server = await startRouteServer(gitlabRoutes(s));
    s.servers = [server];
    s.baseUrl = server.url;
    ctx.state = s as unknown as Record<string, unknown>;
  },
);

Given(
  "the hooks of {string} answer 403",
  (ctx: Context, project: string) => {
    const s = state(ctx);
    const row = s.projects.find((p) => p.path_with_namespace === project);
    assert.ok(row, `no listed project ${project}`);
    s.hooksForbidden.add(row.id);
  },
);

When("the hook refresh job runs", async (ctx: Context) => {
  await runJob(state(ctx), "scripts/reconcile-project-hooks.ts", []);
});

When("the hook refresh dry run runs", async (ctx: Context) => {
  await runJob(state(ctx), "scripts/reconcile-project-hooks.ts", ["--dry-run"]);
});

When("the delivery report job runs", async (ctx: Context) => {
  const s = state(ctx);
  await runJob(s, "scripts/report-webhook-deliveries.ts", [
    "--group",
    s.group,
    "--hours",
    "24",
  ]);
});

Then("the hook refresh trace is recorded", async (ctx: Context) => {
  const lines = traceLines(state(ctx));
  await ctx.expect(lines).toMatchSnapshot("hook refresh trace");
});

Then("the delivery report trace is recorded", async (ctx: Context) => {
  const lines = traceLines(state(ctx)).map((line) =>
    line.replace(/since=\S+/, "since=<now>")
  );
  await ctx.expect(lines).toMatchSnapshot("delivery report trace");
});

Then(
  "the webhook of {string} was refreshed",
  (ctx: Context, project: string) => {
    const s = state(ctx);
    const row = s.projects.find((p) => p.path_with_namespace === project);
    assert.ok(row, `no listed project ${project}`);
    const refreshed = s.requests.some(
      (r) =>
        (r.startsWith("PUT ") || r.startsWith("POST ")) &&
        r.includes(`/projects/${row.id}/hooks`),
    );
    assert.ok(
      refreshed,
      `no hook write for ${project}: ${s.requests.join(" | ")}`,
    );
  },
);

Then(
  "the shared project {string} was never asked about",
  (ctx: Context, project: string) => {
    const s = state(ctx);
    const row = s.projects.find((p) => p.path_with_namespace === project);
    assert.ok(row, `no listed project ${project}`);
    const called = s.requests.filter((r) => r.includes(`/projects/${row.id}/`));
    assert.deepEqual(called, [], `shared project was called: ${called}`);
  },
);
