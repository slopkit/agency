import { describe, expect, it, vi } from "vitest";
import type { RuntimeSession } from "@slopkit/runtime-client";
import {
  agencyImageRef,
  defaultConversationId,
  startOperatorSession,
  dispatchAgentWork,
  resolveCloneFromEnv,
  type CreateSessionInputWithEnv,
  type RuntimeApi,
} from "./dispatch.ts";
import { abandonWaitingWakes, resetWakeWaits } from "./runtime-wait.ts";
import { resetFailureNotes } from "./wake-silence.ts";
import { mentionConversationKey } from "../src/runtime/session.ts";
import type { AgentWork } from "../src/relay/types.ts";
import { decidePreflight } from "../src/agent-ci/preflight.ts";
import {
  WAKE_EXPECTS_REPLY_KEY,
  WAKE_ORIGIN_KEY,
  wakeExpectsReply,
} from "../src/relay/wake-delivery.ts";
import type {
  WakeMarkerOutcome,
  WakeMarkerPlan,
} from "../src/relay/wake-markers.ts";

/** A recorded ❌ cast, so a test can read the plan the relay built. */
function markerRecorder() {
  return vi.fn(
    async (_plan: WakeMarkerPlan): Promise<WakeMarkerOutcome> => "cast",
  );
}

function session(
  partial: Partial<RuntimeSession> & Pick<RuntimeSession, "id" | "name">,
): RuntimeSession {
  return {
    agent: "repo.slopkit.dev/agency-developer:latest",
    status: "running",
    ...partial,
  };
}

/**
 * Run `fn` with exactly `vars` applied to `process.env`, restoring every prior
 * value afterwards. A key mapped to `undefined` is deleted (the "absent" case);
 * a key omitted from the map is left untouched.
 */
