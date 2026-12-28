/**
 * Steps for the console's marking of agent notes.
 *
 * The console's `/api/task` route is served by the product's own handler and
 * live task reader from this checkout, over a memory session store. GitLab is
 * a local HTTP server whose MR notes the Scenario sets up, so the answer the
 * console renders comes from the product's own identity rule.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { json, listen } from "../support.ts";
import { createConsoleHandler, type ConsoleDeps } from "../../relay/console/app.ts";
import { createLiveTaskDeps } from "../../relay/console/live.ts";
import {
  createMemorySessionStore,
  type SessionStore,
} from "../../relay/console/sessions.ts";

type TaskNote = {
  id: number;
  body: string;
  system: boolean;
  created_at: string;
  author: { username: string; name: string };
};

type ConsoleState = {
  servers: Array<{ close: () => Promise<void> }>;
  notes: TaskNote[];
  store: SessionStore;
  consoleUrl?: string;
  sessionId?: string;
  answer?: { status: number; body: unknown };
  failTaskReadStatus?: number;
  errorLogs?: string[];
};

const PROJECT_ID = 8;
const MR_IID = 55;
const GITLAB_BASE = `/api/v4/projects/${PROJECT_ID}/merge_requests/${MR_IID}`;

function state(ctx: Context): ConsoleState {
  return ctx.state as unknown as ConsoleState;
}

async function gitlabServer(
  s: ConsoleState,
): Promise<{ url: string; close: () => Promise<void> }> {
  return await listen((req, res) => {
    const url = new URL(req.url ?? "/", "http://127.0.0.1");
    if (s.failTaskReadStatus) {
      return json(res, s.failTaskReadStatus, { message: "forge down" });
    }
    if (req.method === "GET" && url.pathname === GITLAB_BASE) {
      return json(res, 200, {
        id: 900,
        iid: MR_IID,
        title: "Give the operator the tool surface",
        description: "",
        state: "opened",
        labels: ["kit::task", "status::ready-for-review"],
        draft: false,
        web_url: "https://gitlab.example/slopkit/agency/-/merge_requests/55",
        source_branch: "plan/tool-surface",
        target_branch: "main",
        sha: "aaaa1111",
      });
    }
    if (req.method === "GET" && url.pathname === `${GITLAB_BASE}/notes`) {
      return json(res, 200, s.notes);
    }
    if (req.method === "GET" && url.pathname === `${GITLAB_BASE}/resource_label_events`) {
      return json(res, 200, []);
    }
    json(res, 404, { message: "not found" });
  });
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<ConsoleState>;
  for (const server of current.servers ?? []) await server.close();
});

Given("a console task on a GitLab project", async (ctx: Context) => {
  const s: ConsoleState = {
    servers: [],
    notes: [],
    store: createMemorySessionStore(),
  };
  ctx.state = s as unknown as Record<string, unknown>;
  const gitlab = await gitlabServer(s);
  const env: NodeJS.ProcessEnv = {
    KIT_CONSOLE_SECRET: "a-scenario-secret-that-is-long-enough",
    RELAY_PUBLIC_ORIGIN: "https://relay.console.test",
    CI_API_V4_URL: `${gitlab.url}/api/v4`,
  };
  const session = await s.store.create({
    userId: 7,
    username: "wsosnowski",
    accessToken: "scenario-token",
    accessExpiresAt: Date.now() + 60_000,
  });
  s.sessionId = session.id;
  const taskDeps = createLiveTaskDeps({ env });
  const deps: ConsoleDeps = {
    env,
    store: s.store,
    oauth: null,
    collect: async () => ({ projects: [], items: [] }) as never,
    collectSpecs: async () => [],
    collectTask: async ({ projectId, iid, token }) =>
      await taskDeps.task({ projectId, iid, token, sessions: [] }),
    postComment: async () => ({ id: 1 }),
    debugPage: () => "",
    stateJson: async () => ({}),
    runtimeUrl: "https://runtime.example",
    publicOrigin: "https://relay.console.test",
  };
  const handleConsole = createConsoleHandler(deps);
  const relay = await listen(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://relay.console.test");
    if (!(await handleConsole(req, res, url))) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    }
  });
  s.servers = [gitlab, relay];
  s.consoleUrl = relay.url;
});

Given(
  "GitLab refuses the task read with status {int}",
  (ctx: Context, status: number) => {
    state(ctx).failTaskReadStatus = status;
  },
);

Given(
  "a note on the task by {string}",
  (ctx: Context, username: string) => {
    const s = state(ctx);
    const id = s.notes.length + 1;
    s.notes.push({
      id,
      body: `a note from ${username}`,
      system: false,
      created_at: `2026-12-27T03:0${id}:00Z`,
      author: { username, name: username },
    });
  },
);

When("the owner opens the task in the console", async (ctx: Context) => {
  const s = state(ctx);
  const logs: string[] = [];
  const originalError = console.error;
  console.error = (...args: unknown[]) => {
    logs.push(args.map((arg) => String(arg)).join(" "));
  };
  try {
    const res = await fetch(
      `${String(s.consoleUrl)}/api/task?projectId=${PROJECT_ID}&iid=${MR_IID}`,
      { headers: { cookie: `kit_console=${String(s.sessionId)}` } },
    );
    const body = await res.json().catch(() => null) as unknown;
    s.answer = { status: res.status, body };
  } finally {
    console.error = originalError;
  }
  s.errorLogs = logs;
});

Then("the console answers the forge read failure", (ctx: Context) => {
  const s = state(ctx);
  assert.equal(
    s.answer?.status,
    502,
    `expected a forge read failure, got ${JSON.stringify(s.answer)}`,
  );
  const body = s.answer?.body as { error?: string } | null;
  assert.equal(body?.error, "forge read failed");
});

Then(
  "the console logs the failed task read without the error class prefix",
  async (ctx: Context) => {
    const s = state(ctx);
    const logs = s.errorLogs ?? [];
    const line = logs.find((entry) =>
      entry.startsWith("relay: console task failed: ")
    );
    assert.ok(
      line,
      `expected a failed task log line, got ${JSON.stringify(logs)}`,
    );
    await ctx.expect(line).toMatchSnapshot("failed read log");
    assert.ok(
      line.includes("get MR !55: 500 "),
      `expected the forge failure after the label, got: ${line}`,
    );
    assert.ok(
      !line.includes("GitLabRequestError:") && !line.includes("Error: "),
      `the log line must not carry the error class prefix: ${line}`,
    );
  },
);

type TaskViewShape = {
  conversation?: Array<{ username?: string; role?: string; agent?: boolean }>;
};

function noteBy(s: ConsoleState, username: string) {
  assert.equal(
    s.answer?.status,
    200,
    `expected a task answer, got ${JSON.stringify(s.answer)}`,
  );
  const body = s.answer?.body as { task?: TaskViewShape } | null;
  const entry = body?.task?.conversation?.find((e) => e.username === username);
  assert.ok(entry, `no conversation entry by ${username} in ${JSON.stringify(body)}`);
  return entry;
}

Then(
  "the console marks the note by {string} as an agent's",
  (ctx: Context, username: string) => {
    const entry = noteBy(state(ctx), username);
    assert.equal(
      entry.agent,
      true,
      `expected the console to mark ${username}'s note as an agent's`,
    );
  },
);

Then(
  "the console leaves the note by {string} as a person's",
  (ctx: Context, username: string) => {
    const entry = noteBy(state(ctx), username);
    assert.equal(
      entry.agent,
      false,
      `expected the console to leave ${username}'s note as a person's`,
    );
  },
);

Then(
  "the console shows no role for the note by {string}",
  (ctx: Context, username: string) => {
    const entry = noteBy(state(ctx), username);
    assert.equal(
      entry.role,
      "",
      `expected the console to show no role for ${username}, got ${
        JSON.stringify(entry.role)
      }`,
    );
  },
);

Then(
  "the console shows the role {string} for the note by {string}",
  (ctx: Context, role: string, username: string) => {
    const entry = noteBy(state(ctx), username);
    assert.equal(
      entry.role,
      role,
      `expected the console to show role ${role} for ${username}, got ${
        JSON.stringify(entry.role)
      }`,
    );
  },
);

Then("the console's task answer is recorded", async (ctx: Context) => {
  await ctx.expect(state(ctx).answer).toMatchSnapshot("task answer");
});
