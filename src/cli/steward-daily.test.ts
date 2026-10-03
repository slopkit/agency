import { describe, expect, it } from "vitest";
import { dispatchStewardDaily } from "./steward-daily.ts";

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
        return { stopReason: "end_turn", text: "" };
      },
      delete: async (id: string) => {
        calls.push(`delete:${id}`);
      },
    },
  };
}

const base = {
  date: "2026-10-03",
  agencyRepoUrl: "https://gitlab.techtailors.net/slopkit/agency.git",
  defaultBranch: "main",
  projectId: "42",
  projectPath: "slopkit/agency",
};

describe("dispatchStewardDaily", () => {
  it("creates when no session exists and prunes old ones", async () => {
    const { client, calls } = fakeClient(null, [
      {
        id: "old",
        name: "agency-steward-2026-09-01",
        agent: "a",
        status: "stopped",
      },
    ]);
    const out = await dispatchStewardDaily({ ...base, client: client as never });
    expect(out.action).toBe("create");
    expect(calls).toContain("create:agency-steward-2026-10-03");
    expect(out.pruned).toBe(1);
  });

  it("prompts an existing day session", async () => {
    const { client, calls } = fakeClient({
      id: "day",
      name: "agency-steward-2026-10-03",
      agent: "a",
      status: "running",
    });
    const out = await dispatchStewardDaily({ ...base, client: client as never });
    expect(out.action).toBe("prompt");
    expect(calls).toContain("prompt:day");
  });

  it("recreates a stopped same-day session (delete then create)", async () => {
    const { client, calls } = fakeClient({
      id: "stale",
      name: "agency-steward-2026-10-03",
      agent: "a",
      status: "stopped",
    });
    const out = await dispatchStewardDaily({ ...base, client: client as never });
    expect(out.action).toBe("create");
    expect(calls).toContain("delete:stale");
    expect(calls).toContain("create:agency-steward-2026-10-03");
    expect(calls.indexOf("delete:stale")).toBeLessThan(
      calls.indexOf("create:agency-steward-2026-10-03"),
    );
  });

  it("prunes only sessions strictly older than 7 days", async () => {
    const { client, calls } = fakeClient(null, [
      {
        id: "seven",
        name: "agency-steward-2026-09-26",
        agent: "a",
        status: "stopped",
      },
      {
        id: "eight",
        name: "agency-steward-2026-09-25",
        agent: "a",
        status: "stopped",
      },
    ]);
    const out = await dispatchStewardDaily({ ...base, client: client as never });
    expect(out.pruned).toBe(1);
    expect(calls).not.toContain("delete:seven");
    expect(calls).toContain("delete:eight");
  });
});
