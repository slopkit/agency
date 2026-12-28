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
import http, { type IncomingHttpHeaders } from "node:http";
import { freeLoopbackPort, jobEnv, startNode } from "../support/harness.ts";

const WEBHOOK_TOKEN = "hook-token";
const RUNTIME_TOKEN = "rig-token";

type Answer = {
  status: number;
  headers: IncomingHttpHeaders;
  body: string;
};

type RelayState = {
  stop?: () => void;
  base?: string;
  answers?: Record<string, Answer>;
};

function state(ctx: Context): RelayState {
  return ctx.state as unknown as RelayState;
}

function ask(
  base: string,
  method: string,
  url: string,
  headers: Record<string, string> = {},
): Promise<Answer> {
  return new Promise((resolve, reject) => {
    const req = http.request(
      `${base}${url}`,
      { method, headers },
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
    req.end();
  });
}

After(async (ctx: Context) => {
  state(ctx).stop?.();
});

Given(
  "a relay started with its webhook token and runtime token",
  async (ctx: Context) => {
    const env = jobEnv(
      {
        KIT_WEBHOOK_TOKEN: WEBHOOK_TOKEN,
        RIG_RUNTIME_TOKEN: RUNTIME_TOKEN,
        RIG_RUNTIME_URL: "https://rig.example",
      },
      {
        // Keep the relay in its plain env-tenant, in-memory shape: no database,
        // no hosted mode, no stored connections carried in from the shell.
        drop: [
          "DATABASE_URL",
          "FLUE_DATABASE_URL",
          "KIT_HOSTED",
          "KIT_RELAY_SCHEDULER",
        ],
      },
    );
    const port = await freeLoopbackPort();
    const { stop } = await startNode("relay/server.ts", {
      env: { ...env, PORT: String(port) },
      readyLine: "slopkit webhook relay on :",
      timeoutMs: 30_000,
      label: "relay",
    });
    const base = `http://127.0.0.1:${port}`;
    ctx.state = { stop, base } as unknown as Record<string, unknown>;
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