async function withEnv<T>(
  vars: Record<string, string | undefined>,
  fn: () => Promise<T>,
): Promise<T> {
  const saved = new Map<string, string | undefined>();
  for (const [key, value] of Object.entries(vars)) {
    saved.set(key, process.env[key]);
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
  try {
    return await fn();
  } finally {
    for (const [key, value] of saved) {
      if (value === undefined) delete process.env[key];
      else process.env[key] = value;
    }
  }
}

function mockClient(existing: RuntimeSession[] = []): {
  client: RuntimeApi;
  getByName: string[];
  created: CreateSessionInputWithEnv[];
  prompted: Array<{ id: string; prompt: string }>;
  triggered: Array<import("./dispatch.ts").TriggerInput>;
  deleted: string[];
  resumed: string[];
  listCalls: number;
} {
  const byName = new Map(
    existing.filter((s) => s.name).map((s) => [s.name as string, s]),
  );
  const getByName: string[] = [];
  const created: CreateSessionInputWithEnv[] = [];
  const prompted: Array<{ id: string; prompt: string }> = [];
  const triggered: Array<import("./dispatch.ts").TriggerInput> = [];
  const deleted: string[] = [];
  const resumed: string[] = [];
  const counters = { listCalls: 0 };

  const client = {
    async getByName(name: string) {
      getByName.push(name);
      return byName.get(name) ?? null;
    },
    async list() {
      counters.listCalls += 1;
      return [...byName.values()];
    },
    async create(input: CreateSessionInputWithEnv) {
      created.push(input);
      const next = session({
        id: `sess-${created.length}`,
        name: input.name,
        agent: input.agent,
        status: "running",
      });
      if (input.name) byName.set(input.name, next);
      return next;
    },
    async prompt(s: RuntimeSession, prompt: string) {
      prompted.push({ id: s.id, prompt });
    },
    async resume(id: string) {
      resumed.push(id);
      const found = [...byName.values()].find((s) => s.id === id);
      if (!found) throw new Error(`resume ${id}: not found`);
      const next = { ...found, status: "idle" };
      if (next.name) byName.set(next.name, next);
      return next;
    },
    async trigger(input: import("./dispatch.ts").TriggerInput) {
      triggered.push(input);
      return { ok: true, status: 202, session: input.sessionName };
    },
    async delete(id: string) {
      deleted.push(id);
      for (const [name, s] of byName) {
        if (s.id === id || name === id) byName.delete(name);
      }
    },
  } as RuntimeApi;

  return {
    client,
    getByName,
    created,
    prompted,
    triggered,
    deleted,
    resumed,
    get listCalls() {
      return counters.listCalls;
    },
  };
}

const work: AgentWork = {
  projectId: "42",
  mrIid: 3,
  mrId: 1001,
  role: "developer",
  message: "please deepen auth",
  reason: "human_note",
  mode: "agent",
};

const stewardWork: AgentWork = {
  projectId: "99",
  mrIid: 7,
  mrId: 900,
  role: "steward",
  message: "@bot-steward please sweep",
  reason: "human_note",
  mode: "agent",
};

const operatorWork: AgentWork = {
  projectId: "102",
  projectPath: "slopkit/agency",
  mrIid: 47,
  mrId: 4711,
  role: "operator",
  message: "@bot-operator have a look at this MR",
  reason: "human_note",
  mode: "agent",
  noteId: 61,
  noteBody: "@bot-operator have a look at this MR",
  author: "alice",
  mrTitle: "Add auth",
  mrUrl: "https://gitlab.example/slopkit/agency/-/merge_requests/47",
};

describe("wake delivery markers", () => {
  it("marks a human-note wake as reply-expecting", () => {
    expect(wakeExpectsReply({ role: "developer", mode: "agent" })).toBe(true);
    expect(wakeExpectsReply({ role: "developer" })).toBe(true);
  });

  it("does not expect a reply from the fan-out modes or a wipe", () => {
    expect(wakeExpectsReply({ role: "scaffolder", mode: "split" })).toBe(false);
    expect(wakeExpectsReply({ role: "scaffolder", mode: "epic-split" })).toBe(false);
    expect(wakeExpectsReply({ role: "wipe", mode: "wipe" })).toBe(false);
  });

  it("expects a reply from the documenter, which now works on its own MR", () => {
    expect(wakeExpectsReply({ role: "documenter", mode: "agent" })).toBe(true);
  });

  it("does not expect a reply from the conversation-scoped mentions", () => {
    expect(wakeExpectsReply({ role: "steward", mode: "agent" })).toBe(false);
    expect(wakeExpectsReply({ role: "operator", mode: "agent" })).toBe(false);
  });
});

describe("agencyImageRef", () => {
  it("maps roles onto repo.slopkit.dev images", () => {
    expect(agencyImageRef("planner")).toBe(
      "repo.slopkit.dev/agency-planner:latest",
    );
  });
});

describe("dispatchAgentWork", () => {
  it("skips without calling Rig when preflight says skip", async () => {
    const mock = mockClient();
    const preflight = vi.fn(async () => ({
      skip: true as const,
      reason: "already succeeded",
    }));
    const result = await dispatchAgentWork(work, {
      client: mock.client,
      preflight,
    });
    expect(result).toEqual({ id: "skip", action: "skip" });
    expect(preflight).toHaveBeenCalledOnce();
    expect(mock.getByName).toEqual([]);
    expect(mock.created).toEqual([]);
    expect(mock.prompted).toEqual([]);
    expect(mock.listCalls).toBe(0);
  });

  it("lets a pipeline-result wake reach the runtime past the posted-latch", async () => {
    const mock = mockClient();
    const documenterWork: AgentWork = {
      ...work,
      role: "documenter",
      message: "MR !3 pipeline failed. Fix it, push, and wait.",
      reason: "ci_failed",
      pipelineResult: true,
    };
    const result = await dispatchAgentWork(documenterWork, {
      client: mock.client,
      resolveClone: async () => ({
        cloneUrl: "https://gitlab.example/g/p.git",
        branch: "docs/relay-table",
      }),
      preflight: async (w) =>
        decidePreflight({
          role: w.role,
          mr: {
            title: "docs: relay table",
            labels: ["kit::docs", "status::approved"],
            description: "",
          },
          notes: [{
            id: 1,
            body: "Merging once its pipeline is green.",
            createdAt: "2026-11-19T06:36:42Z",
            author: "bot-documenter",
          }],
          commits: [],
          baseMessage: w.message,
          labelEvents: [],
          pipelineResult: w.pipelineResult,
        }),
    });
    expect(result.action).toBe("trigger");
    const message = String(mock.triggered[0]?.payload.message);
    expect(message).toContain("docs: relay table");
    expect(message).toContain("A pipeline result arrived since then");
  });

  it("keeps the latch for a note wake with the same history", async () => {
    const mock = mockClient();
    const result = await dispatchAgentWork(
      { ...work, role: "documenter", reason: "human_note" },
      {
        client: mock.client,
        resolveClone: async () => ({
          cloneUrl: "https://gitlab.example/g/p.git",
          branch: "docs/relay-table",
        }),
        preflight: async (w) =>
          decidePreflight({
            role: w.role,
            mr: {
              title: "docs: relay table",
              labels: ["kit::docs", "status::approved"],
              description: "",
            },
            notes: [{
              id: 1,
              body: "Merging once its pipeline is green.",
              createdAt: "2026-11-19T06:36:42Z",
              author: "bot-documenter",
            }],
            commits: [],
            baseMessage: w.message,
            labelEvents: [],
          }),
      },
    );
    expect(result).toEqual({ id: "skip", action: "skip" });
    expect(mock.triggered).toEqual([]);
    expect(mock.prompted).toEqual([]);
  });

  it("names the explicit request that unlocked the preflight latch", async () => {
    const lines: string[] = [];
    const spy = vi.spyOn(console, "log").mockImplementation((...args: unknown[]) => {
      lines.push(args.map(String).join(" "));
    });
    try {
      for (
        const [extra, expected] of [
          [{ redrive: { statusLabel: "status::ready", clockAt: null } }, "nightly_redrive"],
          [{ dependencyWake: { kind: "closed", blockerIid: 12 } }, "dependency_closed"],
          [{ dependencyWake: { kind: "merged", blockerIid: 12 } }, "dependency_merged"],
          [{ requestedByOperator: true }, "operator_mention"],
          [{ pipelineResult: true }, "pipeline_result"],
          [{}, "none"],
        ] as const
      ) {
        const mock = mockClient();
        await dispatchAgentWork({ ...work, ...extra }, {
          client: mock.client,
          preflight: async () => ({
            skip: false as const,
            message: work.message,
            priorSuccessAt: "2026-01-02T10:00:00Z",
          }),
        });
        expect(lines.some((line) => line.includes(`unlockedBy=${expected}`)))
          .toBe(true);
      }
    } finally {
      spy.mockRestore();
    }
  });

  it("triggers a session upsert when none exists", async () => {
    const mock = mockClient();
    const result = await dispatchAgentWork(work, {
      client: mock.client,
      resolveClone: async () => ({
        cloneUrl: "https://gitlab.example/g/p.git",
        branch: "feature/x",
      }),
    });
    expect(result.action).toBe("trigger");
    expect(mock.triggered).toHaveLength(1);
    expect(mock.triggered[0]).toMatchObject({
      agent: "agency-developer",
      sessionName: "agency-42-3-developer",
      workdirClone: "https://gitlab.example/g/p.git",
      workdirRef: "feature/x",
    });
    // The developer diffs against the target and merges it in a conflict,
    // so it clones the full history.
    expect(mock.triggered[0]).toHaveProperty("workdirDepth", "0");
    expect(mock.triggered[0]?.payload).toMatchObject({
      conversationId: "kit-mr-1001-developer",
      projectId: "42",
      mrIid: 3,
      role: "developer",
      mode: "agent",
      message: "please deepen auth",
    });
    expect(mock.created).toEqual([]);
    expect(mock.prompted).toEqual([]);
  });

  it("clones a janitor workdir with full history", async () => {
    const mock = mockClient();
    await dispatchAgentWork({ ...work, role: "janitor" }, {
      client: mock.client,
      resolveClone: async () => ({
        cloneUrl: "https://gitlab.example/g/p.git",
        branch: "main",
      }),
    });
    expect(mock.triggered[0]).toMatchObject({
      agent: "agency-janitor",
      workdirClone: "https://gitlab.example/g/p.git",
      workdirRef: "main",
      workdirDepth: "0",
    });
  });

  it("passes the role PAT as session env on the trigger", async () => {
    const saved = process.env.KIT_TOKEN_DEVELOPER;
    process.env.KIT_TOKEN_DEVELOPER = "dev-pat";
    try {
      const mock = mockClient();
      await dispatchAgentWork(work, { client: mock.client });
      expect(mock.triggered[0]?.env).toMatchObject({ GITLAB_TOKEN: "dev-pat" });
      expect(mock.triggered[0]?.env?.GITLAB_HOST).toBeTruthy();
    } finally {
      if (saved === undefined) delete process.env.KIT_TOKEN_DEVELOPER;
      else process.env.KIT_TOKEN_DEVELOPER = saved;
    }
  });

  it("sends no env for a role with no PAT, even with a group and another PAT", async () => {
    await withEnv(
      {
        KIT_TOKEN_DEVELOPER: undefined,
        KIT_TOKEN_REVIEWER: "reviewer-pat",
        KIT_MEMORY_GROUP: "slopkit",
        CI_PROJECT_NAMESPACE: undefined,
        CI_PROJECT_PATH: undefined,
        GITLAB_HOST: "gitlab.example",
      },
      async () => {
        const mock = mockClient();
        await dispatchAgentWork(work, { client: mock.client });
        expect(mock.triggered).toHaveLength(1);
        // No env payload at all: a session without its own PAT must not pick up
        // the group, the host, or a different role's token.
        expect(mock.triggered[0]?.env).toBeUndefined();
      },
    );
  });

  it("puts a listed webhook project's MR role on the tiered memory", async () => {
    await withEnv(
      {
        KIT_TOKEN_DEVELOPER: "dev-pat",
        KIT_MEMORY_GROUP: undefined,
        CI_PROJECT_NAMESPACE: undefined,
        CI_PROJECT_PATH: undefined,
        KIT_MEMORY_LAYER_GROUPS: "slopkit",
        KIT_MEMORY_TIERED_PROJECTS: "slopkit/agency",
      },
      async () => {
        const mock = mockClient();
        await dispatchAgentWork(
          { ...work, projectPath: "slopkit/agency" },
          { client: mock.client },
        );
        expect(mock.triggered[0]?.env).toMatchObject({
          KIT_MEMORY_BACKEND: "layer",
          KIT_MEMORY_SYSTEM: "tiered",
        });
        const other = mockClient();
        await dispatchAgentWork(
          { ...work, projectPath: "slopkit/child-app" },
          { client: other.client },
        );
        expect(other.triggered[0]?.env).toMatchObject({ KIT_MEMORY_BACKEND: "layer" });
        expect(other.triggered[0]?.env).not.toHaveProperty("KIT_MEMORY_SYSTEM");
      },
    );
  });

  it("puts projectPath on the trigger payload for memory group", async () => {
    const mock = mockClient();
    await dispatchAgentWork(
      { ...work, projectPath: "slopkit/child-app" },
      { client: mock.client },
    );
    expect(mock.triggered[0]?.payload).toMatchObject({
      projectPath: "slopkit/child-app",
    });
  });

  it("delivers a chat-shaped payload with the wake markers per mode", async () => {
    // The prompt key is `message` and the turn is a user turn by construction
    // (`agent.dispatch()` in the warm Flue service): the prompt template is
    // `{{{payload.message}}}` and the whole payload deep-merges into
    // `context.json`. A key the runtime ignored would be a silent no-op, so
    // every mode's delivered payload is pinned here.
    const cases: Array<{
      label: string;
      work: AgentWork;
      origin: string;
      expectsReply: boolean;
    }> = [
      {
        label: "human note",
        work: { ...work, mode: "agent" },
        origin: "agent",
        expectsReply: true,
      },
      {
        label: "label transition",
        work: { ...work, reason: "label_transition", mode: "agent" },
        origin: "agent",
        expectsReply: true,
      },
      {
        label: "merge-time split",
        work: { ...work, role: "scaffolder", mode: "split" },
        origin: "split",
        expectsReply: false,
      },
      {
        label: "merge-time epic split",
        work: { ...work, role: "scaffolder", mode: "epic-split" },
        origin: "epic-split",
        expectsReply: false,
      },
      {
        label: "documenter in-MR run",
        work: { ...work, role: "documenter" },
        origin: "agent",
        expectsReply: true,
      },
    ];
    for (const testCase of cases) {
      const mock = mockClient();
      await dispatchAgentWork(testCase.work, { client: mock.client });
      const payload = mock.triggered[0]?.payload;
      expect(payload, testCase.label).toMatchObject({
        message: testCase.work.message,
        [WAKE_ORIGIN_KEY]: testCase.origin,
        [WAKE_EXPECTS_REPLY_KEY]: testCase.expectsReply,
      });
      // The turn the runtime renders is the human-facing text, never a marker.
      expect(typeof payload?.message, testCase.label).toBe("string");
      expect(String(payload?.message), testCase.label).not.toContain(
        WAKE_ORIGIN_KEY,
      );
      // Always present so a deep merge clears it: these wakes carried no
      // comment, so the marker targets the MR rather than a stale mention.
      expect(payload?.noteId, testCase.label).toBeNull();
    }
  });

  it("carries the wake's note id when a comment carried it", async () => {
    const mock = mockClient();
    await dispatchAgentWork({ ...work, noteId: 9001 }, { client: mock.client });
    expect(mock.triggered[0]?.payload).toMatchObject({ noteId: 9001 });
  });

  it("triggers an existing running session", async () => {
    const existing = session({
      id: "sess-live",
      name: "agency-42-3-developer",
      status: "running",
    });
    const mock = mockClient([existing]);
    const result = await dispatchAgentWork(work, { client: mock.client });
    expect(result).toEqual({ id: "agency-42-3-developer", action: "trigger" });
    expect(mock.triggered).toHaveLength(1);
    expect(mock.triggered[0]?.sessionName).toBe("agency-42-3-developer");
    expect(mock.created).toEqual([]);
    expect(mock.prompted).toEqual([]);
  });

  it("deletes and retriggers once when the trigger endpoint 409s", async () => {
    const existing = session({
      id: "sess-dead",
      name: "agency-42-3-developer",
      status: "stopped",
    });
    const mock = mockClient([existing]);
    let calls = 0;
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      calls += 1;
      return calls === 1
        ? { ok: false, status: 409 }
        : { ok: true, status: 202, session: input.sessionName };
    };
    const result = await dispatchAgentWork(work, { client: mock.client });
    expect(result.action).toBe("trigger");
    expect(mock.deleted).toEqual(["sess-dead"]);
    expect(mock.triggered).toHaveLength(2);
  });

  it("names the cleanup script, and deletes nothing, when a pinned name 403s", async () => {
    const existing = session({ id: "sess-old", name: "agency-42-3-developer" });
    const mock = mockClient([existing]);
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      return { ok: false, status: 403 };
    };
    const error = vi.spyOn(console, "error").mockImplementation(() => {});
    await expect(dispatchAgentWork(work, { client: mock.client })).rejects.toThrow(
      /403 name=agency-42-3-developer.*stale-agency-sessions/,
    );
    expect(mock.deleted).toEqual([]);
    expect(mock.triggered).toHaveLength(1);
    error.mockRestore();
  });

  it("retries the trigger on transient 5xx (Cloudflare 524) and lands", async () => {
    const mock = mockClient();
    let calls = 0;
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      calls += 1;
      return calls < 3
        ? { ok: false, status: 524 }
        : { ok: true, status: 202, session: input.sessionName };
    };
    const result = await dispatchAgentWork(work, {
      client: mock.client,
      sleep: async () => {},
    });
    expect(result.action).toBe("trigger");
    expect(mock.triggered).toHaveLength(3);
  });

  it("gives up after the transient retry budget", async () => {
    const mock = mockClient();
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      return { ok: false, status: 524 };
    };
    await expect(
      dispatchAgentWork(work, { client: mock.client, sleep: async () => {} }),
    ).rejects.toThrow(/trigger failed .* status=524/);
    expect(mock.triggered).toHaveLength(3);
  });

  it("waits out a runtime rollout and delivers the wake without a note", async () => {
    const mock = mockClient();
    const answers = [503, 503, 521, 503, 503];
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      const status = answers.shift();
      return status
        ? { ok: false, status }
        : { ok: true, status: 200, session: input.sessionName };
    };
    const slept: number[] = [];
    const notifyFailure = vi.fn(async () => {});
    const castMarker = markerRecorder();
    const result = await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      castMarker,
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    expect(result.action).toBe("trigger");
    expect(mock.triggered).toHaveLength(6);
    // A rollout takes one to two minutes; the shortest wait must cover it.
    expect(slept.reduce((sum, ms) => sum + ms, 0)).toBeGreaterThan(180_000);
    expect(notifyFailure).not.toHaveBeenCalled();
    expect(castMarker).not.toHaveBeenCalled();
  });

  it("keeps one wait budget when other errors interrupt the outage", async () => {
    const mock = mockClient();
    const answers = [503, 503, 503, 503, 503, 500, 503];
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      return { ok: false, status: answers.shift() ?? 503 };
    };
    await expect(
      dispatchAgentWork(work, { client: mock.client, sleep: async () => {} }),
    ).rejects.toThrow(/tried 7 times/);
    expect(mock.triggered).toHaveLength(7);
  });

  it("does not read an earlier turn's output during the wait as the reply", async () => {
    resetFailureNotes();
    const mock = mockClient();
    const answers = [503, 503];
    mock.client.trigger = async (input) => {
      const status = answers.shift();
      return status
        ? { ok: false, status }
        : { ok: true, status: 200, session: input.sessionName };
    };
    const start = Date.parse("2026-12-27T12:00:00Z");
    let clock = start;
    const windows: string[] = [];
    const tasks: Array<() => Promise<void>> = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      now: () => clock,
      sleep: async (ms) => {
        clock += ms;
      },
      notifyFailure: async () => {},
      castMarker: markerRecorder(),
      silentWakeWindowMs: 0,
      scheduleRecover: (task) => {
        tasks.push(task);
      },
      transcripts: {
        streamEntriesSince: async (_path, sinceIso) => {
          windows.push(sinceIso);
          return 1;
        },
      },
    });
    const sentAt = clock;
    await Promise.all(tasks.map((task) => task()));
    expect(sentAt).toBeGreaterThan(start);
    expect(windows).toEqual([new Date(sentAt).toISOString()]);
  });

  it("names the forge, not the runtime, when the relay stops during a clone read", async () => {
    resetWakeWaits();
    const mock = mockClient();
    const outcome = dispatchAgentWork(work, {
      client: mock.client,
      castMarker: markerRecorder(),
      resolveClone: async () => {
        // Runs once the failed read is asleep before its next try.
        setTimeout(abandonWaitingWakes, 0);
        throw new Error("resolveJobClone project: 502");
      },
    }).catch((error: Error) => error.message);
    expect(await outcome).toBe(
      "resolveJobClone project: 502; the relay restarted before it could try again",
    );
    resetWakeWaits();
  });

  it("sends the wake again when no server answered at all", async () => {
    const mock = mockClient();
    let calls = 0;
    mock.client.trigger = async (input) => {
      calls += 1;
      if (calls === 1) {
        throw new TypeError("fetch failed", {
          cause: Object.assign(new Error("refused"), { code: "ECONNREFUSED" }),
        });
      }
      return { ok: true, status: 200, session: input.sessionName };
    };
    await dispatchAgentWork(work, { client: mock.client, sleep: async () => {} });
    expect(calls).toBe(2);
  });

  it("notes a runtime that never came back once, with how often it tried", async () => {
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      return { ok: false, status: 503 };
    };
    const notes: string[] = [];
    await expect(
      dispatchAgentWork(work, {
        client: mock.client,
        sleep: async () => {},
        castMarker: markerRecorder(),
        notifyFailure: async ({ message }) => {
          notes.push(message);
        },
      }),
    ).rejects.toThrow(/status=503/);
    expect(mock.triggered).toHaveLength(6);
    expect(notes).toEqual([
      "Dispatch to developer failed: trigger failed name=agency-42-3-developer " +
        "status=503 (runtime unreachable, tried 6 times)",
    ]);
  });

  it("waits for the runtime after the 409 delete as well", async () => {
    const mock = mockClient([
      session({ id: "sess-dead", name: "agency-42-3-developer", status: "stopped" }),
    ]);
    const answers = [409, 503, 503];
    mock.client.trigger = async (input) => {
      mock.triggered.push(input);
      const status = answers.shift();
      return status
        ? { ok: false, status }
        : { ok: true, status: 200, session: input.sessionName };
    };
    await dispatchAgentWork(work, { client: mock.client, sleep: async () => {} });
    expect(mock.deleted).toEqual(["sess-dead"]);
    expect(mock.triggered).toHaveLength(4);
  });

  it("reads the clone again when the forge stops answering", async () => {
    const mock = mockClient();
    let reads = 0;
    await dispatchAgentWork(work, {
      client: mock.client,
      sleep: async () => {},
      resolveClone: async () => {
        reads += 1;
        if (reads === 1) {
          throw new DOMException("The operation was aborted due to timeout", "TimeoutError");
        }
        return { cloneUrl: "https://gitlab.example/a/b.git", branch: "feat" };
      },
    });
    expect(reads).toBe(2);
    expect(mock.triggered[0]?.workdirRef).toBe("feat");
  });

  it("never repeats an operator prompt an outage cut off", async () => {
    const mock = mockClient([
      session({ id: "sess-op", name: "agency-operator-102-47", status: "idle" }),
    ]);
    mock.client.getByName = async (name) =>
      session({ id: "sess-op", name, status: "idle" });
    let prompts = 0;
    mock.client.prompt = async () => {
      prompts += 1;
      throw Object.assign(new Error("session/prompt failed: 503"), { status: 503 });
    };
    await expect(
      dispatchAgentWork(operatorWork, {
        client: mock.client,
        mintControlToken: async () => undefined,
        refreshControlToken: async () => undefined,
        sleep: async () => {},
      }),
    ).rejects.toThrow(/503/);
    expect(prompts).toBe(1);
  });

  it("waits out a rollout for an operator mention", async () => {
    const mock = mockClient();
    const lookup = mock.client.getByName;
    let calls = 0;
    mock.client.getByName = async (name) => {
      calls += 1;
      if (calls === 1) {
        throw Object.assign(new Error("GET session failed: 503"), { status: 503 });
      }
      return await lookup(name);
    };
    const result = await dispatchAgentWork(operatorWork, {
      client: mock.client,
      mintControlToken: async () => undefined,
      sleep: async () => {},
    });
    expect(result.action).toBe("create");
    expect(mock.created).toHaveLength(1);
  });

  it("does not run preflight for split / epic-split", async () => {
    const mock = mockClient();
    const preflight = vi.fn(async () => {
      throw new Error("preflight must not run for split");
    });
    await dispatchAgentWork(
      { ...work, role: "scaffolder", mode: "split", message: "split now" },
      { client: mock.client, preflight },
    );
    expect(preflight).not.toHaveBeenCalled();
    expect(mock.triggered).toHaveLength(1);
    expect(mock.triggered[0]?.agent).toBe("agency-scaffolder");
  });

  it("routes a steward mention to the shared day session", async () => {
    const saved = {
      date: process.env.KIT_STEWARD_DATE,
      repoUrl: process.env.KIT_AGENCY_REPO_URL,
      projectId: process.env.KIT_AGENCY_PROJECT_ID,
      projectPath: process.env.KIT_AGENCY_PROJECT_PATH,
    };
    process.env.KIT_STEWARD_DATE = "2026-10-03";
    process.env.KIT_AGENCY_REPO_URL =
      "https://gitlab.example/slopkit/agency.git";
    process.env.KIT_AGENCY_PROJECT_ID = "317";
    process.env.KIT_AGENCY_PROJECT_PATH = "slopkit/agency";
    try {
      const mock = mockClient();
      const preflight = vi.fn(async () => {
        throw new Error("preflight must not run for steward");
      });
      const result = await dispatchAgentWork(
        {
          projectId: "99",
          projectPath: "slopkit/child",
          mrIid: 7,
          mrId: 900,
          role: "steward",
          message: "@bot-steward please sweep",
          reason: "human_note",
          mode: "agent",
          noteId: 12,
          noteBody: "@bot-steward please sweep",
          author: "alice",
          mrTitle: "Add auth",
          mrUrl: "https://gitlab.example/slopkit/child/-/merge_requests/7",
        },
        { client: mock.client, preflight },
      );
      expect(preflight).not.toHaveBeenCalled();
      expect(result.action).toBe("create");
      expect(mock.created).toHaveLength(1);
      expect(mock.created[0]).toMatchObject({
        name: "agency-steward-2026-10-03",
        agent: "repo.slopkit.dev/agency-steward:latest",
        backend: "nix",
        workdir: {
          kind: "clone",
          url: "https://gitlab.example/slopkit/agency.git",
          ref: "main",
        },
      });
      expect(mock.created[0]?.work?.context).toMatchObject({
        conversationId: "kit-cron-steward-2026-10-03",
        projectId: "317",
        projectPath: "slopkit/agency",
        mentionProjectId: "99",
        mentionProjectPath: "slopkit/child",
        role: "steward",
        date: "2026-10-03",
        mode: "mention",
        mrIid: 7,
        mrId: 900,
        noteId: 12,
        noteBody: "@bot-steward please sweep",
        author: "alice",
        mrTitle: "Add auth",
        mrUrl: "https://gitlab.example/slopkit/child/-/merge_requests/7",
      });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        const envKey =
          key === "date"
            ? "KIT_STEWARD_DATE"
            : key === "repoUrl"
            ? "KIT_AGENCY_REPO_URL"
            : key === "projectId"
            ? "KIT_AGENCY_PROJECT_ID"
            : "KIT_AGENCY_PROJECT_PATH";
        if (value === undefined) delete process.env[envKey];
        else process.env[envKey] = value;
      }
    }
  });

  it("forwards steward create-time env (Brave key + steward PAT)", async () => {
    const saved = {
      KIT_STEWARD_DATE: process.env.KIT_STEWARD_DATE,
      KIT_TOKEN_STEWARD: process.env.KIT_TOKEN_STEWARD,
      BRAVE_API_KEY: process.env.BRAVE_API_KEY,
    };
    process.env.KIT_STEWARD_DATE = "2026-10-03";
    process.env.KIT_TOKEN_STEWARD = "steward-pat";
    process.env.BRAVE_API_KEY = "brave-x";
    try {
      const mock = mockClient();
      await dispatchAgentWork(
        {
          projectId: "99",
          projectPath: "slopkit/child",
          mrIid: 7,
          mrId: 900,
          role: "steward",
          message: "@bot-steward hi",
          reason: "human_note",
          mode: "agent",
        },
        { client: mock.client },
      );
      const env = (mock.created[0] as { env?: Record<string, string> }).env;
      expect(env).toMatchObject({
        GITLAB_TOKEN: "steward-pat",
        BRAVE_API_KEY: "brave-x",
      });
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        if (value === undefined) delete process.env[key];
        else process.env[key] = value;
      }
    }
  });

  it("adds MR context when prompting an existing steward day session", async () => {
    const saved = process.env.KIT_STEWARD_DATE;
    process.env.KIT_STEWARD_DATE = "2026-10-03";
    try {
      const existing = session({
        id: "steward-day",
        name: "agency-steward-2026-10-03",
        status: "running",
      });
      const mock = mockClient([existing]);
      const result = await dispatchAgentWork(
        {
          projectId: "99",
          projectPath: "slopkit/child",
          mrIid: 7,
          mrId: 900,
          role: "steward",
          message: "@bot-steward please sweep",
          reason: "human_note",
          mode: "agent",
          noteId: 12,
          noteBody: "@bot-steward please sweep",
          author: "alice",
          mrTitle: "Add auth",
          mrUrl: "https://gitlab.example/slopkit/child/-/merge_requests/7",
        },
        { client: mock.client },
      );
      expect(result).toEqual({ id: "steward-day", action: "prompt" });
      expect(mock.created).toEqual([]);
      expect(mock.prompted).toHaveLength(1);
      const prompt = mock.prompted[0]?.prompt ?? "";
      expect(prompt).toContain("!7");
      expect(prompt).toContain(
        "https://gitlab.example/slopkit/child/-/merge_requests/7",
      );
      expect(prompt).toContain("glab mr note -R slopkit/child 7");
      expect(prompt).toContain("@bot-steward please sweep");
    } finally {
      if (saved === undefined) delete process.env.KIT_STEWARD_DATE;
      else process.env.KIT_STEWARD_DATE = saved;
    }
  });

  it("routes an operator mention to the conversation-scoped session", async () => {
    const saved = {
      token: process.env.KIT_TOKEN_OPERATOR,
      memory: process.env.KIT_MEMORY_GROUP,
      host: process.env.GITLAB_HOST,
      repoUrl: process.env.KIT_OPERATOR_REPO_URL,
    };
    process.env.KIT_TOKEN_OPERATOR = "operator-pat";
    process.env.KIT_MEMORY_GROUP = "slopkit";
    delete process.env.GITLAB_HOST;
    // The clone URL assertion below is about the default; a runner (or a shell)
    // that overrides the knob must not decide the expected value.
    delete process.env.KIT_OPERATOR_REPO_URL;
    try {
      const mock = mockClient();
      const preflight = vi.fn(async () => {
        throw new Error("preflight must not run for the operator");
      });
      const resolveClone = vi.fn(async () => {
        throw new Error("resolveClone must not run for the operator");
      });
      const result = await dispatchAgentWork(operatorWork, {
        client: mock.client,
        preflight,
        resolveClone,
      });
      expect(preflight).not.toHaveBeenCalled();
      expect(resolveClone).not.toHaveBeenCalled();
      expect(mock.triggered).toEqual([]);
      expect(result.action).toBe("create");
      expect(mock.created).toHaveLength(1);
      expect(mock.created[0]).toMatchObject({
        name: "agency-operator-47-102",
        agent: "repo.slopkit.dev/agency-operator:latest",
        backend: "nix",
        workdir: {
          kind: "clone",
          url: "https://gitlab.techtailors.net/slopkit/chat-stack.git",
          ref: "main",
        },
        env: {
          GITLAB_TOKEN: "operator-pat",
          KIT_MEMORY_GROUP: "slopkit",
          GITLAB_HOST: "gitlab.techtailors.net",
        },
      });
      expect(mock.created[0]?.work?.context).toMatchObject({
        conversationId: "bot-operator-47-102",
        role: "operator",
        mode: "mention",
        mentionProjectId: "102",
        mentionProjectPath: "slopkit/agency",
        mrIid: 47,
        mrId: 4711,
        noteId: 61,
        author: "alice",
      });
      // The failure mode this task exists to prevent.
      for (const name of mock.getByName) {
        expect(name).not.toMatch(/^agency-102-47-operator$/);
      }
      expect(mock.created[0]?.name).not.toBe("agency-102-47-operator");
    } finally {
      for (const [key, value] of Object.entries(saved)) {
        const envKey = key === "token"
          ? "KIT_TOKEN_OPERATOR"
          : key === "memory"
          ? "KIT_MEMORY_GROUP"
          : key === "repoUrl"
          ? "KIT_OPERATOR_REPO_URL"
          : "GITLAB_HOST";
        if (value === undefined) delete process.env[envKey];
        else process.env[envKey] = value;
      }
    }
  });

  it("reaches the same session for two mentions on the same MR", async () => {
    const a = mockClient();
    const b = mockClient();
    await dispatchAgentWork(operatorWork, { client: a.client });
    await dispatchAgentWork(
      { ...operatorWork, noteId: 62 },
      { client: b.client },
    );
    expect(a.created[0]?.name).toBe("agency-operator-47-102");
    expect(b.created[0]?.name).toBe("agency-operator-47-102");
  });

  it("gives another MR another operator conversation", async () => {
    const mock = mockClient();
    await dispatchAgentWork(
      { ...operatorWork, projectId: "7", mrIid: 3 },
      { client: mock.client },
    );
    expect(mentionConversationKey(operatorWork)).toBe("47-102");
    expect(mock.created[0]?.name).toBe("agency-operator-3-7");
  });

  it("forwards a minted control token, never the admin token, for session_stop", async () => {
    await withEnv(
      {
        KIT_TOKEN_OPERATOR: "operator-pat",
        RIG_RUNTIME_URL: "https://rig-runtime.slopkit.dev",
        RIG_RUNTIME_TOKEN: "runtime-token",
        KIT_WEBHOOK_TOKEN: "hook-token",
      },
      async () => {
        const mock = mockClient();
        const minted: NodeJS.ProcessEnv[] = [];
        await dispatchAgentWork(operatorWork, {
          client: mock.client,
          mintControlToken: (env) => {
            minted.push(env);
            return Promise.resolve("control-token");
          },
        });
        expect(minted[0]?.RIG_RUNTIME_TOKEN).toBe("runtime-token");
        const env = mock.created[0]?.env ?? {};
        expect(env).toMatchObject({
          RIG_RUNTIME_URL: "https://rig-runtime.slopkit.dev",
          KIT_SESSION_CONTROL_TOKEN: "control-token",
        });
        expect(Object.values(env)).not.toContain("runtime-token");
        expect(Object.values(env)).not.toContain("hook-token");
      },
    );
  });

  it("mints the control token for the session by name, and refreshes it before prompting a running one", async () => {
    const mock = mockClient([
      session({ id: "op-1", name: "agency-operator-47-102", agent: "x", status: "running" }),
    ]);
    const order: string[] = [];
    const minted: string[] = [];
    await dispatchAgentWork(operatorWork, {
      client: { ...mock.client, prompt: async (s: RuntimeSession) => void order.push(`prompt:${s.id}`) },
      mintControlToken: (_env, name) => {
        minted.push(name);
        return Promise.resolve("control-token");
      },
      refreshControlToken: async (_env, s) => void order.push(`refresh:${s.id}:${s.name}`),
    });
    expect(minted).toEqual([]);
    expect(order).toEqual(["refresh:op-1:agency-operator-47-102", "prompt:op-1"]);
    // A new session gets its token at create, labelled with its name.
    const fresh = mockClient();
    await dispatchAgentWork(operatorWork, {
      client: fresh.client,
      mintControlToken: (_env, name) => {
        minted.push(name);
        return Promise.resolve("control-token");
      },
      refreshControlToken: async () => void order.push("refresh:unexpected"),
    });
    expect(minted).toEqual(["agency-operator-47-102"]);
    expect(order).toHaveLength(2);
  });

  it("forwards KIT_SESSION_NAME so self-refusal and subscriptions can identify the session", async () => {
    await withEnv(
      {
        KIT_TOKEN_OPERATOR: "operator-pat",
      },
      async () => {
        const mock = mockClient();
        await dispatchAgentWork(operatorWork, { client: mock.client });
        // The same name the relay used to create the session, so
        // `session_stop` can refuse it and the subscription tools can key on it.
        expect(mock.created[0]?.name).toBe("agency-operator-47-102");
        expect(mock.created[0]?.env).toMatchObject({
          KIT_SESSION_NAME: "agency-operator-47-102",
        });
      },
    );
  });

  it("omits the operator env when there is nothing to forward", async () => {
    // Every name operatorCreateEnv forwards is cleared, not just the PAT: the
    // model, search, webhook and repo values are each forwarded on their own, so
    // a CI runner that has them set (it does) would otherwise produce an env
    // and this would stop testing the "nothing available" path.
    await withEnv(
      {
        KIT_TOKEN_OPERATOR: undefined,
        KIT_MEMORY_GROUP: undefined,
        CI_PROJECT_NAMESPACE: undefined,
        FLUE_DATABASE_URL: undefined,
        RIG_RUNTIME_URL: undefined,
        RIG_RUNTIME_TOKEN: undefined,
        DEEPSEEK_API_KEY: undefined,
        BRAVE_API_KEY: undefined,
        KIT_WEBHOOK_TOKEN: undefined,
        GITLAB_WEBHOOK_TOKEN: undefined,
        KIT_OPERATOR_REPO_URL: undefined,
        ANTHROPIC_API_KEY: undefined,
        OPENAI_API_KEY: undefined,
        // The quickpage forward, added after this list was written: the group
        // sets GAWK_PUSH_TOKEN on the runner, so without this the "nothing
        // available" path is never exercised on CI.
        GAWK_PUSH_TOKEN: undefined,
        QUICKPAGE_URL: undefined,
      },
      async () => {
        const mock = mockClient();
        await dispatchAgentWork(operatorWork, { client: mock.client });
        expect(mock.created[0]?.env).toBeUndefined();
      },
    );
  });

  it("prompts a live operator session with the mentioning MR's context", async () => {
    const existing = session({
      id: "op-live",
      name: "agency-operator-47-102",
      status: "running",
    });
    const mock = mockClient([existing]);
    const result = await dispatchAgentWork(operatorWork, {
      client: mock.client,
    });
    expect(result).toEqual({ id: "op-live", action: "prompt" });
    expect(mock.created).toEqual([]);
    expect(mock.prompted).toHaveLength(1);
    const prompt = mock.prompted[0]?.prompt ?? "";
    expect(prompt).toContain("!47");
    expect(prompt).toContain(
      "https://gitlab.example/slopkit/agency/-/merge_requests/47",
    );
    expect(prompt).toContain("glab mr note -R slopkit/agency 47");
    expect(prompt).toContain("@bot-operator have a look at this MR");
    expect(prompt).toContain("slopkit/chat-stack");
    // The session keeps its original initialData, so the prompt carries the MR.
    expect(prompt).toContain("Author: alice");
    expect(prompt).toContain("Note id: 61");
  });

  describe("a silent wake whose session is gone reads the MR before it re-sends", () => {
    /** One silent wake with no session left, and what the MR read answers. */
    async function silentWakeOn(
      readMr: (work: AgentWork) => Promise<{ state: string } | null>,
      overrides: Partial<AgentWork> = {},
    ) {
      resetFailureNotes();
      const mock = mockClient();
      const notifyFailure = vi.fn(async () => undefined);
      const read = vi.fn(readMr);
      const tasks: Promise<void>[] = [];
      await dispatchAgentWork({ ...work, ...overrides }, {
        client: mock.client,
        notifyFailure,
        readMr: read,
        transcripts: { streamEntriesSince: async () => 0 },
        silentWakeWindowMs: 0,
        sleep: async () => {},
        scheduleRecover: (task) => {
          tasks.push(task());
        },
      });
      await Promise.all(tasks);
      return { triggers: mock.triggered.length, notifyFailure, read };
    }

    for (const state of ["merged", "closed"]) {
      it(`stops without a session or a note when the MR is ${state} now`, async () => {
        const { triggers, notifyFailure } = await silentWakeOn(async () => ({ state }));
        expect(triggers).toBe(1);
        expect(notifyFailure).not.toHaveBeenCalled();
      });
    }

    it("sends the wake again while the MR is open", async () => {
      const { triggers, notifyFailure } = await silentWakeOn(async () => ({ state: "open" }));
      expect(triggers).toBe(2);
      expect(notifyFailure).toHaveBeenCalledTimes(1);
    });

    it("sends the wake again when the MR cannot be read", async () => {
      const failed = await silentWakeOn(async () => {
        throw new Error("GitLab 502");
      });
      expect(failed.triggers).toBe(2);
      expect(failed.notifyFailure).toHaveBeenCalledTimes(1);
      const unknown = await silentWakeOn(async () => null);
      expect(unknown.triggers).toBe(2);
    });

    it("sends a wake again that went out on a finished MR", async () => {
      const { triggers, read } = await silentWakeOn(
        async () => ({ state: "merged" }),
        { mrNotOpenAtWake: true },
      );
      expect(triggers).toBe(2);
      expect(read).not.toHaveBeenCalled();
    });

    it("never reads the MR for a split wake", async () => {
      const { triggers, read } = await silentWakeOn(
        async () => ({ state: "merged" }),
        { role: "scaffolder", mode: "split" },
      );
      expect(triggers).toBe(1);
      expect(read).not.toHaveBeenCalled();
    });

    it("re-reads the dependent task's own open state for a dependency wake", async () => {
      const dependencyWake = { kind: "closed" as const, blockerIid: 12 };
      const { triggers, read } = await silentWakeOn(
        async () => ({ state: "open" }),
        {
          mrIid: 21,
          mrId: 9021,
          role: "planner",
          reason: "dependency_closed",
          dependencyWake,
        },
      );
      expect(triggers).toBe(2);
      expect(read).toHaveBeenCalledTimes(1);
      expect(read).toHaveBeenCalledWith(expect.objectContaining({
        mrIid: 21,
        dependencyWake,
      }));
      expect(read.mock.calls[0][0].mrNotOpenAtWake).toBeUndefined();
    });

    it("stops a dependency wake retry when the dependent task closed since", async () => {
      const { triggers, notifyFailure } = await silentWakeOn(
        async () => ({ state: "closed" }),
        {
          mrIid: 21,
          mrId: 9021,
          role: "planner",
          reason: "dependency_closed",
          dependencyWake: { kind: "closed", blockerIid: 12 },
        },
      );
      expect(triggers).toBe(1);
      expect(notifyFailure).not.toHaveBeenCalled();
    });
  });

  it("retries an idle session in place, then notes it if that stays silent", async () => {
    // `idle` after a dispatch means the turn ended with no visible entry: the
    // wake is dead. Waking it in place keeps the session (and its transcript)
    // that the trigger transport's 409 path would delete and recreate.
    resetFailureNotes();
    const mock = mockClient([
      session({ id: "sess-idle", name: "agency-42-3-developer", status: "idle" }),
    ]);
    const notifyFailure = vi.fn(async () => undefined);
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      transcripts: { streamEntriesSince: async () => 0 },
      silentWakeWindowMs: 0,
      sleep: async () => {},
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    expect(mock.deleted).toEqual([]);
    expect(mock.prompted).toEqual([
      { id: "sess-idle", prompt: "please deepen auth" },
    ]);
    expect(mock.triggered).toHaveLength(1);
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining(
          "retried once (prompted the idle session) and stayed silent",
        ),
      }),
    );
  });

  it("resumes a parked session for the retry instead of losing its home", async () => {
    // `stopped` keeps its harness transcript. Recreating it would put the retry
    // in a fresh home while the MR still points at the old conversation.
    resetFailureNotes();
    const mock = mockClient([
      session({
        id: "sess-stopped",
        name: "agency-42-3-developer",
        status: "stopped",
      }),
    ]);
    const notifyFailure = vi.fn(async () => undefined);
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      transcripts: { streamEntriesSince: async () => 0 },
      silentWakeWindowMs: 0,
      sleep: async () => {},
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    expect(mock.resumed).toEqual(["sess-stopped"]);
    expect(mock.prompted).toEqual([
      { id: "sess-stopped", prompt: "please deepen auth" },
    ]);
    expect(mock.deleted).toEqual([]);
    expect(mock.triggered).toHaveLength(1);
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining(
          "retried once (prompted the resumed session) and stayed silent",
        ),
      }),
    );
  });

  it("treats a session stuck in creating past the ready budget as silent", async () => {
    // `creating` is normally work in flight, but a create that outlives the
    // create-ready budget is the "Flue service ready timeout" failure — and one
    // that would otherwise leave the MR told nothing at all.
    resetFailureNotes();
    const mock = mockClient([
      session({
        id: "sess-stuck",
        name: "agency-42-3-developer",
        status: "creating",
      }),
    ]);
    const notifyFailure = vi.fn(async () => undefined);
    let clock = 1_000_000;
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      transcripts: { streamEntriesSince: async () => 0 },
      silentWakeWindowMs: 120_000,
      now: () => clock,
      sleep: async () => {
        clock += 120_000;
      },
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    expect(mock.prompted).toEqual([
      { id: "sess-stuck", prompt: "please deepen auth" },
    ]);
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining(
          "retried once (prompted the creating session) and stayed silent",
        ),
      }),
    );
  });

  it.each([
    "FlueError: dispatch(...) failed: Provider is not configured: deepseek",
    "session agency-42-3-developer has no filesystem",
  ])(
    "replaces the session once when the retry prompt fails with %s",
    async (message) => {
      resetFailureNotes();
      const mock = mockClient([
        session({ id: "sess-idle", name: "agency-42-3-developer", status: "idle" }),
      ]);
      const prompted: Array<{ id: string; prompt: string }> = [];
      mock.client.prompt = async (session, prompt) => {
        prompted.push({ id: session.id, prompt });
        throw new Error(message);
      };
      const notifyFailure = vi.fn(async () => undefined);
      const tasks: Promise<void>[] = [];
      await dispatchAgentWork(work, {
        client: mock.client,
        notifyFailure,
        transcripts: { streamEntriesSince: async () => 0 },
        silentWakeWindowMs: 0,
        sleep: async () => {},
        scheduleRecover: (task) => {
          tasks.push(task());
        },
      });
      await Promise.all(tasks);
      expect(prompted).toEqual([
        { id: "sess-idle", prompt: "please deepen auth" },
      ]);
      expect(mock.deleted).toEqual(["sess-idle"]);
      // The fresh trigger carries the first dispatch's conversation id, prompt,
      // clone and environment: it is the same wake, on a fresh session.
      expect(mock.triggered).toHaveLength(2);
      expect(mock.triggered[1]).toEqual(mock.triggered[0]);
      expect(notifyFailure).toHaveBeenCalledTimes(1);
      expect(notifyFailure).toHaveBeenCalledWith(
        expect.objectContaining({
          message: expect.stringContaining(
            "retried once (replaced the session) and stayed silent",
          ),
        }),
      );
    },
  );

  it.each(["insufficient_balance_error", "402 Insufficient Balance"])(
    "ends a billing refusal (%s) with no session call and the provider's answer",
    async (message) => {
      resetFailureNotes();
      const mock = mockClient([
        session({ id: "sess-idle", name: "agency-42-3-developer", status: "idle" }),
      ]);
      mock.client.prompt = async () => {
        throw new Error(message);
      };
      const notifyFailure = vi.fn(
        async (_opts: { message: string }) => undefined,
      );
      const tasks: Promise<void>[] = [];
      await dispatchAgentWork(work, {
        client: mock.client,
        notifyFailure,
        transcripts: { streamEntriesSince: async () => 0 },
        silentWakeWindowMs: 0,
        sleep: async () => {},
        scheduleRecover: (task) => {
          tasks.push(task());
        },
      });
      await Promise.all(tasks);
      expect(mock.deleted).toEqual([]);
      expect(mock.triggered).toHaveLength(1);
      expect(notifyFailure).toHaveBeenCalledTimes(1);
      const note = String(notifyFailure.mock.calls[0]?.[0]?.message ?? "");
      expect(note).toContain("provider refused: insufficient balance");
      expect(note).not.toContain("stayed silent");
      expect(note).not.toContain("could not be re-sent");
    },
  );

  it("leaves an ordinary retry failure on today's could-not-be-sent path", async () => {
    resetFailureNotes();
    const mock = mockClient([
      session({ id: "sess-idle", name: "agency-42-3-developer", status: "idle" }),
    ]);
    mock.client.prompt = async () => {
      throw new Error("runtime 502");
    };
    const notifyFailure = vi.fn(async () => undefined);
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      transcripts: { streamEntriesSince: async () => 0 },
      silentWakeWindowMs: 0,
      sleep: async () => {},
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    expect(mock.deleted).toEqual([]);
    expect(mock.triggered).toHaveLength(1);
    expect(notifyFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining(
          "retried once and could not be re-sent: runtime 502",
        ),
      }),
    );
  });

  it("stops before the fresh trigger when the delete of the replaceable session is refused", async () => {
    resetFailureNotes();
    const mock = mockClient([
      session({ id: "sess-idle", name: "agency-42-3-developer", status: "idle" }),
    ]);
    mock.client.prompt = async () => {
      throw new Error("Provider is not configured: deepseek");
    };
    mock.client.delete = async () => {
      throw new Error("delete failed: 500");
    };
    const notifyFailure = vi.fn(async () => undefined);
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      transcripts: { streamEntriesSince: async () => 0 },
      silentWakeWindowMs: 0,
      sleep: async () => {},
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    expect(mock.triggered).toHaveLength(1);
    expect(notifyFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining(
          "retried once and could not be re-sent: delete failed: 500",
        ),
      }),
    );
  });

  it("starts the replacement's silence window at the replacement's completion", async () => {
    resetFailureNotes();
    const mock = mockClient([
      session({ id: "sess-idle", name: "agency-42-3-developer", status: "idle" }),
    ]);
    mock.client.prompt = async () => {
      throw new Error("Provider is not configured: deepseek");
    };
    let clock = 1_000_000;
    let triggers = 0;
    const baseTrigger = mock.client.trigger;
    mock.client.trigger = async (input) => {
      triggers += 1;
      // The replacement takes five seconds to delete and trigger.
      if (triggers === 2) clock += 5_000;
      return await baseTrigger(input);
    };
    const sinceIsos: string[] = [];
    const notifyFailure = vi.fn(async () => undefined);
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      transcripts: {
        streamEntriesSince: async (_path, sinceIso) => {
          sinceIsos.push(sinceIso);
          return 0;
        },
      },
      silentWakeWindowMs: 0,
      now: () => clock,
      sleep: async () => {},
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    expect(sinceIsos[0]).toBe("1970-01-01T00:16:40.000Z");
    expect(sinceIsos.at(-1)).toBe("1970-01-01T00:16:45.000Z");
    expect(notifyFailure).toHaveBeenCalledTimes(1);
  });

  it("keeps a token in a billing refusal out of the provider-refused note", async () => {
    resetFailureNotes();
    const token = "glpat-dev-secret-token";
    const mock = mockClient([
      session({ id: "sess-idle", name: "agency-42-3-developer", status: "idle" }),
    ]);
    mock.client.prompt = async () => {
      throw new Error(`insufficient_balance_error ${token}`);
    };
    const notifyFailure = vi.fn(
      async (_opts: { message: string }) => undefined,
    );
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      env: { KIT_TOKEN_DEVELOPER: token } as NodeJS.ProcessEnv,
      notifyFailure,
      transcripts: { streamEntriesSince: async () => 0 },
      silentWakeWindowMs: 0,
      sleep: async () => {},
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    const note = String(notifyFailure.mock.calls[0]?.[0]?.message ?? "");
    expect(note).not.toContain(token);
    expect(note).toContain("provider refused: insufficient balance");
  });

  it("redacts a token carried in runtime error text from the failure note", async () => {
    resetFailureNotes();
    const token = "glpat-dev-secret-token";
    const mock = mockClient([
      session({ id: "sess-idle", name: "agency-42-3-developer", status: "idle" }),
    ]);
    mock.client.prompt = async () => {
      throw new Error(`runtime 502 from ${token}`);
    };
    const notifyFailure = vi.fn(
      async (_opts: { message: string }) => undefined,
    );
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      env: { KIT_TOKEN_DEVELOPER: token } as NodeJS.ProcessEnv,
      notifyFailure,
      transcripts: { streamEntriesSince: async () => 0 },
      silentWakeWindowMs: 0,
      sleep: async () => {},
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    const note = String(notifyFailure.mock.calls[0]?.[0]?.message ?? "");
    expect(note).not.toContain(token);
    expect(note).toContain("[redacted]");
  });

  it("posts only one note when the dispatch also failed", async () => {
    // The throw path wins: the silence check must not add a second note for the
    // same wake.
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const notifyFailure = vi.fn(async () => undefined);
    const scheduleRecover = vi.fn((task: () => Promise<void>) => {
      void task();
    });
    await expect(
      dispatchAgentWork(work, {
        client: mock.client,
        notifyFailure,
        transcripts: { streamEntriesSince: async () => 0 },
        silentWakeWindowMs: 0,
        sleep: async () => {},
        scheduleRecover,
      }),
    ).rejects.toThrow("Rig 502");
    expect(notifyFailure).toHaveBeenCalledTimes(1);
  });

  it("keeps the real error when the failure note itself fails", async () => {
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    await expect(
      dispatchAgentWork(work, {
        client: mock.client,
        notifyFailure: async () => {
          throw new Error("note api down");
        },
      }),
    ).rejects.toThrow("Rig 502");
  });

  it("does not note the merged MR when a create-ready steward session times out", async () => {
    // A steward mention is conversation-scoped and owes the mentioning MR no
    // note of its own: the failure note only exists for wake modes that expect
    // a visible reply on this MR.
    resetFailureNotes();
    const saved = process.env.KIT_STEWARD_DATE;
    process.env.KIT_STEWARD_DATE = "2026-10-03";
    try {
      const byName = new Map<string, RuntimeSession>();
      const created: CreateSessionInputWithEnv[] = [];
      const client: RuntimeApi = {
        async getByName(name) {
          return byName.get(name) ?? null;
        },
        async list() {
          return [...byName.values()];
        },
        async create(input) {
          created.push(input);
          const next = session({
            id: "sess-1",
            name: input.name,
            agent: input.agent,
            status: "creating",
          });
          if (input.name) byName.set(input.name, next);
          return next;
        },
        async prompt() {},
        async resume(id) {
        const found = [...byName.values()].find((s) => s.id === id);
        if (!found) throw new Error(`resume ${id}: not found`);
        return { ...found, status: "idle" };
      },
        async trigger(input) {
          return { ok: true, status: 202, session: input.sessionName };
        },
        async delete() {
          throw new Error("must not delete a still-creating session");
        },
      };
      const notifyFailure = vi.fn(async () => undefined);
      const castMarker = markerRecorder();
      const tasks: Promise<void>[] = [];
      await dispatchAgentWork(stewardWork, {
        client,
        notifyFailure,
        castMarker,
        createReadyTimeoutMs: 0,
        scheduleRecover: (task) => {
          tasks.push(task());
        },
      });
      await Promise.all(tasks);
      expect(created).toHaveLength(1);
      expect(notifyFailure).not.toHaveBeenCalled();
      // The create-timeout ❌ is set at its call site but cannot fire today:
      // only the conversation roles create, and their predicate refuses first.
      expect(castMarker).not.toHaveBeenCalled();
    } finally {
      if (saved === undefined) delete process.env.KIT_STEWARD_DATE;
      else process.env.KIT_STEWARD_DATE = saved;
    }
  });

  it("wipe mode lists and deletes without create/prompt", async () => {
    const mock = mockClient([
      session({ id: "a", name: "agency-42-3-tester" }),
    ]);
    const result = await dispatchAgentWork(
      { ...work, role: "wipe", mode: "wipe", message: "" },
      { client: mock.client },
    );
    expect(result.action).toBe("wipe");
    expect(mock.deleted).toEqual(["a"]);
    expect(mock.created).toEqual([]);
    expect(mock.getByName).toEqual([]);
  });
});

