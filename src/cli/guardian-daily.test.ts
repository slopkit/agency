import { describe, expect, it } from "vitest";
import { dispatchGuardianDaily } from "./guardian-daily.ts";

function fakeClient(existing: unknown, sessions: unknown[] = []) {
  const calls: string[] = [];
  return {
    calls,
    client: {
      getByName: async () => existing,
      list: async () => sessions,
      create: async (i: { name?: string; agent?: string }) => {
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
