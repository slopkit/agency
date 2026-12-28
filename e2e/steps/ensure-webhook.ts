/**
 * Steps for the project webhook registration CLI.
 *
 * The product is a CLI with no URL of its own: `src/cli/ensure-webhook.ts`
 * talks to GitLab's project hooks API. The suite runs the real script from
 * this checkout against a local HTTP server that speaks that contract and
 * records the hook it was asked to create.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { json, listen, readBody, runScript } from "../support.ts";

type HookRequest = {
  projectId: string;
  body: Record<string, unknown>;
};

type WebhookState = {
  servers: Array<{ close: () => Promise<void> }>;
  created: HookRequest[];
  listed: string[];
  stdout?: string;
  stderr?: string;
  exitCode?: number | null;
};

const WEBHOOK_URL = "https://relay.example/hooks/gitlab";
const WEBHOOK_SECRET = "hook-secret";

function state(ctx: Context): WebhookState {
  return ctx.state as unknown as WebhookState;
}

/** GitLab's project hooks API, with no hooks registered at the start. */
async function gitlabServer(
  s: WebhookState,
  expectedProjectId: string,
): Promise<{ url: string; close: () => Promise<void> }> {
  return await listen(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    const match = url.pathname.match(/^\/api\/v4\/projects\/([^/]+)\/hooks$/);
    if (!match) return json(res, 404, { message: "not found" });
    const projectId = decodeURIComponent(match[1] as string);
    if (projectId !== expectedProjectId) {
      return json(res, 404, { message: "404 Project Not Found" });
    }
    if (req.method === "GET") {
      s.listed.push(projectId);
      return json(res, 200, []);
    }
    if (req.method === "POST") {
      s.created.push({ projectId, body: await readBody(req) });
      return json(res, 201, { id: 7 });
    }
    json(res, 405, { message: "method not allowed" });
  });
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<WebhookState>;
  for (const server of current.servers ?? []) await server.close();
});

Given(
  "a GitLab server with no webhooks on project {string}",
  async (ctx: Context, projectId: string) => {
    const s: WebhookState = { servers: [], created: [], listed: [] };
    ctx.state = s as unknown as Record<string, unknown>;
    const gitlab = await gitlabServer(s, projectId);
    s.servers = [gitlab];
    ctx.state.gitlabUrl = gitlab.url;
  },
);

When(
  "ensure-webhook runs with {string} and CI_PROJECT_ID {string}",
  async (ctx: Context, flagArgs: string, ciProjectId: string) => {
    const s = state(ctx);
    const env: NodeJS.ProcessEnv = {
      ...process.env,
      KIT_WEBHOOK_URL: WEBHOOK_URL,
      KIT_WEBHOOK_TOKEN: WEBHOOK_SECRET,
      GITLAB_TOKEN: "api-token",
      CI_API_V4_URL: `${String(ctx.state.gitlabUrl)}/api/v4`,
      CI_PROJECT_ID: ciProjectId,
    };
    delete env.GITLAB_HOST;
    delete env.GITLAB_GROUP_ACCESS_TOKEN;
    delete env.GITLAB_WEBHOOK_TOKEN;
    delete env.DATABASE_URL;

    const result = await runScript({
      script: "src/cli/ensure-webhook.ts",
      args: flagArgs.split(" ").filter(Boolean),
      env,
      label: "ensure-webhook",
    });
    s.stdout = result.stdout;
    s.stderr = result.stderr;
    s.exitCode = result.code;
  },
);

Then(
  "the webhook is created on project {string} with the relay URL and secret",
  (ctx: Context, projectId: string) => {
    const s = state(ctx);
    assert.equal(
      s.exitCode,
      0,
      `ensure-webhook must exit 0: ${s.stderr}`,
    );
    assert.deepEqual(
      s.listed,
      [projectId],
      "the hook list is read on the named project",
    );
    assert.equal(s.created.length, 1, `one hook expected: ${JSON.stringify(s.created)}`);
    const created = s.created[0]!;
    assert.equal(created.projectId, projectId);
    assert.equal(created.body.url, WEBHOOK_URL);
    assert.equal(created.body.token, WEBHOOK_SECRET);
  },
);

Then("the command exits with status {int}", (ctx: Context, status: number) => {
  const s = state(ctx);
  assert.equal(
    s.exitCode,
    status,
    `ensure-webhook must exit ${status}: ${s.stderr}`,
  );
});

Then(
  "the command reports the created webhook id {string}",
  (ctx: Context, id: string) => {
    const s = state(ctx);
    assert.match(
      s.stdout ?? "",
      new RegExp(`ensure-webhook: created id=${id} `),
      `expected the created hook id in stdout: ${s.stdout}`,
    );
  },
);
