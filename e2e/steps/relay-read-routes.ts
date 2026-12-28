/**
 * Steps for the relay's read routes.
 *
 * The relay has no preview URL of its own: the entry point
 * (`relay/server.ts`) runs here on a free loopback port with a webhook token
 * and a runtime token, and the Steps speak real HTTP to it. What a CI job, a
 * probe or the console browser receives is therefore the product's own answer,
 * not a handler called in-process.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import http, { type IncomingHttpHeaders } from "node:http";
import net from "node:net";
import path from "node:path";
import { REPO_ROOT } from "../support.ts";

const WEBHOOK_TOKEN = "hook-token";
const RUNTIME_TOKEN = "rig-token";

type Answer = {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
};

type RelayState = {
  child?: ChildProcess;
  base?: string;
  answers?: Record<string, Answer>;
};

function state(ctx: Context): RelayState {
  return ctx.state as unknown as RelayState;
}

async function freePort(): Promise<number> {
  const server = net.createServer();
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") {
    throw new Error("could not reserve a local port for the relay");
  }
  const port = address.port;
  await new Promise<void>((resolve) => server.close(() => resolve()));
  return port;
}

function ask(
  base: string,
  method: string,
  url: string,
  headers: Record<string, string> = {},
  opts: { body?: string; agent?: false } = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${base}${url}`,
      { method, headers, ...(opts.agent === false ? { agent: false } : {}) },
      (res) => {
        const chunks: Buffer[] = [];
        res.on("data", (chunk: Buffer) => chunks.push(chunk));
        res.on("end", () =>
          resolve({
            status: res.statusCode ?? 0,
            headers: res.headers,
            body: Buffer.concat(chunks).toString("utf8"),
          }));
        res.on("error", reject);
      },
    );
    req.on("error", reject);
    req.end(opts.body);
  });
}

async function startRelay(env: NodeJS.ProcessEnv): Promise<{
  child: ChildProcess;
  base: string;
}> {
  const port = await freePort();
  const child = spawn(
    process.execPath,
    ["--experimental-strip-types", path.join(REPO_ROOT, "relay/server.ts")],
    {
      cwd: REPO_ROOT,
      env: { ...env, PORT: String(port) },
      stdio: ["ignore", "pipe", "pipe"],
    },
  );
  let stdout = "";
  let stderr = "";
  child.stderr.on("data", (chunk: Buffer) => (stderr += chunk.toString()));
  await new Promise<void>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill("SIGKILL");
      reject(
        new Error(`relay did not start in 30s: ${stdout}\n${stderr}`),
      );
    }, 30_000);
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
      if (stdout.includes("slopkit webhook relay on :")) {
        clearTimeout(timer);
        resolve();
      }
    });
    child.on("error", (error: Error) => {
      clearTimeout(timer);
      reject(error);
    });
    child.on("close", (code: number | null) => {
      if (!stdout.includes("slopkit webhook relay on :")) {
        clearTimeout(timer);
        reject(new Error(`relay exited with ${code}: ${stderr}`));
      }
    });
  });
  return { child, base: `http://127.0.0.1:${port}` };
}

After(async (ctx: Context) => {
  const current = state(ctx);
  if (current.child && !current.child.killed) current.child.kill("SIGKILL");
});

function cleanRelayEnv(): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {
    ...process.env,
    KIT_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
    RIG_RUNTIME_TOKEN: RUNTIME_TOKEN,
    RIG_RUNTIME_URL: "https://rig.example",
  };
  // No database and no stored connections carried in from the shell.
  delete env.DATABASE_URL;
  delete env.FLUE_DATABASE_URL;
  delete env.KIT_HOSTED;
  delete env.KIT_RELAY_SCHEDULER;
  delete env.KIT_MEMORY_BACKEND;
  delete env.KIT_MEMORY_LAYER_GROUPS;
  return env;
}

Given(
  "a relay started with its webhook token and runtime token",
  async (ctx: Context) => {
    // Keep the relay in its plain env-tenant, in-memory shape.
    const { child, base } = await startRelay(cleanRelayEnv());
    ctx.state = { child, base } as unknown as Record<string, unknown>;
  },
);

Given(
  "a hosted relay started with its webhook token and runtime token",
  async (ctx: Context) => {
    // Hosted mode without a database or an App configured: the closed paths
    // and the App route still answer, and no account route is built.
    const { child, base } = await startRelay({
      ...cleanRelayEnv(),
      KIT_HOSTED: "1",
    });
    ctx.state = { child, base } as unknown as Record<string, unknown>;
  },
);

When(
  "a client asks a hosted relay for its closed paths, the App hook, health and an unclaimed account route",
  async (ctx: Context) => {
    const s = state(ctx);
    const base = s.base as string;
    const paths: Array<[string, string, string]> = [
      ["hooksGitlab", "POST", "/hooks/gitlab"],
      ["hooksGithub", "POST", "/hooks/github"],
      ["debug", "GET", "/debug"],
      ["state", "GET", "/api/state"],
      ["events", "GET", "/api/events"],
      ["redrive", "POST", "/api/redrive"],
      ["operator", "GET", "/api/operator/env"],
    ];
    const answers: Record<string, Answer> = {};
    for (const [key, method, url] of paths) {
      answers[key] = await ask(base, method, url);
    }
    answers.closedTrailing = await ask(base, "GET", "/debug/");
    answers.appGet = await ask(base, "GET", "/hooks/github/app");
    answers.appPost = await ask(base, "POST", "/hooks/github/app");
    answers.appTrailing = await ask(base, "POST", "/hooks/github/app/");
    answers.hostedAccount = await ask(base, "GET", "/api/hosted/me");
    answers.health = await ask(base, "GET", "/health");
    s.answers = answers;
  },
);

Then(
  "each closed path answers not found without a content type",
  (ctx: Context) => {
    const answers = state(ctx).answers!;
    for (const key of [
      "hooksGitlab",
      "hooksGithub",
      "debug",
      "state",
      "events",
      "redrive",
      "operator",
      "closedTrailing",
    ]) {
      const answer = answers[key];
      assert.equal(answer.status, 404, key);
      assert.equal(answer.body, "not found", key);
      assert.equal(answer.headers["content-type"], undefined, key);
    }
  },
);

Then(
  "a non-POST App hook answers not found without a content type",
  (ctx: Context) => {
    const answer = state(ctx).answers!.appGet;
    assert.equal(answer.status, 404);
    assert.equal(answer.body, "not found");
    assert.equal(answer.headers["content-type"], undefined);
  },
);

Then(
  "an unconfigured App hook delivery answers connection unavailable as plain text",
  (ctx: Context) => {
    const answer = state(ctx).answers!.appPost;
    assert.equal(answer.status, 503);
    assert.equal(answer.body, "connection unavailable");
    assert.equal(answer.headers["content-type"], "text/plain");
  },
);

Then(
  "the App hook with a trailing slash falls through to not found without a content type",
  (ctx: Context) => {
    const answer = state(ctx).answers!.appTrailing;
    assert.equal(answer.status, 404);
    assert.equal(answer.body, "not found");
    assert.equal(answer.headers["content-type"], undefined);
  },
);

Then(
  "an account route without a store falls through to not found without a content type",
  (ctx: Context) => {
    const answer = state(ctx).answers!.hostedAccount;
    assert.equal(answer.status, 404);
    assert.equal(answer.body, "not found");
    assert.equal(answer.headers["content-type"], undefined);
  },
);

When(
  "a client asks the relay for health, events, re-drive, the console and the operator prefix",
  async (ctx: Context) => {
    const s = state(ctx);
    const base = s.base as string;
    const answers: Record<string, Answer> = {};
    answers.health = await ask(base, "GET", "/health");
    answers.eventsDenied = await ask(base, "GET", "/api/events");
    answers.eventsOk = await ask(base, "GET", "/api/events", {
      "x-gitlab-token": WEBHOOK_TOKEN,
    });
    answers.redriveDenied = await ask(base, "POST", "/api/redrive");
    answers.consoleSession = await ask(base, "GET", "/api/session");
    answers.consoleRoot = await ask(base, "GET", "/");
    answers.operatorDenied = await ask(base, "GET", "/api/operator/nope");
    answers.operatorNotFound = await ask(base, "GET", "/api/operator/nope", {
      authorization: `Bearer ${RUNTIME_TOKEN}`,
    });
    answers.unknown = await ask(base, "GET", "/nobody/claims/this");
    answers.webhookDenied = await ask(base, "POST", "/hooks/gitlab", {
      "x-gitlab-token": "bad",
    });
    s.answers = answers;
  },
);

Then("health answers plain text without a session gate", (ctx: Context) => {
  const answer = state(ctx).answers!.health;
  assert.equal(answer.status, 200);
  assert.equal(answer.body, "ok\n");
  assert.equal(answer.headers["content-type"], "text/plain");
  assert.equal(answer.headers["cache-control"], undefined);
  assert.equal(answer.headers["x-content-type-options"], undefined);
});

Then(
  "the events read and re-drive hold the webhook token and answer JSON",
  (ctx: Context) => {
    const answers = state(ctx).answers!;
    assert.equal(answers.eventsDenied.status, 401);
    assert.equal(answers.eventsDenied.headers["content-type"], "application/json");
    assert.deepEqual(JSON.parse(answers.eventsDenied.body), {
      error: "bad or missing x-gitlab-token",
    });

    assert.equal(answers.eventsOk.status, 200);
    assert.equal(answers.eventsOk.headers["content-type"], "application/json");
    const events = JSON.parse(answers.eventsOk.body) as {
      eventSource: string;
      eventsCaughtUp: boolean;
      events: unknown[];
    };
    assert.equal(events.eventSource, "memory");
    assert.equal(events.eventsCaughtUp, false);
    assert.deepEqual(events.events, []);

    assert.equal(answers.redriveDenied.status, 401);
    assert.equal(
      answers.redriveDenied.headers["content-type"],
      "application/json",
    );
    assert.deepEqual(JSON.parse(answers.redriveDenied.body), {
      outcome: "refused",
      reason: "bad or missing x-gitlab-token",
    });
  },
);

Then("the console keeps its no-store and nosniff headers", (ctx: Context) => {
  const answers = state(ctx).answers!;
  assert.equal(answers.consoleSession.status, 401);
  assert.equal(
    answers.consoleSession.headers["content-type"],
    "application/json",
  );
  assert.equal(answers.consoleSession.headers["cache-control"], "no-store");
  assert.equal(
    answers.consoleSession.headers["x-content-type-options"],
    "nosniff",
  );
  assert.deepEqual(JSON.parse(answers.consoleSession.body), {
    error: "sign in required",
    forge: "gitlab",
  });

  assert.equal(answers.consoleRoot.status, 200);
  assert.equal(
    answers.consoleRoot.headers["content-type"],
    "text/html; charset=utf-8",
  );
  assert.ok(answers.consoleRoot.body.includes("app.js"));
});

Then(
  "an unknown operator path answers 401 before any 404 and its 404 JSON after auth",
  (ctx: Context) => {
    const answers = state(ctx).answers!;
    assert.equal(answers.operatorDenied.status, 401);
    assert.equal(
      answers.operatorDenied.headers["content-type"],
      "application/json",
    );
    assert.deepEqual(JSON.parse(answers.operatorDenied.body), {
      error:
        "sign in to the relay console, or send the relay's runtime token as Authorization: Bearer",
    });
    assert.equal(answers.operatorNotFound.status, 404);
    assert.equal(
      answers.operatorNotFound.headers["content-type"],
      "application/json",
    );
    assert.deepEqual(JSON.parse(answers.operatorNotFound.body), {
      error: "not found",
    });
  },
);

Then(
  "a path nobody claims answers not found without a content type",
  (ctx: Context) => {
    const answer = state(ctx).answers!.unknown;
    assert.equal(answer.status, 404);
    assert.equal(answer.body, "not found");
    assert.equal(answer.headers["content-type"], undefined);
  },
);

When(
  "a client posts a re-drive with an unknown field, oversized bodies to re-drive and operator start, and a webhook payload without a project id",
  async (ctx: Context) => {
    const s = state(ctx);
    const base = s.base as string;
    const answers: Record<string, Answer> = {};
    answers.redriveRefused = await ask(
      base,
      "POST",
      "/api/redrive",
      {
        "x-gitlab-token": WEBHOOK_TOKEN,
        "content-type": "application/json",
      },
      { body: JSON.stringify({ prompt: "smuggled" }) },
    );
    // A refused oversized body leaves the connection unusable, so these two
    // deliveries get their own sockets.
    answers.redriveTooLarge = await ask(
      base,
      "POST",
      "/api/redrive",
      {
        "x-gitlab-token": WEBHOOK_TOKEN,
        "content-type": "application/json",
        "content-length": "70000",
      },
      { agent: false },
    );
    answers.operatorTooLarge = await ask(
      base,
      "POST",
      "/api/operator/start",
      {
        authorization: `Bearer ${RUNTIME_TOKEN}`,
        "content-type": "application/json",
        "content-length": "70000",
      },
      { agent: false },
    );
    answers.webhookNoProject = await ask(
      base,
      "POST",
      "/hooks/gitlab",
      {
        "x-gitlab-token": WEBHOOK_TOKEN,
        "content-type": "application/json",
      },
      { body: JSON.stringify({ object_kind: "push" }) },
    );
    s.answers = answers;
  },
);

Then(
  "the refused re-drive answers 400 JSON naming the unknown field",
  (ctx: Context) => {
    const answer = state(ctx).answers!.redriveRefused;
    assert.equal(answer.status, 400);
    assert.equal(answer.headers["content-type"], "application/json");
    assert.deepEqual(JSON.parse(answer.body), {
      outcome: "refused",
      reason: "unknown field prompt: the relay composes the prompt",
    });
  },
);

Then(
  "each oversized body answers 413 JSON saying the body is too large",
  (ctx: Context) => {
    const answers = state(ctx).answers!;
    for (const key of ["redriveTooLarge", "operatorTooLarge"]) {
      const answer = answers[key];
      assert.equal(answer.status, 413, key);
      assert.equal(answer.headers["content-type"], "application/json", key);
      assert.deepEqual(JSON.parse(answer.body), {
        error: "request body too large",
      });
    }
  },
);

Then(
  "the webhook without a project id answers 500 without a content type saying the project id is missing",
  (ctx: Context) => {
    const answer = state(ctx).answers!.webhookNoProject;
    assert.equal(answer.status, 500);
    assert.equal(answer.headers["content-type"], undefined);
    assert.equal(answer.body, "project id missing from webhook");
  },
);

When("a client posts to the GitHub App hook path", async (ctx: Context) => {
  const s = state(ctx);
  const base = s.base as string;
  s.answers = {
    ...(s.answers ?? {}),
    appHook: await ask(base, "POST", "/hooks/github/app"),
  };
});

Then(
  "the GitHub App hook path answers not found without a content type",
  (ctx: Context) => {
    const answer = state(ctx).answers!.appHook;
    assert.equal(answer.status, 404);
    assert.equal(answer.body, "not found");
    assert.equal(answer.headers["content-type"], undefined);
  },
);

Then("a refused webhook answers unauthorized as plain text", (ctx: Context) => {
  const answer = state(ctx).answers!.webhookDenied;
  assert.equal(answer.status, 401);
  assert.equal(answer.headers["content-type"], "text/plain");
  assert.equal(answer.body, "unauthorized");
});
