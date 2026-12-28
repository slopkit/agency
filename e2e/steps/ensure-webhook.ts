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
import { spawn } from "node:child_process";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { fileURLToPath } from "node:url";
import path from "node:path";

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

const REPO_ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  "../..",
);
const WEBHOOK_URL = "https://relay.example/hooks/gitlab";
const WEBHOOK_SECRET = "hook-secret";

function state(ctx: Context): WebhookState {
  return ctx.state as unknown as WebhookState;
}

function json(res: ServerResponse, status: number, body: unknown): void {
  const text = JSON.stringify(body);
  res.writeHead(status, {
    "content-type": "application/json",
    "content-length": Buffer.byteLength(text),
  });
  res.end(text);
}

async function readBody(req: IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  return raw ? JSON.parse(raw) as Record<string, unknown> : {};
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

    const result = await new Promise<{
      stdout: string;
      stderr: string;
      code: number | null;
    }>((resolve, reject) => {
      const child = spawn(
        process.execPath,
        [
          "--experimental-strip-types",
          path.join(REPO_ROOT, "src/cli/ensure-webhook.ts"),
          ...flagArgs.split(" ").filter(Boolean),
        ],
        { cwd: REPO_ROOT, env, stdio: ["ignore", "pipe", "pipe"] },
      );
      let stdout = "";
      let stderr = "";
      child.stdout.on("data", (chunk: Buffer) => (stdout += chunk.toString()));
      child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
      const timer = setTimeout(() => {
        child.kill("SIGKILL");
        reject(new Error(`ensure-webhook did not exit in 15s: ${stderr}`));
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
