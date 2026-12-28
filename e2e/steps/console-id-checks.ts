/**
 * Steps for the console API's positive-id checks.
 *
 * The console handler from this checkout runs on a loopback port over a memory
 * session store, with recording forge calls. A task, comment, action, diff or
 * spec request with a zero, negative or non-numeric id must be refused before
 * the forge is ever asked.
 */
import { After, Given, Then, When, type Context } from "@slopkit/hunt";
import assert from "node:assert/strict";
import { listen } from "../support.ts";
import { createConsoleHandler, type ConsoleDeps } from "../../relay/console/app.ts";
import {
  createMemorySessionStore,
  type SessionStore,
} from "../../relay/console/sessions.ts";

type Answer = { status: number; body: unknown };

type ConsoleIdState = {
  servers: Array<{ close: () => Promise<void> }>;
  consoleUrl?: string;
  cookie?: string;
  answers?: Record<string, Answer>;
  calls?: {
    tasks: number;
    comments: number;
    actions: number;
    diffs: number;
    specs: number[];
  };
};

function state(ctx: Context): ConsoleIdState {
  return ctx.state as unknown as ConsoleIdState;
}

After(async (ctx: Context) => {
  const current = ctx.state as unknown as Partial<ConsoleIdState>;
  for (const server of current.servers ?? []) await server.close();
});

Given("a console signed in on a project", async (ctx: Context) => {
  const calls = { tasks: 0, comments: 0, actions: 0, diffs: 0, specs: [] as number[] };
  const s: ConsoleIdState = { servers: [], calls };
  ctx.state = s as unknown as Record<string, unknown>;
  const store: SessionStore = createMemorySessionStore();
  const env: NodeJS.ProcessEnv = {
    KIT_CONSOLE_SECRET: "a-scenario-secret-that-is-long-enough",
    RELAY_PUBLIC_ORIGIN: "https://relay.console.test",
  };
  const deps: ConsoleDeps = {
    env,
    store,
    oauth: null,
    collect: async () => ({ projects: [], items: [] }) as never,
    collectSpecs: async ({ projectId }) => {
      calls.specs.push(projectId);
      return [];
    },
    collectTask: async () => {
      calls.tasks += 1;
      return { iid: 0, conversation: [] } as never;
    },
    postComment: async () => {
      calls.comments += 1;
      return { id: 1 };
    },
    actOnTask: async () => {
      calls.actions += 1;
      return { status: 204, ok: true } as never;
    },
    taskDiff: async () => {
      calls.diffs += 1;
      return [];
    },
    debugPage: () => "",
    stateJson: async () => ({}),
    runtimeUrl: "https://runtime.example",
    publicOrigin: "https://relay.console.test",
  };
  const session = await store.create({
    userId: 7,
    username: "wsosnowski",
    accessToken: "scenario-token",
    accessExpiresAt: Date.now() + 60_000,
  });
  s.cookie = `kit_console=${session.id}`;
  const handleConsole = createConsoleHandler(deps);
  const relay = await listen(async (req, res) => {
    const url = new URL(req.url ?? "/", "http://relay.console.test");
    if (!(await handleConsole(req, res, url))) {
      res.writeHead(404, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "not found" }));
    }
  });
  s.servers = [relay];
  s.consoleUrl = relay.url;
});

async function ask(
  s: ConsoleIdState,
  method: string,
  path: string,
  body?: unknown,
): Promise<Answer> {
  const res = await fetch(`${String(s.consoleUrl)}${path}`, {
    method,
    headers: {
      cookie: String(s.cookie),
      origin: "https://relay.console.test",
      ...(body !== undefined ? { "content-type": "application/json" } : {}),
    },
    ...(body !== undefined ? { body: JSON.stringify(body) } : {}),
  });
  const parsed = await res.json().catch(() => null) as unknown;
  return { status: res.status, body: parsed };
}

When(
  "the owner asks for a task with a non-positive project id or iid",
  async (ctx: Context) => {
    const s = state(ctx);
    s.answers = {
      taskZeroProject: await ask(s, "GET", "/api/task?projectId=0&iid=55"),
      taskNegativeProject: await ask(s, "GET", "/api/task?projectId=-4&iid=55"),
      taskWordProject: await ask(s, "GET", "/api/task?projectId=abc&iid=55"),
      taskZeroIid: await ask(s, "GET", "/api/task?projectId=8&iid=0"),
      taskNegativeIid: await ask(s, "GET", "/api/task?projectId=8&iid=-2"),
    };
  },
);

