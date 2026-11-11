import { describe, expect, it } from "vitest";
import { buildDailyPrompt, dispatchGuardianDaily } from "./guardian-daily.ts";
import { guardianDailyBriefing } from "../runtime/daily-briefings.ts";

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

  it("carries the briefing's own text, not a paraphrase of it", () => {
    // Compared to the value the system brief is built from: paraphrasing the
    // job in the wake turns this red.
    expect(buildDailyPrompt("slopkit/agency", "2026-10-04")).toContain(
      guardianDailyBriefing(),
    );
  });

  it("keeps the run framing the log needs", () => {
    expect(buildDailyPrompt("slopkit/agency", "2026-10-04")).toContain(
      "Daily guardian review for slopkit/agency on 2026-10-04.",
    );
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

describe("dispatchGuardianDaily supervisor reads", () => {
  it("retries a 522 from getByName and then creates the session", async () => {
    // The real sleep is replaced by the injected one so this stays a unit test;
    // the wrapper's own delays are covered in src/runtime/dispatch-retry.test.ts.
    const { client, calls } = fakeClient(null);
    let reads = 0;
    client.getByName = () => {
      reads++;
      if (reads === 1) {
        return Promise.reject(
          Object.assign(new Error("GET session x failed: 522"), { status: 522 }),
        );
      }
      return Promise.resolve(null);
    };
    const out = await dispatchGuardianDaily({
      ...base,
      client: client as never,
      retrySleep: () => Promise.resolve(),
    });
    expect(reads).toBe(2);
    expect(out.action).toBe("create");
    expect(calls).toContain("create:agency-guardian-42-2026-10-04");
  });

  it("does not retry prompt", async () => {
    const { client, promptCalls } = (() => {
      const calls: string[] = [];
      const fake = fakeClient({
        id: "day",
        name: "agency-guardian-42-2026-10-04",
        agent: "a",
        status: "running",
      });
      fake.client.prompt = () => {
        calls.push("prompt");
        return Promise.reject(
          Object.assign(new Error("POST prompt x failed: 522"), { status: 522 }),
        );
      };
      return { client: fake.client, promptCalls: calls };
    })();
    await expect(dispatchGuardianDaily({ ...base, client: client as never }))
      .rejects.toThrow(/522/);
    expect(promptCalls).toHaveLength(1);
  });

  it("does not retry create", async () => {
    const { client, createCalls } = (() => {
      const calls: string[] = [];
      const fake = fakeClient(null);
      fake.client.create = () => {
        calls.push("create");
        return Promise.reject(
          Object.assign(new Error("POST session failed: 522"), { status: 522 }),
        );
      };
      return { client: fake.client, createCalls: calls };
    })();
    await expect(dispatchGuardianDaily({ ...base, client: client as never }))
      .rejects.toThrow(/522/);
    expect(createCalls).toHaveLength(1);
  });
});
