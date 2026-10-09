import { describe, expect, it, vi } from "vitest";
import type { RuntimeSession } from "@slopkit/runtime-client";
import {
  agencyImageRef,
  agencySessionName,
  dispatchAgentWork,
  resolveCloneFromEnv,
  roleSessionEnv,
  wipeMrSessions,
  type CreateSessionInputWithEnv,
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
  created: CreateSessionInputWithEnv[];
  prompted: Array<{ id: string; prompt: string }>;
  triggered: Array<import("./dispatch.ts").TriggerInput>;
  deleted: string[];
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

  it("notes the MR and rethrows when a dispatch cannot be delivered", async () => {
    const mock = mockClient();
    mock.client.trigger = async () => {
      throw new Error("Rig 502");
    };
    const notifyFailure = vi.fn(async () => undefined);
    await expect(
      dispatchAgentWork(work, { client: mock.client, notifyFailure }),
    ).rejects.toThrow("Rig 502");
    expect(notifyFailure).toHaveBeenCalledWith({
      projectId: "42",
      mrIid: 3,
      role: "developer",
      message: "Dispatch to developer failed: Rig 502",
    });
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

  it("notes the MR when a create-ready session times out", async () => {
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
        async trigger(input) {
          return { ok: true, status: 202, session: input.sessionName };
        },
        async delete() {
          throw new Error("must not delete a still-creating session");
        },
      };
      const notifyFailure = vi.fn(async () => undefined);
      const tasks: Promise<void>[] = [];
      await dispatchAgentWork(stewardWork, {
        client,
        notifyFailure,
        createReadyTimeoutMs: 0,
        scheduleRecover: (task) => {
          tasks.push(task());
        },
      });
      await Promise.all(tasks);
      expect(created).toHaveLength(1);
      expect(notifyFailure).toHaveBeenCalledWith({
        projectId: "99",
        mrIid: 7,
        role: "steward",
        message: "Dispatch to steward failed: Flue service ready timeout",
      });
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
      const tasks: Promise<void>[] = [];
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
          tasks.push(task());
        },
      });
      expect(result.action).toBe("create");
      expect(created).toHaveLength(1);
      await Promise.all(tasks);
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