describe("resolveCloneFromEnv", () => {
  it("clones target_branch for split / epic-split after merge", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("/merge_requests/")) {
        return new Response(
          JSON.stringify({
            source_branch: "spec/demo",
            target_branch: "main",
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ http_url_to_repo: "https://gitlab.example/g/p.git" }),
        { status: 200 },
      );
    });
    const prev = globalThis.fetch;
    globalThis.fetch = fetchFn as typeof fetch;
    try {
      const result = await resolveCloneFromEnv(
        { ...work, mode: "split" },
        { GITLAB_TOKEN: "tok", GITLAB_HOST: "gitlab.example" },
      );
      expect(result.branch).toBe("main");
    } finally {
      globalThis.fetch = prev;
    }
  });

  it("clones source_branch for normal agent mode", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("/merge_requests/")) {
        return new Response(
          JSON.stringify({
            source_branch: "spec/demo",
            target_branch: "main",
          }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({ http_url_to_repo: "https://gitlab.example/g/p.git" }),
        { status: 200 },
      );
    });
    const prev = globalThis.fetch;
    globalThis.fetch = fetchFn as typeof fetch;
    try {
      const result = await resolveCloneFromEnv(
        { ...work, mode: "agent" },
        { GITLAB_TOKEN: "tok", GITLAB_HOST: "gitlab.example" },
      );
      expect(result.branch).toBe("spec/demo");
    } finally {
      globalThis.fetch = prev;
    }
  });

  it("reads the pull request on GitHub, whatever the wake already knows", async () => {
    const urls: string[] = [];
    vi.stubGlobal("fetch", async (url: string) => {
      urls.push(String(url));
      return new Response(
        JSON.stringify({
          number: 7,
          title: "t",
          state: "open",
          labels: [],
          user: { login: "alice" },
          head: { ref: "feature/new", sha: "a" },
          base: { ref: "main" },
        }),
        { status: 200 },
      );
    });
    const cloneUrls = new Map<string, string>();
    try {
      const result = await resolveCloneFromEnv(
        { ...work, mrIid: 7, mode: "agent", sourceBranch: "feature/old" },
        {
          KIT_FORGE: "github",
          GITHUB_REPOSITORY: "acme/app",
          GITLAB_TOKEN: "tok",
        },
        cloneUrls,
      );
      expect(result).toEqual({
        cloneUrl: "https://github.com/acme/app.git",
        branch: "feature/new",
      });
    } finally {
      vi.unstubAllGlobals();
    }
    expect(urls).toEqual(["https://api.github.com/repos/acme/app/pulls/7"]);
    expect(cloneUrls.size).toBe(0);
  });

  it("prefers GITLAB_HOST over an inherited CI_API_V4_URL", async () => {
    const urls: string[] = [];
    const fetchFn = vi.fn(async (url: string) => {
      urls.push(String(url));
      if (String(url).includes("/merge_requests/")) {
        return new Response(
          JSON.stringify({ source_branch: "spec/demo", target_branch: "main" }),
          { status: 200 },
        );
      }
      return new Response(
        JSON.stringify({
          http_url_to_repo: "https://gitlab.techtailors.net/g/p.git",
        }),
        { status: 200 },
      );
    });
    const prev = globalThis.fetch;
    globalThis.fetch = fetchFn as typeof fetch;
    try {
      await resolveCloneFromEnv({ ...work, mode: "agent" }, {
        GITLAB_TOKEN: "tok",
        GITLAB_HOST: "gitlab.techtailors.net",
        CI_API_V4_URL: "https://gitlab.com/api/v4",
      });
    } finally {
      globalThis.fetch = prev;
    }
    expect(urls.length).toBeGreaterThan(0);
    expect(urls[0]?.startsWith("https://gitlab.techtailors.net/api/v4/"))
      .toBe(true);
    expect(urls.some((u) => u.includes("gitlab.com"))).toBe(false);
  });
});

