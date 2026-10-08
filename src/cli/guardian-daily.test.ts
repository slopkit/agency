import { describe, expect, it } from "vitest";
import { buildDailyPrompt, dispatchGuardianDaily } from "./guardian-daily.ts";

function fakeClient(existing: unknown, sessions: unknown[] = []) {
  const calls: string[] = [];
  const creates: Array<{
    name?: string;
    agent?: string;
    work?: { context?: unknown; event?: unknown };
    env?: Record<string, string>;
  }> = [];
  return {
    calls,
    creates,
    client: {
      getByName: async () => existing,
      list: async () => sessions,
      create: async (i: {
        name?: string;
        agent?: string;
        work?: { context?: unknown; event?: unknown };
        env?: Record<string, string>;
      }) => {
        creates.push(i);
        calls.push(`create:${i.name}`);
        return { id: "new", name: i.name, agent: i.agent, status: "running" };
      },
      prompt: async (s: { id: string }) => {
        calls.push(`prompt:${s.id}`);
      },
      delete: async (id: string) => {
        calls.push(`delete:${id}`);
      },
    },
  };
}

const base = {
  date: "2026-10-04",
  repoUrl: "https://gitlab.techtailors.net/slopkit/protector-demo.git",
  defaultBranch: "main",
  projectId: "42",
  projectPath: "slopkit/protector-demo",
};

describe("buildDailyPrompt", () => {
  it("tells the guardian to align the protector layout first", () => {
    const prompt = buildDailyPrompt("slopkit/agency", "2026-10-04");
    expect(prompt).toContain("protector.stack.nix");
    expect(prompt).toContain("protector.expect.nix");
    expect(prompt).toContain("protector sync");
  });
});

describe("dispatchGuardianDaily", () => {
  it("creates a per-project day session and prunes old ones", async () => {
    const { client, calls } = fakeClient(null, [{
      id: "old",
      name: "agency-guardian-42-2026-09-01",
      agent: "a",
      status: "stopped",
    }]);
    const out = await dispatchGuardianDaily({ ...base, client: client as never });
    expect(out.action).toBe("create");
    expect(calls).toContain("create:agency-guardian-42-2026-10-04");
    expect(out.pruned).toBe(1);
  });
  it("sends the daily event as work.context (the runtime initialData field)", async () => {
    const { client, creates } = fakeClient(null);
    await dispatchGuardianDaily({ ...base, client: client as never });
    const work = creates[0]?.work as {
      context?: Record<string, unknown>;
      event?: unknown;
    };
    expect(work.context).toMatchObject({
      projectId: "42",
      projectPath: "slopkit/protector-demo",
      role: "guardian",
      date: "2026-10-04",
      mode: "daily",
    });
    expect(work.event).toBeUndefined();
  });
  it("forwards the guardian PAT as create-time env", async () => {
    const { client, creates } = fakeClient(null);
    await dispatchGuardianDaily({
      ...base,
      client: client as never,
      env: { GITLAB_TOKEN: "guardian-pat" },
    });
    expect(creates[0]?.env).toEqual({ GITLAB_TOKEN: "guardian-pat" });
  });
  it("prompts an existing day session", async () => {
    const { client, calls } = fakeClient({
      id: "day",
      name: "agency-guardian-42-2026-10-04",
      agent: "a",
      status: "running",
    });
    const out = await dispatchGuardianDaily({ ...base, client: client as never });
    expect(out.action).toBe("prompt");
    expect(calls).toContain("prompt:day");
  });
  it("prunes only sessions older than 7 days at the boundary", async () => {
    const { client, calls } = fakeClient(null, [
      {
        id: "older",
        name: "agency-guardian-42-2026-09-26",
        agent: "a",
        status: "stopped",
      },
      {
        id: "boundary",
        name: "agency-guardian-42-2026-09-27",
        agent: "a",
        status: "stopped",
      },
    ]);
    const out = await dispatchGuardianDaily({ ...base, client: client as never });
    expect(out.pruned).toBe(1);
    expect(calls).toContain("delete:older");
    expect(calls).not.toContain("delete:boundary");
  });
});
