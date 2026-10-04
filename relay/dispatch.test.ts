import { describe, expect, it, vi } from "vitest";
import type {
  CreateSessionInput,
  RuntimeSession,
} from "@slopkit/runtime-client";
import {
  agencyImageRef,
  agencySessionName,
  dispatchAgentWork,
  resolveCloneFromEnv,
  wipeMrSessions,
  type RuntimeApi,
} from "./dispatch.ts";
import type { AgentWork } from "../src/relay/types.ts";

function session(
  partial: Partial<RuntimeSession> & Pick<RuntimeSession, "id" | "name">,
): RuntimeSession {
  return {
    agent: "repo.slopkit.dev/agency-developer:latest",
    status: "running",
    ...partial,
  };
}

function mockClient(existing: RuntimeSession[] = []): {
  client: RuntimeApi;
  getByName: string[];
  created: CreateSessionInput[];
  prompted: Array<{ id: string; prompt: string }>;
  deleted: string[];
  listCalls: number;
} {
  const byName = new Map(
    existing.filter((s) => s.name).map((s) => [s.name as string, s]),
  );
  const getByName: string[] = [];
  const created: CreateSessionInput[] = [];
  const prompted: Array<{ id: string; prompt: string }> = [];
  const deleted: string[] = [];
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
    async create(input: CreateSessionInput) {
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
    deleted,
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

  it("creates a session when none exists", async () => {
    const mock = mockClient();
    const result = await dispatchAgentWork(work, {
      client: mock.client,
      resolveClone: async () => ({
        cloneUrl: "https://gitlab.example/g/p.git",
        branch: "feature/x",
      }),
    });
    expect(result.action).toBe("create");
    expect(mock.created).toHaveLength(1);
    expect(mock.created[0]).toMatchObject({
      name: "agency-42-3-developer",
      agent: "repo.slopkit.dev/agency-developer:latest",
      backend: "nix",
      workdir: {
        kind: "clone",
        url: "https://gitlab.example/g/p.git",
        ref: "feature/x",
      },
    });
    expect(mock.created[0]?.work?.prompt).toBe("please deepen auth");
    expect(mock.created[0]?.work?.event).toMatchObject({
      projectId: "42",
      mrIid: 3,
    });
    expect(mock.prompted).toEqual([]);
  });

  it("puts projectPath on the session event for memory group", async () => {
    const mock = mockClient();
    await dispatchAgentWork(
      { ...work, projectPath: "slopkit/child-app" },
      { client: mock.client },
    );
    expect(mock.created[0]?.work?.event).toMatchObject({
      projectPath: "slopkit/child-app",
    });
  });

  it("prompts an existing running session", async () => {
    const existing = session({
      id: "sess-live",
      name: "agency-42-3-developer",
      status: "running",
    });
    const mock = mockClient([existing]);
    const result = await dispatchAgentWork(work, { client: mock.client });
    expect(result).toEqual({ id: "sess-live", action: "prompt" });
    expect(mock.created).toEqual([]);
    expect(mock.prompted).toEqual([
      { id: "sess-live", prompt: "please deepen auth" },
    ]);
  });

  it("prompts a failed/stopped/suspended session instead of recreating", async () => {
    const existing = session({
      id: "sess-dead",
      name: "agency-42-3-developer",
      status: "failed",
    });
    const mock = mockClient([existing]);
    const result = await dispatchAgentWork(work, { client: mock.client });
    expect(result).toEqual({ id: "sess-dead", action: "prompt" });
    expect(mock.deleted).toEqual([]);
    expect(mock.created).toEqual([]);
    expect(mock.prompted).toEqual([
      { id: "sess-dead", prompt: "please deepen auth" },
    ]);
  });

  it("recreates only when prompt fails on a dead session", async () => {
    const existing = session({
      id: "sess-dead",
      name: "agency-42-3-developer",
      status: "stopped",
    });
    const mock = mockClient([existing]);
    mock.client.prompt = async () => {
      throw new Error("session not accepting prompts");
    };
    const result = await dispatchAgentWork(work, { client: mock.client });
    expect(result.action).toBe("create");
    expect(mock.deleted).toEqual(["sess-dead"]);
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
    expect(mock.created).toHaveLength(1);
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
      expect(mock.created[0]?.work?.event).toMatchObject({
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

  it("recreates in the background when create stays creating then fails", async () => {
    const byName = new Map<string, RuntimeSession>();
    const created: CreateSessionInput[] = [];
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
      async delete(id) {
        deleted.push(id);
        for (const [name, s] of byName) {
          if (s.id === id) byName.delete(name);
        }
      },
    };
    const tasks: Promise<void>[] = [];
    const result = await dispatchAgentWork(work, {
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
    expect(created).toHaveLength(1);
    await Promise.all(tasks);
    expect(created).toHaveLength(2);
    expect(deleted).toEqual(["sess-1"]);
  });

  it("does not recreate when a creating session becomes running", async () => {
    const byName = new Map<string, RuntimeSession>();
    const created: CreateSessionInput[] = [];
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
      async delete() {
        throw new Error("must not delete a running session");
      },
    };
    const tasks: Promise<void>[] = [];
    await dispatchAgentWork(work, {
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
        { ...work, mode: "document", role: "documenter" },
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
});