describe("defaultConversationId", () => {
  it("uses the mention key for an MR, so a start joins that conversation", () => {
    const id = defaultConversationId({ projectId: "102", mrIid: 47 });
    expect(id).toBe("47-102");
    expect(id).toBe(mentionConversationKey({ projectId: "102", mrIid: 47 }));
  });

  it("stamps a project-only start with the UTC time, without colons", () => {
    const id = defaultConversationId({
      projectId: "102",
      now: new Date("2026-10-24T15:12:09.000Z"),
    });
    expect(id).toBe("2026-10-24T15-12-09-102");
    expect(id).toMatch(/^[A-Za-z0-9][A-Za-z0-9._-]*$/);
    expect(id).not.toContain(":");
  });

  it("refuses an id a session name cannot carry", () => {
    expect(() => defaultConversationId({ projectId: "a/b" })).toThrow();
  });
});

describe("startOperatorSession", () => {
  const startEnv = {
    KIT_TOKEN_OPERATOR: "operator-pat",
    DEEPSEEK_API_KEY: "sk-deepseek",
    KIT_OPERATOR_REPO_URL: undefined,
    RIG_RUNTIME_URL: undefined,
    RIG_RUNTIME_TOKEN: undefined,
    FLUE_DATABASE_URL: undefined,
    KIT_MEMORY_GROUP: undefined,
    CI_PROJECT_NAMESPACE: undefined,
  };

  it("creates a project-only session that can address its project", async () => {
    await withEnv(startEnv, async () => {
      const mock = mockClient();
      const result = await startOperatorSession(
        {
          projectId: "102",
          conversationId: defaultConversationId({
            projectId: "102",
            now: new Date("2026-10-24T15:12:09.000Z"),
          }),
        },
        { client: mock.client },
      );
      expect(result.action).toBe("create");
      expect(result.name).toBe("agency-operator-2026-10-24T15-12-09-102");
      const created = mock.created[0]!;
      expect(created.name).toBe(result.name);
      expect(created.agent).toBe("repo.slopkit.dev/agency-operator:latest");
      expect(created.workdir).toEqual({
        kind: "clone",
        url: "https://gitlab.techtailors.net/slopkit/chat-stack.git",
        ref: "main",
      });
      expect(created.env).toMatchObject({
        GITLAB_TOKEN: "operator-pat",
        DEEPSEEK_API_KEY: "sk-deepseek",
        CI_PROJECT_ID: "102",
        KIT_SESSION_NAME: result.name,
      });
      expect(created.env).not.toHaveProperty("CI_MERGE_REQUEST_IID");
      expect(created.work?.context).toMatchObject({
        role: "operator",
        mode: "start",
        projectId: "102",
      });
      // The project-only warning is in the prompt, in words.
      expect(created.work?.prompt).toContain(
        "No MR was picked, so this session cannot reply on an MR",
      );
    });
  });

  it("adds the MR context and both CI vars when an MR is picked", async () => {
    await withEnv(startEnv, async () => {
      const mock = mockClient();
      const result = await startOperatorSession(
        {
          projectId: "102",
          mrProjectPath: "slopkit/agency",
          mrIid: 47,
          mr: {
            title: "Add auth",
            url: "https://gitlab.example/slopkit/agency/-/merge_requests/47",
            author: "alice",
            branch: "feat/auth",
            labels: ["kit::task"],
          },
          conversationId: "47-102",
          prompt: "look at the failing test",
        },
        { client: mock.client },
      );
      expect(result.name).toBe("agency-operator-47-102");
      const created = mock.created[0]!;
      expect(created.env).toMatchObject({
        CI_PROJECT_ID: "102",
        CI_MERGE_REQUEST_IID: "47",
      });
      const prompt = created.work?.prompt ?? "";
      expect(prompt).toContain("Project: slopkit/agency");
      expect(prompt).toContain("MR title: Add auth");
      expect(prompt).toContain("Author: alice");
      expect(prompt).toContain("Branch: feat/auth");
      expect(prompt).toContain("Labels: kit::task");
      expect(prompt).toContain("glab mr note -R slopkit/agency 47");
      expect(prompt).not.toContain("No MR was picked");
      expect(prompt.trimEnd().endsWith("look at the failing test")).toBe(true);
    });
  });

  it("prompts a live session instead of creating a second one", async () => {
    await withEnv(startEnv, async () => {
      const mock = mockClient([
        session({
          id: "sess-live",
          name: "agency-operator-47-102",
          status: "running",
        }),
      ]);
      const result = await startOperatorSession(
        { projectId: "102", mrIid: 47, conversationId: "47-102" },
        { client: mock.client },
      );
      expect(result).toEqual({
        action: "prompt",
        id: "sess-live",
        name: "agency-operator-47-102",
      });
      expect(mock.created).toEqual([]);
      expect(mock.deleted).toEqual([]);
      expect(mock.prompted.map((p) => p.id)).toEqual(["sess-live"]);
    });
  });

  it("resumes a parked session on its home, then prompts it", async () => {
    await withEnv(startEnv, async () => {
      const mock = mockClient([
        session({
          id: "sess-parked",
          name: "agency-operator-47-102",
          status: "stopped",
        }),
      ]);
      const result = await startOperatorSession(
        { projectId: "102", mrIid: 47, conversationId: "47-102" },
        { client: mock.client },
      );
      expect(mock.resumed).toEqual(["sess-parked"]);
      expect(mock.deleted).toEqual([]);
      expect(result.action).toBe("prompt");
      expect(mock.prompted.map((p) => p.id)).toEqual(["sess-parked"]);
    });
  });

  it("deletes a dead session before recreating under the same name", async () => {
    await withEnv(startEnv, async () => {
      const mock = mockClient([
        session({
          id: "sess-dead",
          name: "agency-operator-47-102",
          status: "failed",
        }),
      ]);
      const result = await startOperatorSession(
        { projectId: "102", mrIid: 47, conversationId: "47-102" },
        { client: mock.client },
      );
      expect(mock.deleted).toEqual(["sess-dead"]);
      expect(result.action).toBe("create");
      expect(mock.created[0]?.name).toBe("agency-operator-47-102");
    });
  });

  it("surfaces a refused create as a rejection and creates nothing else", async () => {
    await withEnv(startEnv, async () => {
      const mock = mockClient();
      mock.client.create = async () => {
        throw new Error("runtime said no");
      };
      await expect(
        startOperatorSession(
          { projectId: "102", conversationId: "c1-102" },
          { client: mock.client },
        ),
      ).rejects.toThrow("runtime said no");
      expect(mock.created).toEqual([]);
    });
  });
});

