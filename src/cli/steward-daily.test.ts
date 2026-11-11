import { describe, expect, it } from "vitest";
import { buildDailyPrompt, dispatchStewardDaily } from "./steward-daily.ts";
import { dispatchLine, reportDispatchError } from "../runtime/daily-session.ts";
import { stewardCreateEnv } from "../runtime/steward-env.ts";
import { stewardDailyBriefing } from "../runtime/daily-briefings.ts";

function fakeClient(existing: unknown, sessions: unknown[] = []) {
  const calls: string[] = [];
  const inputs: Array<{
    name?: string;
    agent?: string;
    env?: unknown;
    work?: { context?: unknown; event?: unknown };
  }> = [];
  return {
    calls,
    inputs,
    client: {
      getByName: async () => existing,
      list: async () => sessions,
      create: async (i: {
        name?: string;
        agent?: string;
        env?: Record<string, string>;
        work?: { context?: unknown; event?: unknown };
      }) => {
        calls.push(`create:${i.name}`);
        inputs.push(i);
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

/** This run's session, live so the dispatch prompts it. */
function daySession(status: string) {
  return { id: "day", name: "agency-steward-2026-10-03", agent: "a", status };
}

/** Cloudflare's read timeout: the call may well have reached the runtime. */
function edgeTimeout(what: "prompt" | "create") {
  return Object.assign(new Error(`POST ${what} session failed: 524`), {
    status: 524,
  });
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

  it("sends the daily event as work.context (the runtime initialData field)", async () => {
    const { client, inputs } = fakeClient(null);
    await dispatchStewardDaily({ ...base, client: client as never });
    const work = inputs[0]?.work as {
      context?: Record<string, unknown>;
      event?: unknown;
    };
    expect(work.context).toMatchObject({
      projectId: "42",
      projectPath: "slopkit/agency",
      role: "steward",
      date: "2026-10-03",
      mode: "daily",
    });
    expect(work.event).toBeUndefined();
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

  it("passes create-time env to the session", async () => {
    const { client, inputs } = fakeClient(null);
    await dispatchStewardDaily({
      ...base,
      client: client as never,
      env: { BRAVE_API_KEY: "brave-x", GITLAB_TOKEN: "pat" },
    });
    expect(inputs[0]?.env).toEqual({
      BRAVE_API_KEY: "brave-x",
      GITLAB_TOKEN: "pat",
    });
  });
});

describe("buildDailyPrompt", () => {
  it("carries the briefing's own text, not a paraphrase of it", () => {
    expect(buildDailyPrompt("2026-10-03", { pipelineId: "77231" })).toContain(
      stewardDailyBriefing(),
    );
  });

  it("names the pipeline and its scheduled time when the run is known", () => {
    const prompt = buildDailyPrompt("2026-10-03", {
      pipelineId: "77231",
      scheduledAt: "2026-11-04T05:03:00Z",
    });
    expect(prompt).toContain("pipeline 77231");
    expect(prompt).toContain("scheduled 2026-11-04T05:03:00Z");
    expect(prompt).toContain("stalled-merges and cleanup");
  });

  it("omits the sentence rather than printing pipeline=undefined", () => {
    const prompt = buildDailyPrompt("2026-10-03");
    expect(prompt).toBe(buildDailyPrompt("2026-10-03", {}));
    expect(prompt).not.toContain("pipeline");
    expect(prompt).not.toContain("undefined");
  });

  it("names the pipeline without a schedule time when only the id is known", () => {
    const prompt = buildDailyPrompt("2026-10-03", { pipelineId: "9" });
    expect(prompt).toContain(
      "This review belongs to pipeline 9: read that run's stalled-merges and cleanup jobs first.",
    );
  });
});

describe("dispatchStewardDaily supervisor reads", () => {
  it("retries a 522 from getByName and still creates the session", async () => {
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
    const out = await dispatchStewardDaily({
      ...base,
      client: client as never,
      retrySleep: () => Promise.resolve(),
    });
    expect(reads).toBe(2);
    expect(out.action).toBe("create");
    expect(calls).toContain("create:agency-steward-2026-10-03");
  });

  it("puts the run into the created session's prompt", async () => {
    const { client, inputs } = fakeClient(null);
    await dispatchStewardDaily({
      ...base,
      client: client as never,
      pipelineId: "77231",
      scheduledAt: "2026-11-04T05:03:00Z",
    });
    const work = inputs[0]?.work as { prompt?: string };
    expect(work.prompt).toContain("pipeline 77231");
    expect(work.prompt).toContain("scheduled 2026-11-04T05:03:00Z");
  });

  it("retries a 522 from delete, so one bad prune does not lose the night's run", async () => {
    const { client, calls } = fakeClient({
      id: "stale",
      name: "agency-steward-2026-10-03",
      agent: "a",
      status: "stopped",
    });
    let deletes = 0;
    client.delete = (id: string) => {
      calls.push(`delete:${id}`);
      deletes++;
      return deletes === 1
        ? Promise.reject(
          Object.assign(new Error("DELETE session failed: 522"), { status: 522 }),
        )
        : Promise.resolve();
    };
    const out = await dispatchStewardDaily({
      ...base,
      client: client as never,
      retrySleep: () => Promise.resolve(),
    });
    expect(deletes).toBe(2);
    expect(out.action).toBe("create");
  });

  it("sends a timed-out create once, then reads the session back", async () => {
    const { client } = fakeClient(null);
    let creates = 0;
    client.create = () => {
      creates++;
      return Promise.reject(edgeTimeout("create"));
    };
    let reads = 0;
    client.getByName = async () => (reads++ === 0 ? null : { ...daySession("running"), id: "new" });
    const out = await dispatchStewardDaily({
      ...base,
      client: client as never,
      pipeline: "17149",
    });
    expect(creates).toBe(1);
    expect(out.verdict).toBe("verified-started");
    expect(dispatchLine(out)).toBe(
      "steward-daily create id=new pruned=0 verdict=verified-started",
    );
  });

  it("prints one line, not a stack, for a dispatch it cannot confirm", async () => {
    const { client } = fakeClient(daySession("running"));
    client.prompt = () => Promise.reject(edgeTimeout("prompt"));
    let reads = 0;
    client.getByName = async () => (reads++ === 0 ? daySession("running") : null);
    const error = await dispatchStewardDaily({
      ...base,
      client: client as never,
      pipeline: "17149",
    }).catch((e: unknown) => e);
    const lines: unknown[] = [];
    reportDispatchError(error, (line) => lines.push(line));
    expect(lines).toEqual([
      "steward-daily prompt unconfirmed session=agency-steward-2026-10-03 pipeline=17149: the call answered 524 and no session exists under that name, so the turn did not start",
    ]);
  });

  it("prints a verdict on the line every dispatch already writes", async () => {
    const { client } = fakeClient(daySession("running"));
    const out = await dispatchStewardDaily({ ...base, client: client as never });
    expect(dispatchLine(out)).toBe(
      "steward-daily prompt id=day pruned=0 verdict=accepted",
    );
    const created = await dispatchStewardDaily({
      ...base,
      client: fakeClient(null).client as never,
    });
    expect(dispatchLine(created)).toBe(
      "steward-daily create id=new pruned=0 verdict=accepted",
    );
  });

  it("names the pipeline and status of a rejected prompt, and reads nothing back", async () => {
    const { client } = fakeClient(daySession("running"));
    client.prompt = () =>
      Promise.reject(
        Object.assign(new Error("POST prompt session failed: 401"), { status: 401 }),
      );
    let reads = 0;
    client.getByName = async () => {
      reads++;
      return daySession("running");
    };
    await expect(
      dispatchStewardDaily({ ...base, client: client as never, pipeline: "17149" }),
    ).rejects.toThrow(
      /steward-daily prompt rejected session=agency-steward-2026-10-03 pipeline=17149 status=401: the runtime refused the request, so no read was made/,
    );
    expect(reads).toBe(1);
  });
});

describe("stewardCreateEnv", () => {
  it("maps the layer secret and the steward PAT", () => {
    expect(
      stewardCreateEnv({
        BRAVE_API_KEY: "b",
        KIT_TOKEN_STEWARD: "pat",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      BRAVE_API_KEY: "b",
      GITLAB_TOKEN: "pat",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });

  it("forwards an explicit GITLAB_HOST", () => {
    expect(
      stewardCreateEnv({
        KIT_TOKEN_STEWARD: "pat",
        GITLAB_HOST: "gitlab.example",
      } as NodeJS.ProcessEnv),
    ).toEqual({ GITLAB_TOKEN: "pat", GITLAB_HOST: "gitlab.example" });
  });

  it("returns undefined when nothing is available", () => {
    expect(stewardCreateEnv({} as NodeJS.ProcessEnv)).toBeUndefined();
  });

  it("forwards the memory group from KIT_MEMORY_GROUP or CI_PROJECT_NAMESPACE", () => {
    expect(
      stewardCreateEnv({
        KIT_TOKEN_STEWARD: "pat",
        KIT_MEMORY_GROUP: "slopkit",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_MEMORY_GROUP: "slopkit",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
    expect(
      stewardCreateEnv({
        KIT_TOKEN_STEWARD: "pat",
        CI_PROJECT_NAMESPACE: "slopkit",
      } as NodeJS.ProcessEnv),
    ).toEqual({
      GITLAB_TOKEN: "pat",
      KIT_MEMORY_GROUP: "slopkit",
      GITLAB_HOST: "gitlab.techtailors.net",
    });
  });
});
