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
import { json, listen, runScript } from "../support.ts";

type ProjectRow = {
  id: number;
  path_with_namespace: string;
  archived: boolean;
};

type SweepState = {
  servers: Array<{ close: () => Promise<void> }>;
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
async function gitlabServer(
  s: SweepState,
): Promise<{ url: string; close: () => Promise<void> }> {
  return await listen((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const p = url.pathname.replace(/^\/api\/v4/, "");
    s.requests.push(`${req.method} ${p}${url.search}`);

    if (req.method === "GET" && p === `/groups/${s.group}`) {
      return json(res, 200, { id: 42 });
    }
    if (
      req.method === "GET" &&
      (p === `/groups/42/projects` || p === `/groups/${s.group}/projects`)
    ) {
      return json(res, 200, s.projects);
    }

    const hooks = /^\/projects\/(\d+)\/hooks$/.exec(p);
    if (hooks) {
      const id = Number(hooks[1]);
      if (req.method === "GET") {
        if (s.hooksForbidden.has(id)) {
          return json(res, 403, { message: "403 Forbidden" });
        }
        return json(res, 200, [{ id: 47, url: RELAY_HOOK_URL }]);
      }
      if (req.method === "POST") {
        return json(res, 201, { id: 48 });
      }
    }
    if (req.method === "PUT" && /^\/projects\/\d+\/hooks\/\d+$/.test(p)) {
      return json(res, 200, { id: 47 });
    }
    if (
      req.method === "GET" &&
      /^\/projects\/\d+\/hooks\/\d+\/events$/.test(p)
    ) {
      return json(res, 200, []);
    }
    return json(res, 404, { message: "not found" });
  });
}

async function runJob(
  s: SweepState,
  script: string,
  args: string[],
): Promise<void> {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    CI_API_V4_URL: `${s.baseUrl}/api/v4`,
    GITLAB_TOKEN: "gitlab-token",
    KIT_WEBHOOK_URL: RELAY_HOOK_URL,
    KIT_WEBHOOK_TOKEN: "hook-secret",
    KIT_GROUP: s.group,
  };
  delete env.GITLAB_HOST;
  delete env.GITLAB_GROUP_ACCESS_TOKEN;
  delete env.GITLAB_WEBHOOK_TOKEN;
  delete env.CI_PROJECT_ID;
  delete env.CI_PROJECT_ROOT_NAMESPACE;

  const result = await runScript({ script, args, env });

  s.stdout = result.stdout;
  s.stderr = result.stderr;
  s.exitCode = result.code;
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
    const server = await gitlabServer(s);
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
