import { describe, expect, it, vi } from "vitest";
import type { RuntimeSession } from "@slopkit/runtime-client";
import {
  agencyImageRef,
  agencySessionName,
  defaultConversationId,
  startOperatorSession,
  dispatchAgentWork,
  mentionConversationKey,
  operatorMentionPrompt,
  resolveCloneFromEnv,
  resetFailureNotes,
  roleSessionEnv,
  wipeMrSessions,
  type CreateSessionInputWithEnv,
  type RuntimeApi,
} from "./dispatch.ts";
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
  message: "@kit-steward please sweep",
  reason: "human_note",
  mode: "agent",
};

const operatorWork: AgentWork = {
  projectId: "102",
  projectPath: "slopkit/agency",
  mrIid: 47,
  mrId: 4711,
  role: "operator",
  message: "@kit-operator have a look at this MR",
  reason: "human_note",
  mode: "agent",
  noteId: 61,
  noteBody: "@kit-operator have a look at this MR",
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

describe("mentionConversationKey / operatorMentionPrompt", () => {
  it("derives a URL-safe key from the mentioning MR", () => {
    expect(mentionConversationKey({ projectId: "102", mrIid: 47 })).toBe(
      "47-102",
    );
    // No `/` or `:` can reach a session name.
    expect(mentionConversationKey({ projectId: "102", mrIid: 47 })).toMatch(
      /^[A-Za-z0-9][A-Za-z0-9._-]*$/,
    );
  });

  it("carries the MR context and the chat-stack checkout note", () => {
    const prompt = operatorMentionPrompt(operatorWork, "please look");
    expect(prompt).toContain("Project: slopkit/agency");
    expect(prompt).toContain("MR title: Add auth");
    expect(prompt).toContain(
      "MR URL: https://gitlab.example/slopkit/agency/-/merge_requests/47",
    );
    expect(prompt).toContain("Author: alice");
    expect(prompt).toContain("Note id: 61");
    expect(prompt).toContain("Note: @kit-operator have a look at this MR");
    expect(prompt).toContain("glab mr note -R slopkit/agency 47");
    expect(prompt).toContain("slopkit/chat-stack");
    expect(prompt.trimEnd().endsWith("please look")).toBe(true);
  });

  it("carries the note lines exactly once, in the mention order", () => {
    // The regression this pins: the MR block and the note lines come from two
    // helpers, so neither may appear twice and neither may be dropped. The
    // human's own words are the part a session cannot work without.
    const prompt = operatorMentionPrompt(operatorWork, "please look");
    const count = (needle: string) => prompt.split(needle).length - 1;
    expect(count("Note id: 61")).toBe(1);
    expect(count("Note: @kit-operator have a look at this MR")).toBe(1);
    expect(count("Project: slopkit/agency")).toBe(1);
    expect(count("Author: alice")).toBe(1);
    const order = [
      "MR title: Add auth",
      "glab mr note -R slopkit/agency 47",
      "Note id: 61",
      "Note: @kit-operator",
    ].map((needle) => prompt.indexOf(needle));
    expect(order.every((at) => at >= 0)).toBe(true);
    expect([...order].sort((a, b) => a - b)).toEqual(order);
  });

  it("keeps the note lines on a wake that has no note body", () => {
    // A status::* transition reaches the operator without a note; the message
    // is then the wake's own text, and it still has to be in the prompt.
    const wake = { ...operatorWork, noteId: undefined, noteBody: undefined };
    const prompt = operatorMentionPrompt(wake, "please look");
    expect(prompt).toContain("Note id: unknown");
    expect(prompt).toContain("Note: @kit-operator have a look at this MR");
  });
});

describe("agencySessionName / agencyImageRef", () => {
  it("names sessions agency-{project}-{mr}-{role}", () => {
    expect(agencySessionName("42", 3, "developer")).toBe(
      "agency-42-3-developer",
    );
  });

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
            author: "kit-documenter",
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
              author: "kit-documenter",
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

  it("builds session env from the role PAT", () => {
    expect(
      roleSessionEnv("documenter", { KIT_TOKEN_DOCUMENTER: "doc-pat" }),
    ).toEqual({
      GITLAB_TOKEN: "doc-pat",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
    expect(roleSessionEnv("documenter", {})).toBeUndefined();
    expect(roleSessionEnv("documenter", { KIT_TOKEN_DOCUMENTER: "  " }))
      .toBeUndefined();
  });

  it("forwards the agency host and the memory group", () => {
    expect(
      roleSessionEnv("developer", {
        KIT_TOKEN_DEVELOPER: "pat",
        GITLAB_HOST: "gitlab.example",
        KIT_MEMORY_GROUP: "slopkit",
      }),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      GITLAB_HOST: "gitlab.example",
      KIT_MEMORY_GROUP: "slopkit",
    });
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
    // Only the janitor opts into full history; every other role keeps depth 1.
    expect(mock.triggered[0]).not.toHaveProperty("workdirDepth");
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
          message: "@kit-steward please sweep",
          reason: "human_note",
          mode: "agent",
          noteId: 12,
          noteBody: "@kit-steward please sweep",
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
        noteBody: "@kit-steward please sweep",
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
          message: "@kit-steward hi",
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
          message: "@kit-steward please sweep",
          reason: "human_note",
          mode: "agent",
          noteId: 12,
          noteBody: "@kit-steward please sweep",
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
      expect(prompt).toContain("@kit-steward please sweep");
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
        conversationId: "kit-operator-47-102",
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

  it("resumes a stopped operator session and keeps its context", async () => {
    const existing = session({
      id: "sess-op",
      name: "agency-operator-47-102",
      agent: "repo.slopkit.dev/agency-operator:latest",
      status: "stopped",
    });
    const mock = mockClient([existing]);
    const result = await dispatchAgentWork(operatorWork, {
      client: mock.client,
    });
    expect(result).toEqual({ id: "sess-op", action: "prompt" });
    expect(mock.resumed).toEqual(["sess-op"]);
    expect(mock.prompted).toHaveLength(1);
    expect(mock.prompted[0]?.id).toBe("sess-op");
    expect(mock.created).toEqual([]);
    expect(mock.deleted).toEqual([]);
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

  it("forwards the runtime pair so the operator's session_stop has a client", async () => {
    await withEnv(
      {
        KIT_TOKEN_OPERATOR: "operator-pat",
        RIG_RUNTIME_URL: "https://rig-runtime.slopkit.dev",
        RIG_RUNTIME_TOKEN: "runtime-token",
      },
      async () => {
        const mock = mockClient();
        await dispatchAgentWork(operatorWork, { client: mock.client });
        expect(mock.created[0]?.env).toMatchObject({
          RIG_RUNTIME_URL: "https://rig-runtime.slopkit.dev",
          RIG_RUNTIME_TOKEN: "runtime-token",
        });
      },
    );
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
    expect(prompt).toContain("@kit-operator have a look at this MR");
    expect(prompt).toContain("slopkit/chat-stack");
    // The session keeps its original initialData, so the prompt carries the MR.
    expect(prompt).toContain("Author: alice");
    expect(prompt).toContain("Note id: 61");
  });

  it("delegates the create race to the existing session", async () => {
    const mock = mockClient();
    const existing = session({
      id: "op-raced",
      name: "agency-operator-47-102",
      status: "running",
    });
    // First lookup (dispatch) misses; the racing session appears before create.
    let lookups = 0;
    mock.client.getByName = async (name) => {
      mock.getByName.push(name);
      lookups += 1;
      return lookups === 1 ? null : existing;
    };
    mock.client.create = async (input) => {
      mock.created.push(input);
      throw new Error("session name already exists");
    };
    const result = await dispatchAgentWork(operatorWork, {
      client: mock.client,
    });
    // The race winner is reused, exactly as the steward path folds it in.
    expect(result).toEqual({ id: "op-raced", action: "create" });
    expect(mock.prompted).toHaveLength(1);
    expect(mock.prompted[0]?.id).toBe("op-raced");
  });

  it("skips the prompt when the raced session is still creating", async () => {
    const mock = mockClient();
    let lookups = 0;
    mock.client.getByName = async (name) => {
      mock.getByName.push(name);
      lookups += 1;
      return lookups === 1
        ? null
        : session({
          id: "op-creating",
          name: "agency-operator-47-102",
          status: "creating",
        });
    };
    mock.client.create = async (input) => {
      mock.created.push(input);
      throw new Error("session name already exists");
    };
    const result = await dispatchAgentWork(operatorWork, {
      client: mock.client,
    });
    expect(result).toEqual({ id: "op-creating", action: "create" });
    expect(mock.prompted).toEqual([]);
  });

  it("recreates when a prompt fails on a failed operator session", async () => {
    const existing = session({
      id: "op-dead",
      name: "agency-operator-47-102",
      status: "failed",
    });
    const mock = mockClient([existing]);
    mock.client.prompt = async () => {
      throw new Error("session is failed");
    };
    const result = await dispatchAgentWork(operatorWork, {
      client: mock.client,
    });
    expect(result.action).toBe("create");
    expect(mock.deleted).toEqual(["op-dead"]);
    expect(mock.created).toHaveLength(1);
    expect(mock.created[0]?.agent).toBe(
      "repo.slopkit.dev/agency-operator:latest",
    );
  });

  it("recovers the operator create in the background when it stays creating", async () => {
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
          id: `sess-${created.length}`,
          name: input.name,
          agent: input.agent,
          status: created.length === 1 ? "creating" : "running",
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
      async delete(id) {
        for (const [name, s] of byName) if (s.id === id) byName.delete(name);
      },
    };
    const tasks: Promise<void>[] = [];
    const result = await dispatchAgentWork(operatorWork, {
      client,
      sleep: async () => {
        const current = [...byName.values()][0];
        if (current?.status === "creating") {
          byName.set(current.name as string, { ...current, status: "failed" });
        }
      },
      createReadyTimeoutMs: 50,
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    expect(result.action).toBe("create");
    await Promise.all(tasks);
    expect(created).toHaveLength(2);
    expect(created[1]?.agent).toBe("repo.slopkit.dev/agency-operator:latest");
  });

  it("notes the MR and rethrows when a dispatch cannot be delivered", async () => {
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    await expect(
      dispatchAgentWork(
        { ...work, noteId: 9001 },
        { client: mock.client, notifyFailure, castMarker },
      ),
    ).rejects.toThrow("Rig 502");
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 3,
      role: "developer",
      message: "Dispatch to developer failed: Rig 502",
    });
    // ❌ lands on the comment that carried the wake, not the MR.
    expect(castMarker).toHaveBeenCalledTimes(1);
    expect(castMarker.mock.calls[0]?.[0]).toMatchObject({
      moment: "failed",
      role: "developer",
      mrIid: 3,
      target: { kind: "comment", noteId: 9001 },
    });
  });

  it("marks the MR when the failed wake carried no comment", async () => {
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const castMarker = markerRecorder();
    await expect(
      dispatchAgentWork(work, {
        client: mock.client,
        notifyFailure: async () => undefined,
        castMarker,
      }),
    ).rejects.toThrow("Rig 502");
    expect(castMarker.mock.calls[0]?.[0]).toMatchObject({
      target: { kind: "merge_request" },
    });
  });

  it("gives each distinct wake its own failure note", async () => {
    // The reviewer's reproduction: two human notes on one MR, same role, same
    // mode, same reason, both silent. The first must not suppress the second —
    // `reason` is a fixed set, so a key without a per-wake discriminator would
    // hide every later silent wake behind the first note.
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    let clock = 1_000_000;
    const deps = {
      client: mock.client,
      notifyFailure,
      castMarker,
      now: () => clock,
    };
    const noteA = { ...work, noteId: 9001 };
    const noteB = { ...work, noteId: 9002 };
    await expect(dispatchAgentWork(noteA, deps)).rejects.toThrow("Rig 502");
    clock += 1_000;
    await expect(dispatchAgentWork(noteB, deps)).rejects.toThrow("Rig 502");
    expect(notifyFailure).toHaveBeenCalledTimes(2);
    // Each wake's ❌ lands once, on its own comment.
    expect(castMarker.mock.calls.map((call) => call[0].target)).toEqual([
      { kind: "comment", noteId: 9001 },
      { kind: "comment", noteId: 9002 },
    ]);
  });

  it("distinguishes two timestamped wakes with no note id", async () => {
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const notifyFailure = vi.fn(async () => undefined);
    let clock = 1_000_000;
    const deps = {
      client: mock.client,
      notifyFailure,
      now: () => clock,
    };
    await expect(
      dispatchAgentWork({ ...work, noteId: undefined }, deps),
    ).rejects.toThrow("Rig 502");
    clock += 1_000;
    await expect(
      dispatchAgentWork({ ...work, noteId: undefined }, deps),
    ).rejects.toThrow("Rig 502");
    expect(notifyFailure).toHaveBeenCalledTimes(2);
  });

  it("still posts at most one note for a single wake", async () => {
    // The throw path and the background silence check share the wake's key: a
    // wake whose dispatch already posted must not post again.
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    const deps = {
      client: mock.client,
      notifyFailure,
      castMarker,
      transcripts: { streamEntriesSince: async () => 0 },
      silentWakeWindowMs: 0,
      sleep: async () => {},
    };
    const scheduled: Promise<void>[] = [];
    await expect(
      dispatchAgentWork(
        { ...work, noteId: 11 },
        {
          ...deps,
          scheduleRecover: (task) => {
            scheduled.push(task());
          },
        },
      ),
    ).rejects.toThrow("Rig 502");
    await Promise.all(scheduled);
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    // One wake, one ❌: the silence check shares the note's gate.
    expect(castMarker).toHaveBeenCalledTimes(1);
  });

  it("keeps the note when the marker fails", async () => {
    // The two reports are independent: an award that throws must not change
    // the dispatch error or suppress the failure note.
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const notifyFailure = vi.fn(async () => undefined);
    await expect(
      dispatchAgentWork({ ...work, noteId: 12 }, {
        client: mock.client,
        notifyFailure,
        castMarker: async () => {
          throw new Error("award api down");
        },
      }),
    ).rejects.toThrow("Rig 502");
    expect(notifyFailure).toHaveBeenCalledTimes(1);
  });

  it("casts ❌ even when no failure note sink is configured", async () => {
    // The marker shares the note's once-per-wake gate, not the note sink's
    // availability: a relay without one still reports the wake it missed.
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const castMarker = markerRecorder();
    await expect(
      dispatchAgentWork({ ...work, noteId: 13 }, {
        client: mock.client,
        castMarker,
      }),
    ).rejects.toThrow("Rig 502");
    expect(castMarker).toHaveBeenCalledTimes(1);
    expect(castMarker.mock.calls[0]?.[0].target).toEqual({
      kind: "comment",
      noteId: 13,
    });
  });

  it("does not note the MR when the note itself fails", async () => {
    resetFailureNotes();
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

  it("notes the MR for a refused split, and casts no marker", async () => {
    // !228 merged into a runtime that was refusing wakes: no plan was ever
    // split and no note said so, which is why the loss had to be inferred from
    // an empty plan tree weeks later. The wake still owes the merged MR no
    // reply — delivery is the fact that earns the note here.
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    await expect(
      dispatchAgentWork(
        { ...work, role: "scaffolder", mode: "split" },
        { client: mock.client, notifyFailure, castMarker },
      ),
    ).rejects.toThrow("Rig 502");
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 3,
      role: "scaffolder",
      message: "Dispatch to scaffolder failed: Rig 502",
    });
    // The plan still refuses the ❌: it answers a comment a reader is watching,
    // and a split has none.
    expect(castMarker).toHaveBeenCalledTimes(1);
    expect(castMarker.mock.calls[0]?.[0]?.skip).toBe("wake-expects-no-reply");
  });

  it("notes the MR for a refused epic-split, once per wake", async () => {
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 503");
    };
    const notifyFailure = vi.fn(async () => undefined);
    // The once-per-wake key is what keeps a second failure path quiet, and it
    // is the note id or the dispatch stamp that separates two wakes. Same
    // wake, sent twice: one sentence.
    const epicSplit: AgentWork = {
      ...work,
      role: "scaffolder",
      mode: "epic-split",
      noteId: 9001,
    };
    for (const _ of [1, 2]) {
      await expect(
        dispatchAgentWork(epicSplit, {
          client: mock.client,
          notifyFailure,
          castMarker: markerRecorder(),
        }),
      ).rejects.toThrow("Rig 503");
    }
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        message: "Dispatch to scaffolder failed: Rig 503",
      }),
    );
  });

  it("writes nothing for a split that was delivered and then stayed silent", async () => {
    // The other half of the widening: the silent-wake path keeps its split
    // exemption, so a delivered split that never speaks is not a night's note.
    resetFailureNotes();
    const mock = mockClient();
    const notifyFailure = vi.fn(async () => undefined);
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(
      { ...work, role: "scaffolder", mode: "split" },
      {
        client: mock.client,
        notifyFailure,
        castMarker: markerRecorder(),
        transcripts: { streamEntriesSince: async () => 0 },
        silentWakeWindowMs: 0,
        sleep: async () => {},
        scheduleRecover: (task) => {
          tasks.push(task());
        },
      },
    );
    await Promise.all(tasks);
    expect(notifyFailure).not.toHaveBeenCalled();
  });

  it("notes and marks a refused documenter wake, which now works on this MR", async () => {
    // The documenter is no longer a post-merge branch run: it documents the MR
    // in front of it, so a refused dispatch owes that MR a note and a ❌.
    resetFailureNotes();
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    await expect(
      dispatchAgentWork(
        { ...work, role: "documenter" },
        { client: mock.client, notifyFailure, castMarker },
      ),
    ).rejects.toThrow("Rig 502");
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(castMarker).toHaveBeenCalled();
  });

  it("notes the MR once when the wake is silent on both attempts", async () => {
    // SPEC Item 1, option (a): the dispatch succeeds, so the throw path never
    // runs — the note comes from the durable stream read finding no entry and
    // the session read finding nothing alive, on the retry's second look too.
    resetFailureNotes();
    const mock = mockClient();
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    const streamEntriesSince = vi.fn(async () => 0);
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      castMarker,
      transcripts: { streamEntriesSince },
      silentWakeWindowMs: 0,
      sleep: async () => {},
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    // The dispatch itself never throws; the check runs in the background.
    await Promise.all(tasks);
    expect(streamEntriesSince).toHaveBeenCalledWith(
      "agents/developer/kit-mr-1001-developer",
      expect.any(String),
    );
    // The wake was sent a second time before the MR was told anything.
    expect(mock.triggered).toHaveLength(2);
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 3,
      role: "developer",
      message:
        "Dispatch to developer failed: no visible reply within 0s " +
        "(conversation kit-mr-1001-developer); retried once " +
        "(triggered the session again) and stayed silent",
    });
    // Delivered, so no ❌: this wake keeps the note and any 👀 the run cast.
    expect(castMarker).not.toHaveBeenCalled();
  });

  it("measures the retry's window from the retry, not the first dispatch", async () => {
    // Measured from the first stamp the second window is already past, so the
    // verdict is instant; a retry that writes nothing would then read as silent
    // even though it had its own window. The note stays keyed on the original
    // stamp, so one wake still yields one note.
    resetFailureNotes();
    const mock = mockClient();
    const notifyFailure = vi.fn(async () => undefined);
    const sinceIsos: string[] = [];
    let clock = 1_000_000;
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      transcripts: {
        streamEntriesSince: async (_path: string, sinceIso: string) => {
          sinceIsos.push(sinceIso);
          return 0;
        },
      },
      silentWakeWindowMs: 3_000,
      now: () => clock,
      sleep: async () => {
        clock += 1_000;
      },
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    expect(sinceIsos[0]).toBe("1970-01-01T00:16:40.000Z");
    // 1,003,000 ms: the retry's own window, not the first dispatch's.
    expect(sinceIsos.at(-1)).toBe("1970-01-01T00:16:43.000Z");
    expect(notifyFailure).toHaveBeenCalledTimes(1);
  });

  it("does not note the MR when the wake produced a visible reply", async () => {
    resetFailureNotes();
    const mock = mockClient();
    const notifyFailure = vi.fn(async () => undefined);
    const castMarker = markerRecorder();
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      castMarker,
      transcripts: { streamEntriesSince: async () => 4 },
      silentWakeWindowMs: 60_000,
      sleep: async () => {},
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    expect(notifyFailure).not.toHaveBeenCalled();
    expect(castMarker).not.toHaveBeenCalled();
    expect(mock.triggered).toHaveLength(1);
  });

  it("does not note the MR when the stream read itself fails", async () => {
    // A detector outage is not silence: null must never become a note.
    resetFailureNotes();
    const mock = mockClient();
    const notifyFailure = vi.fn(async () => undefined);
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      transcripts: { streamEntriesSince: async () => null },
      silentWakeWindowMs: 60_000,
      sleep: async () => {},
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    expect(notifyFailure).not.toHaveBeenCalled();
    expect(mock.triggered).toHaveLength(1);
  });

  it("does not note a wake whose session is still working at the deadline", async () => {
    // Empty stream, live session: a long tool call writes nothing until it
    // returns, so this is "no output yet", not "nothing is running".
    for (const status of ["running", "creating"]) {
      resetFailureNotes();
      const mock = mockClient([
        session({ id: "sess-live", name: "agency-42-3-developer", status }),
      ]);
      const notifyFailure = vi.fn(async () => undefined);
      const castMarker = markerRecorder();
      const tasks: Promise<void>[] = [];
      await dispatchAgentWork(work, {
        client: mock.client,
        notifyFailure,
        castMarker,
        transcripts: { streamEntriesSince: async () => 0 },
        silentWakeWindowMs: 0,
        sleep: async () => {},
        scheduleRecover: (task) => {
          tasks.push(task());
        },
      });
      await Promise.all(tasks);
      expect(notifyFailure).not.toHaveBeenCalled();
      // A live session is not a failed wake: no ❌ against a visible 👀.
      expect(castMarker).not.toHaveBeenCalled();
      expect(mock.triggered).toHaveLength(1);
      expect(mock.prompted).toEqual([]);
    }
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

  it("does not note the MR when the retry is answered", async () => {
    resetFailureNotes();
    const mock = mockClient();
    const notifyFailure = vi.fn(async () => undefined);
    let reads = 0;
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      transcripts: {
        streamEntriesSince: async () => {
          reads += 1;
          // First attempt: silent. Retry: a tool outcome lands.
          return reads === 1 ? 0 : 1;
        },
      },
      silentWakeWindowMs: 0,
      sleep: async () => {},
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    expect(reads).toBe(2);
    expect(notifyFailure).not.toHaveBeenCalled();
  });

  it("does not note the MR when the session read itself fails", async () => {
    // A status read that throws is a runtime blip, not proof the session died:
    // read as dead it would re-dispatch a working session and then report it.
    resetFailureNotes();
    const mock = mockClient();
    mock.client.getByName = async () => {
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
    expect(notifyFailure).not.toHaveBeenCalled();
    expect(mock.triggered).toHaveLength(1);
    expect(mock.prompted).toEqual([]);
  });

  it("notes the wake once when the retry cannot be sent", async () => {
    // One retry, never a loop: a redispatch that throws still leaves the MR
    // told, once, and names what the retry came back with.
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
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith(
      expect.objectContaining({
        message: expect.stringContaining(
          "retried once and could not be re-sent: runtime 502",
        ),
      }),
    );
  });

  it("waits out the window before calling a wake silent", async () => {
    resetFailureNotes();
    const mock = mockClient();
    const notifyFailure = vi.fn(async () => undefined);
    let clock = 1_000_000;
    const calls: number[] = [];
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      transcripts: {
        streamEntriesSince: async () => {
          calls.push(clock);
          return 0;
        },
      },
      silentWakeWindowMs: 3_000,
      now: () => clock,
      // Each poll advances the clock; the third crosses the deadline.
      sleep: async () => {
        clock += 1_000;
      },
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await Promise.all(tasks);
    expect(calls.length).toBeGreaterThan(1);
    expect(notifyFailure).toHaveBeenCalledTimes(1);
  });

  it("does not start the silence check without a reader", async () => {
    resetFailureNotes();
    const mock = mockClient();
    const notifyFailure = vi.fn(async () => undefined);
    const scheduleRecover = vi.fn();
    await dispatchAgentWork(work, {
      client: mock.client,
      notifyFailure,
      silentWakeWindowMs: 0,
      scheduleRecover,
    });
    expect(scheduleRecover).not.toHaveBeenCalled();
  });

  it("does not check a wake that owes the MR nothing", async () => {
    resetFailureNotes();
    const mock = mockClient();
    const notifyFailure = vi.fn(async () => undefined);
    const streamEntriesSince = vi.fn(async () => 0);
    const scheduleRecover = vi.fn((task: () => Promise<void>) => {
      void task();
    });
    await dispatchAgentWork(
      { ...work, role: "scaffolder", mode: "split" },
      {
        client: mock.client,
        notifyFailure,
        transcripts: { streamEntriesSince },
        silentWakeWindowMs: 0,
        sleep: async () => {},
        scheduleRecover,
      },
    );
    expect(streamEntriesSince).not.toHaveBeenCalled();
    expect(notifyFailure).not.toHaveBeenCalled();
    expect(mock.triggered).toHaveLength(1);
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

  it("recreates in the background when create stays creating then fails", async () => {
    const saved = process.env.KIT_STEWARD_DATE;
    process.env.KIT_STEWARD_DATE = "2026-10-03";
    try {
      const byName = new Map<string, RuntimeSession>();
      const created: CreateSessionInputWithEnv[] = [];
      const deleted: string[] = [];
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
            id: `sess-${created.length}`,
            name: input.name,
            agent: input.agent,
            status: created.length === 1 ? "creating" : "running",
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
        async delete(id) {
          deleted.push(id);
          for (const [name, s] of byName) {
            if (s.id === id) byName.delete(name);
          }
        },
      };
      // Held, not started: dispatch must return with one create whether or
      // not the recovery has had a turn yet. Asserting before it runs is the
      // proof that the create did not block on the recovery.
      const tasks: Array<() => Promise<void>> = [];
      const result = await dispatchAgentWork(stewardWork, {
        client,
        sleep: async () => {
          const current = [...byName.values()][0];
          if (current?.status === "creating") {
            byName.set(current.name as string, { ...current, status: "failed" });
          }
        },
        createReadyTimeoutMs: 50,
        scheduleRecover: (task) => {
          tasks.push(task);
        },
      });
      expect(result.action).toBe("create");
      expect(created).toHaveLength(1);
      await Promise.all(tasks.map((task) => task()));
      expect(created).toHaveLength(2);
      expect(deleted).toEqual(["sess-1"]);
    } finally {
      if (saved === undefined) delete process.env.KIT_STEWARD_DATE;
      else process.env.KIT_STEWARD_DATE = saved;
    }
  });

  it("does not recreate when a creating session becomes running", async () => {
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
          throw new Error("must not delete a running session");
        },
      };
      const tasks: Promise<void>[] = [];
      await dispatchAgentWork(stewardWork, {
        client,
        sleep: async () => {
          const current = [...byName.values()][0];
          if (current) {
            byName.set(current.name as string, { ...current, status: "running" });
          }
        },
        createReadyTimeoutMs: 50,
        scheduleRecover: (task) => {
          tasks.push(task());
        },
      });
      await Promise.all(tasks);
      expect(created).toHaveLength(1);
    } finally {
      if (saved === undefined) delete process.env.KIT_STEWARD_DATE;
      else process.env.KIT_STEWARD_DATE = saved;
    }
  });

  it("wipes every session for the MR prefix", async () => {
    const mock = mockClient([
      session({ id: "a", name: "agency-42-3-developer" }),
      session({ id: "b", name: "agency-42-3-planner" }),
      session({ id: "c", name: "agency-99-1-developer" }),
    ]);
    const n = await wipeMrSessions(mock.client, "42", 3);
    expect(n).toBe(2);
    expect(mock.deleted.sort()).toEqual(["a", "b"]);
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

  it("clones target_branch for document mode after merge", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      const u = String(url);
      if (u.includes("/merge_requests/")) {
        return new Response(
          JSON.stringify({
            source_branch: "plan/timeout",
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
        { ...work, mode: "split", role: "scaffolder" },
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