describe("dispatchAgentWork and the MR session index", () => {
  function collector() {
    const calls: Array<{
      projectId: string;
      mrIid: number;
      role: string;
      sessionName: string;
    }> = [];
    return {
      calls,
      recordSession: async (opts: (typeof calls)[number]) => {
        calls.push(opts);
      },
    };
  }

  it("records the session a trigger resolved", async () => {
    const mock = mockClient();
    const index = collector();
    const result = await dispatchAgentWork(work, {
      client: mock.client,
      recordSession: index.recordSession,
    });
    expect(result.action).toBe("trigger");
    expect(index.calls).toEqual([{
      projectId: "42",
      mrIid: 3,
      role: "developer",
      sessionName: "agency-42-3-developer",
    }]);
  });

  it("records one line for a session dispatched twice", async () => {
    const existing = session({ id: "sess-1", name: "agency-42-3-developer" });
    const mock = mockClient([existing]);
    const seen = new Set<string>();
    const recordSession = async (opts: { sessionName: string }) => {
      seen.add(opts.sessionName);
    };
    await dispatchAgentWork(work, { client: mock.client, recordSession });
    await dispatchAgentWork(work, { client: mock.client, recordSession });
    expect([...seen]).toEqual(["agency-42-3-developer"]);
    // The second wake prompted the live session rather than creating another.
    expect(mock.triggered).toHaveLength(2);
  });

  it("records nothing for a skipped wake", async () => {
    const mock = mockClient();
    const index = collector();
    await dispatchAgentWork(work, {
      client: mock.client,
      recordSession: index.recordSession,
      preflight: async () => ({ skip: true as const, reason: "already ran" }),
    });
    expect(index.calls).toEqual([]);
  });

  it("records nothing for a wipe", async () => {
    const existing = session({ id: "sess-1", name: "agency-42-3-developer" });
    const mock = mockClient([existing]);
    const index = collector();
    const result = await dispatchAgentWork(
      { ...work, role: "wipe", mode: "wipe" },
      { client: mock.client, recordSession: index.recordSession },
    );
    expect(result.action).toBe("wipe");
    expect(index.calls).toEqual([]);
  });

  it("records nothing for a session that is not MR-named", async () => {
    const mock = mockClient();
    const index = collector();
    await withEnv({ KIT_STEWARD_SESSION_DATE: "2026-11-12" }, async () => {
      await dispatchAgentWork(stewardWork, {
        client: mock.client,
        recordSession: index.recordSession,
      });
    });
    expect(index.calls).toEqual([]);
  });

  it("keeps the dispatch result when the index write fails", async () => {
    const mock = mockClient();
    const result = await dispatchAgentWork(work, {
      client: mock.client,
      recordSession: async () => {
        throw new Error("update MR !3: 500");
      },
    });
    expect(result).toEqual({ id: "agency-42-3-developer", action: "trigger" });
    expect(mock.triggered).toHaveLength(1);
  });
});
