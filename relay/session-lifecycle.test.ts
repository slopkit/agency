import { describe, expect, it, vi } from "vitest";
import type { RuntimeSession } from "@slopkit/runtime-client";
import type { AgentWork } from "../src/relay/types.ts";
import {
  createOrJoinSession,
  dispatchConversationSession,
  wipeMrSessions,
  type ConversationRoleSpec,
  type SessionClient,
  type SessionCreateRequest,
  type SessionLifecycleDeps,
} from "./session-lifecycle.ts";

function session(
  partial: Partial<RuntimeSession> & Pick<RuntimeSession, "id" | "name">,
): RuntimeSession {
  return {
    agent: "repo.slopkit.dev/agency-developer:latest",
    status: "running",
    ...partial,
  };
}

type MockClient = {
  client: SessionClient;
  getByName: string[];
  created: SessionCreateRequest[];
  prompted: Array<{ id: string; prompt: string }>;
  deleted: string[];
  resumed: string[];
  listCalls: number;
};

function mockClient(existing: RuntimeSession[] = []): MockClient {
  const byName = new Map(
    existing.filter((s) => s.name).map((s) => [s.name as string, s]),
  );
  const getByName: string[] = [];
  const created: SessionCreateRequest[] = [];
  const prompted: Array<{ id: string; prompt: string }> = [];
  const deleted: string[] = [];
  const resumed: string[] = [];
  const counters = { listCalls: 0 };

  const client: SessionClient = {
    async getByName(name: string) {
      getByName.push(name);
      return byName.get(name) ?? null;
    },
    async list() {
      counters.listCalls += 1;
      return [...byName.values()];
    },
    async create(input: SessionCreateRequest) {
      created.push(input);
      const next = session({
        id: `sess-${created.length}`,
        name: input.name,
        agent: input.agent,
        status: "running",
      });
      byName.set(input.name, next);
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
    async delete(id: string) {
      deleted.push(id);
      for (const [name, s] of byName) {
        if (s.id === id || name === id) byName.delete(name);
      }
    },
  };

  return {
    client,
    getByName,
    created,
    prompted,
    deleted,
    resumed,
    get listCalls() {
      return counters.listCalls;
    },
  };
}

const OPERATOR_NAME = "agency-operator-47-102";
const CHAT_STACK_URL = "https://gitlab.techtailors.net/slopkit/chat-stack.git";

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

/** The module's inputs, with the dispatcher's bindings stubbed to silence. */
function lifecycleDeps(
  client: SessionClient,
  extra: Partial<SessionLifecycleDeps> = {},
): SessionLifecycleDeps {
  return {
    client,
    relayLog: () => {},
    promptMeta: () => "promptMeta=(none)",
    ...extra,
  };
}

/**
 * The operator's create path as the dispatcher binds it: the name, agent,
 * clone and context are what the relay sends, and the module is asked for the
 * create. Deliberately a replay of that request rather than a new shape — the
 * request's own content is covered by the dispatcher's cases.
 */
function operatorRole(
  client: SessionClient,
  prompt: string,
  deps: SessionLifecycleDeps,
): ConversationRoleSpec {
  return {
    name: OPERATOR_NAME,
    logSuffix: " (operator)",
    mentionPrompt: (message) => `Operator mention: MR !47\n\n${message}`,
    createSession: () =>
      createOrJoinSession(
        operatorWork,
        OPERATOR_NAME,
        {
          agent: "repo.slopkit.dev/agency-operator:latest",
          backend: "nix",
          work: { prompt, context: { conversationId: OPERATOR_NAME } },
          workdir: { kind: "clone", url: CHAT_STACK_URL, ref: "main" },
        },
        { prompt, logSuffix: " (operator)" },
        { ...deps, client },
      ),
  };
}

/**
 * A client whose create answers `creating`, plus what the poll after it sees.
 *
 * The recovery ladder re-reads the session after each `sleep`, so this drives
 * that read: `"failed"` and `"running"` are the status the next read reports,
 * and `"creating"` never moves — the create that outlives its ready budget.
 */
function pendingCreateClient(movesTo: "failed" | "running" | "creating") {
  const byName = new Map<string, RuntimeSession>();
  const created: SessionCreateRequest[] = [];
  const deleted: string[] = [];
  const client: SessionClient = {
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
        status: "creating",
      });
      byName.set(input.name, next);
      return next;
    },
    async prompt() {},
    async resume(id) {
      const found = [...byName.values()].find((s) => s.id === id);
      if (!found) throw new Error(`resume ${id}: not found`);
      return { ...found, status: "idle" };
    },
    async delete(id) {
      deleted.push(id);
      for (const [name, s] of byName) if (s.id === id) byName.delete(name);
    },
  };
  /** The recovery's sleep: the read after it sees `movesTo`. */
  const sleep = async () => {
    if (movesTo === "creating") return;
    const current = [...byName.values()][0];
    if (current?.status === "creating") {
      byName.set(current.name as string, { ...current, status: movesTo });
    }
  };
  return { client, created, deleted, sleep };
}