Then(
  "the console refuses each task read saying the id is required",
  (ctx: Context) => {
    const answers = state(ctx).answers!;
    for (const key of ["taskZeroProject", "taskNegativeProject", "taskWordProject"]) {
      assert.deepEqual(
        answers[key],
        { status: 400, body: { error: "projectId is required" } },
        key,
      );
    }
    for (const key of ["taskZeroIid", "taskNegativeIid"]) {
      assert.deepEqual(
        answers[key],
        { status: 400, body: { error: "iid is required" } },
        key,
      );
    }
  },
);

Then("the console never reads a forge task", (ctx: Context) => {
  assert.equal(state(ctx).calls!.tasks, 0);
});

When(
  "the owner asks for a task diff with a non-positive id",
  async (ctx: Context) => {
    const s = state(ctx);
    s.answers = {
      diffZeroProject: await ask(s, "GET", "/api/task/diff?projectId=0&iid=55"),
      diffNegativeIid: await ask(s, "GET", "/api/task/diff?projectId=8&iid=-1"),
    };
  },
);

Then(
  "the console refuses each task diff saying both ids are required",
  (ctx: Context) => {
    const s = state(ctx);
    for (const key of ["diffZeroProject", "diffNegativeIid"]) {
      assert.deepEqual(
        s.answers![key],
        { status: 400, body: { error: "projectId and iid are required" } },
        key,
      );
    }
    assert.equal(s.calls!.diffs, 0);
  },
);

When(
  "the owner posts a task comment and a task action with a non-positive id",
  async (ctx: Context) => {
    const s = state(ctx);
    s.answers = {
      commentZeroProject: await ask(s, "POST", "/api/task/comment", {
        projectId: 0,
        iid: 55,
        body: "hello",
      }),
      commentZeroIid: await ask(s, "POST", "/api/task/comment", {
        projectId: 8,
        iid: 0,
        body: "hello",
      }),
      actionNegativeProject: await ask(s, "POST", "/api/task/action", {
        projectId: -1,
        iid: 55,
        action: "merge",
      }),
      actionNegativeIid: await ask(s, "POST", "/api/task/action", {
        projectId: 8,
        iid: -2,
        action: "merge",
      }),
    };
  },
);

Then(
  "the console refuses the comment and the action saying the id is required",
  (ctx: Context) => {
    const answers = state(ctx).answers!;
    assert.deepEqual(answers.commentZeroProject, {
      status: 400,
      body: { error: "projectId is required" },
    });
    assert.deepEqual(answers.commentZeroIid, {
      status: 400,
      body: { error: "iid is required" },
    });
    assert.deepEqual(answers.actionNegativeProject, {
      status: 400,
      body: { error: "projectId is required" },
    });
    assert.deepEqual(answers.actionNegativeIid, {
      status: 400,
      body: { error: "iid is required" },
    });
  },
);

Then("the console never posts or acts on the forge", (ctx: Context) => {
  assert.equal(state(ctx).calls!.comments, 0);
  assert.equal(state(ctx).calls!.actions, 0);
});

When(
  "the owner asks for specs of projects {string} and of a zero single project",
  async (ctx: Context, projectIds: string) => {
    const s = state(ctx);
    s.answers = {
      specs: await ask(
        s,
        "GET",
        `/api/specs?projectIds=${encodeURIComponent(projectIds)}`,
      ),
      specsZero: await ask(s, "GET", "/api/specs?projectId=0"),
    };
  },
);

Then(
  "the console lists specs for project {int} only and refuses the zero selection",
  (ctx: Context, projectId: number) => {
    const s = state(ctx);
    assert.deepEqual(s.answers!.specs, {
      status: 200,
      body: { projectId, specs: [] },
    });
    assert.deepEqual(s.calls!.specs, [projectId]);
    assert.deepEqual(s.answers!.specsZero, {
      status: 400,
      body: { error: "projectId or projectIds is required" },
    });
  },
);