describe("dispatchConversationSession", () => {
  it("resumes a stopped operator session and keeps its context", async () => {
    const existing = session({
      id: "sess-op",
      name: OPERATOR_NAME,
      agent: "repo.slopkit.dev/agency-operator:latest",
      status: "stopped",
    });
    const mock = mockClient([existing]);
    const deps = lifecycleDeps(mock.client);
    const result = await dispatchConversationSession(
      operatorWork,
      "have a look",
      operatorRole(mock.client, "have a look", deps),
      deps,
    );
    expect(result).toEqual({ id: "sess-op", action: "prompt" });
    expect(mock.resumed).toEqual(["sess-op"]);
    expect(mock.prompted).toHaveLength(1);
    expect(mock.prompted[0]?.id).toBe("sess-op");
    // The mention prompt the caller built is what the resumed session gets.
    expect(mock.prompted[0]?.prompt).toContain("Operator mention: MR !47");
    expect(mock.created).toEqual([]);
    expect(mock.deleted).toEqual([]);
  });

  it("delegates the create race to the existing session", async () => {
    const mock = mockClient();
    const deps = lifecycleDeps(mock.client);
    const existing = session({
      id: "op-raced",
      name: OPERATOR_NAME,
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
    const result = await dispatchConversationSession(
      operatorWork,
      "have a look",
      operatorRole(mock.client, "have a look", deps),
      deps,
    );
    // The race winner is reused, exactly as the steward path folds it in.
    expect(result).toEqual({ id: "op-raced", action: "create" });
    expect(mock.prompted).toHaveLength(1);
    expect(mock.prompted[0]?.id).toBe("op-raced");
  });

  it("skips the prompt when the raced session is still creating", async () => {
    const mock = mockClient();
    const deps = lifecycleDeps(mock.client);
    let lookups = 0;
    mock.client.getByName = async (name) => {
      mock.getByName.push(name);
      lookups += 1;
      return lookups === 1
        ? null
        : session({ id: "op-creating", name: OPERATOR_NAME, status: "creating" });
    };
    mock.client.create = async (input) => {
      mock.created.push(input);
      throw new Error("session name already exists");
    };
    const result = await dispatchConversationSession(
      operatorWork,
      "have a look",
      operatorRole(mock.client, "have a look", deps),
      deps,
    );
    expect(result).toEqual({ id: "op-creating", action: "create" });
    expect(mock.prompted).toEqual([]);
  });

  it("recreates when a prompt fails on a failed operator session", async () => {
    const existing = session({
      id: "op-dead",
      name: OPERATOR_NAME,
      status: "failed",
    });
    const mock = mockClient([existing]);
    const deps = lifecycleDeps(mock.client);
    mock.client.prompt = async () => {
      throw new Error("session is failed");
    };
    const result = await dispatchConversationSession(
      operatorWork,
      "have a look",
      operatorRole(mock.client, "have a look", deps),
      deps,
    );
    expect(result.action).toBe("create");
    expect(mock.deleted).toEqual(["op-dead"]);
    expect(mock.created).toHaveLength(1);
    expect(mock.created[0]?.agent).toBe(
      "repo.slopkit.dev/agency-operator:latest",
    );
  });

  it("recovers the operator create in the background when it stays creating", async () => {
    const { client, created, sleep } = pendingCreateClient("failed");
    const tasks: Promise<void>[] = [];
    const deps = lifecycleDeps(client, {
      sleep,
      createReadyTimeoutMs: 50,
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    const result = await dispatchConversationSession(
      operatorWork,
      "have a look",
      operatorRole(client, "have a look", deps),
      deps,
    );
    expect(result.action).toBe("create");
    await Promise.all(tasks);
    expect(created).toHaveLength(2);
    expect(created[1]?.agent).toBe("repo.slopkit.dev/agency-operator:latest");
  });

  it("recreates in the background when create stays creating then fails", async () => {
    const { client, created, deleted, sleep } = pendingCreateClient("failed");
    // Held, not started: dispatch must return with one create whether or not
    // the recovery has had a turn yet. Asserting before it runs is the proof
    // that the create did not block on the recovery.
    const tasks: Array<() => Promise<void>> = [];
    const deps = lifecycleDeps(client, {
      sleep,
      createReadyTimeoutMs: 50,
      scheduleRecover: (task) => {
        tasks.push(task);
      },
    });
    const result = await dispatchConversationSession(
      operatorWork,
      "have a look",
      operatorRole(client, "have a look", deps),
      deps,
    );
    expect(result.action).toBe("create");
    expect(created).toHaveLength(1);
    await Promise.all(tasks.map((task) => task()));
    expect(created).toHaveLength(2);
    expect(deleted).toEqual(["sess-1"]);
  });

  it("does not recreate when a creating session becomes running", async () => {
    const { client, created, deleted, sleep } = pendingCreateClient("running");
    const tasks: Promise<void>[] = [];
    const deps = lifecycleDeps(client, {
      sleep,
      createReadyTimeoutMs: 50,
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await dispatchConversationSession(
      operatorWork,
      "have a look",
      operatorRole(client, "have a look", deps),
      deps,
    );
    await Promise.all(tasks);
    expect(created).toHaveLength(1);
    expect(deleted).toEqual([]);
  });

  it("reports a create-ready timeout once and does not delete the session", async () => {
    const { client, created, deleted } = pendingCreateClient("creating");
    const notifyFailure = vi.fn(async () => undefined);
    const tasks: Promise<void>[] = [];
    const deps = lifecycleDeps(client, {
      createReadyTimeoutMs: 0,
      notifyFailure,
      scheduleRecover: (task) => {
        tasks.push(task());
      },
    });
    await dispatchConversationSession(
      operatorWork,
      "have a look",
      operatorRole(client, "have a look", deps),
      deps,
    );
    await Promise.all(tasks);
    expect(created).toHaveLength(1);
    expect(deleted).toEqual([]);
    // Undelivered, so the poster may cast ❌ beside its note; the module itself
    // holds no "already noted" state and asks for the report once.
    expect(notifyFailure).toHaveBeenCalledTimes(1);
    expect(notifyFailure).toHaveBeenCalledWith("Flue service ready timeout", {
      undelivered: true,
    });
  });
});

describe("wipeMrSessions", () => {
  it("wipes every session for the MR prefix", async () => {
    const mock = mockClient([
      session({ id: "a", name: "agency-42-3-developer" }),
      session({ id: "b", name: "agency-42-3-planner" }),
      session({ id: "c", name: "agency-99-1-developer" }),
    ]);
    const n = await wipeMrSessions(
      { client: mock.client, relayLog: () => {} },
      "42",
      3,
    );
    expect(n).toBe(2);
    expect(mock.deleted.sort()).toEqual(["a", "b"]);
  });
});
