import { describe, expect, it } from "vitest";
import {
  buildDailyPrompt,
  dispatchStewardDaily,
  parseArgs,
  recoveryPrompt,
  runStewardDaily,
  USAGE,
  WATCH_POLL_S,
  WATCH_WINDOW_S,
  watchStewardRun,
} from "./steward-daily.ts";
import {
  DispatchUnconfirmedError,
  dispatchExitCode,
  dispatchLine,
  reportDispatchError,
} from "../runtime/daily-session.ts";
import { stewardCreateEnv } from "../runtime/steward-env.ts";
import { stewardDailyBriefing } from "../runtime/daily-briefings.ts";
import { pagePath, stewardPageReader } from "../runtime/steward-page.ts";
import { stewardConversationId } from "../agent-ci/conversation-id.ts";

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

const DAY = "2026-11-28";

/**
 * The real page reader over a stub transport, so the classes the watch acts on
 * come from the same code the guard's job runs.
 */
function pageReader(codes: (number | Error)[]) {
  const calls: string[] = [];
  let i = 0;
  const fetchImpl = async (input: string | URL | Request) => {
    calls.push(String(input));
    const code = codes[Math.min(i++, codes.length - 1)];
    if (code instanceof Error) throw code;
    return new Response(code === 200 ? "page" : "", { status: code });
  };
  return {
    calls,
    readPage: stewardPageReader(
      { GITLAB_HOST: "gitlab.example", GITLAB_TOKEN: "t" },
      fetchImpl,
    ),
  };
}

/**
 * One client for the whole job: the dispatch reads, creates and prompts, then
 * the watch reads and prompts the same session.
 */
function dailyClient(opts: {
  /** `getByName` answers in order, last repeating; `null` is no session. */
  statuses: Array<string | null | Error>;
  /** Per prompt call; an `Error` is thrown, an absent entry is accepted. */
  promptResults?: unknown[];
  /** Per create call; an `Error` is thrown, an absent entry succeeds. */
  createErrors?: Array<Error | undefined>;
  /** Per delete call; an `Error` is thrown, an absent entry succeeds. */
  deleteErrors?: Array<Error | undefined>;
}) {
  const calls: string[] = [];
  const prompts: string[] = [];
  const inputs: Array<Record<string, unknown>> = [];
  const readIds: string[] = [];
  let reads = 0;
  let sent = 0;
  let creates = 0;
  let deletes = 0;
  // The fake keys sessions by name: create hands out a fresh id and later
  // reads see that replacement, not the failed session it replaced.
  let currentId: string | null = null;
  const client = {
    getByName: async (name: string) => {
      calls.push(`getByName:${name}`);
      const status = opts.statuses[Math.min(reads++, opts.statuses.length - 1)];
      if (status instanceof Error) throw status;
      if (status === null) return null;
      const id = currentId ?? "day";
      readIds.push(id);
      return { id, name, agent: "agent", status };
    },
    list: async () => {
      calls.push("list");
      return [];
    },
    create: async (input: Record<string, unknown> & { name?: string; agent: string }) => {
      calls.push(`create:${input.name}`);
      inputs.push(input);
      const error = opts.createErrors?.[creates];
      creates++;
      if (error) throw error;
      const id = `new-${creates}`;
      currentId = id;
      return { id, name: input.name, agent: input.agent, status: "running" };
    },
    prompt: async (session: { id: string }, prompt: string) => {
      calls.push(`prompt:${session.id}`);
      prompts.push(prompt);
      const result = opts.promptResults?.[sent++];
      if (result instanceof Error) throw result;
      return { stopReason: "end_turn", text: "" };
    },
    delete: async (id: string) => {
      calls.push(`delete:${id}`);
      const error = opts.deleteErrors?.[deletes];
      deletes++;
      if (error) throw error;
      if (id === currentId) currentId = null;
    },
  };
  return { client, calls, prompts, inputs, readIds };
}

function harness() {
  const lines: string[] = [];
  const sleeps: number[] = [];
  return {
    lines,
    sleeps,
    log: (...a: unknown[]) => {
      lines.push(a.join(" "));
    },
    sleep: async (ms: number) => {
      sleeps.push(ms);
    },
  };
}

const runBase = {
  agencyRepoUrl: "https://gitlab.techtailors.net/slopkit/agency.git",
  defaultBranch: "main",
  projectId: "42",
  projectPath: "slopkit/agency",
};

describe("watchStewardRun", () => {
  it("ends on a page that is already present, without reading the session", async () => {
    const pages = pageReader([200]);
    const d = dailyClient({ statuses: ["running"] });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out).toEqual({ page: "present", prompted: 0, replaced: 0, polls: 1 });
    expect(d.calls).toEqual([]);
    expect(h.sleeps).toEqual([]);
    expect(h.lines).toEqual([
      `watch page attempt 1 200 present ${pagePath(DAY)}`,
      "watch page=present prompted=0 replaced=0",
    ]);
  });

  it("waits out a working session and names the status it last saw", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: ["running"] });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out).toEqual({
      page: "missing",
      session: "running",
      prompted: 0,
      replaced: 0,
      polls: 48,
    });
    expect(d.prompts).toEqual([]);
    expect(h.sleeps).toHaveLength(47);
    expect(h.sleeps.every((ms) => ms === WATCH_POLL_S * 1000)).toBe(true);
    expect(h.lines.at(-1)).toBe("watch page=missing session=running prompted=0 replaced=0");
  });

  it("reads a creating session as working, the relay's own rule", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: ["creating"] });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out).toMatchObject({ session: "creating", prompted: 0, replaced: 0 });
    expect(d.prompts).toEqual([]);
    expect(d.calls.filter((c) => c.startsWith("delete") || c.startsWith("create")))
      .toEqual([]);
  });

  it("prompts an idle session once, names the page, and reads again after it", async () => {
    const pages = pageReader([404, 404, 200]);
    const d = dailyClient({ statuses: ["idle"] });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out).toEqual({
      page: "present",
      session: "idle",
      prompted: 1,
      replaced: 0,
      polls: 3,
    });
    expect(d.calls.filter((c) => c.startsWith("delete") || c.startsWith("create")))
      .toEqual([]);
    expect(d.prompts).toEqual([recoveryPrompt(DAY)]);
    expect(d.prompts[0]).toContain("roles/steward/daily/2026-11-28.md");
    expect(d.prompts[0]).toContain("continue the review");
    // The page was read after the turn was asked to work on it.
    expect(pages.calls).toHaveLength(3);
    expect(h.lines.findIndex((l) => l.startsWith("watch prompt=accepted"))).toBeLessThan(
      h.lines.indexOf(`watch page attempt 3 200 present ${pagePath(DAY)}`),
    );
  });

  it("prompts once when a working session goes idle, not once per poll", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: ["running", "running", "idle"] });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.prompted).toBe(1);
    expect(d.prompts).toHaveLength(1);
    expect(out.polls).toBe(48);
  });

  it("prompts nothing on a session read that throws, and reads again next poll", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: [new Error("ECONNRESET"), "idle"] });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out).toMatchObject({ session: "idle", prompted: 1, replaced: 0 });
    expect(d.prompts).toHaveLength(1);
    const unreadable = h.lines.indexOf("watch session=unreadable error=ECONNRESET");
    expect(unreadable).toBeGreaterThanOrEqual(0);
    expect(unreadable).toBeLessThan(
      h.lines.findIndex((l) => l.startsWith("watch prompt=accepted")),
    );
  });

  it("reads a throwing page read as could-not-read, never as a missing page", async () => {
    const pages = pageReader([new Error("ECONNRESET")]);
    const d = dailyClient({ statuses: ["idle"] });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out).toEqual({ page: "could-not-read", prompted: 0, replaced: 0, polls: 48 });
    expect(d.calls).toEqual([]);
    expect(d.prompts).toEqual([]);
    expect(h.lines[0]).toBe(
      `watch page attempt 1 ECONNRESET could-not-read ${pagePath(DAY)}`,
    );
    expect(h.lines.at(-1)).toBe("watch page=could-not-read prompted=0 replaced=0");
  });

  it("ends on a 403 without prompting: a page it cannot see is no proof it is absent", async () => {
    const pages = pageReader([403]);
    const d = dailyClient({ statuses: ["idle"] });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out).toEqual({ page: "cannot-read", prompted: 0, replaced: 0, polls: 1 });
    expect(d.calls).toEqual([]);
    expect(h.sleeps).toEqual([]);
    expect(h.lines.at(-1)).toBe("watch page=cannot-read prompted=0 replaced=0");
  });

  it("reports an absent session and prompts nothing", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: [null] });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out).toEqual({
      page: "missing",
      session: "absent",
      prompted: 0,
      replaced: 0,
      polls: 48,
    });
    expect(d.prompts).toEqual([]);
    expect(h.lines[1]).toBe("watch session=absent name=agency-steward-2026-11-28");
    expect(d.calls.every((c) => c.startsWith("getByName:"))).toBe(true);
  });

  it("reports a failed session and acts nothing without create inputs", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: ["failed"] });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out).toEqual({
      page: "missing",
      session: "failed",
      prompted: 0,
      replaced: 0,
      polls: 48,
    });
    expect(d.prompts).toEqual([]);
    expect(d.calls.every((c) => c.startsWith("getByName:"))).toBe(true);
    expect(h.lines.some((l) => l.startsWith("watch replace="))).toBe(false);
  });

  it("prompts a stopped session once and never deletes or creates", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: ["stopped"] });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out).toMatchObject({ session: "stopped", prompted: 1, replaced: 0 });
    expect(d.prompts).toHaveLength(1);
    expect(d.calls.filter((c) => c.startsWith("delete") || c.startsWith("create")))
      .toEqual([]);
  });

  it.each([
    "FlueError: dispatch(...) failed: Provider is not configured: deepseek",
    "402 Insufficient Balance (insufficient_balance_error)",
  ])(
    "ends the watch on the poll whose recovery prompt was refused with %s",
    async (message) => {
      const pages = pageReader([404]);
      const d = dailyClient({
        statuses: ["idle"],
        promptResults: [new Error(message)],
      });
      const h = harness();
      const error = await watchStewardRun({
        date: DAY,
        client: d.client,
        readPage: pages.readPage,
        log: h.log,
        sleep: h.sleep,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DispatchUnconfirmedError);
      expect((error as DispatchUnconfirmedError).kind).toBe("refused");
      expect((error as Error).message).toContain(message);
      expect(dispatchExitCode(error)).toBe(1);
      // Stopped on that poll: no sleep and no further page read.
      expect(pages.calls).toHaveLength(1);
      expect(h.sleeps).toEqual([]);
      expect(
        h.lines.some((l) =>
          l.startsWith("watch prompt=refused") && l.includes(message)
        ),
      ).toBe(true);
    },
  );

  it("keeps polling to the end of its window on an ordinary refused prompt", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({
      statuses: ["idle"],
      promptResults: [
        Object.assign(new Error("prompt failed: 400"), { status: 400 }),
      ],
    });
    const h = harness();
    const out = await watchStewardRun({
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out).toEqual({
      page: "missing",
      session: "idle",
      prompted: 0,
      replaced: 0,
      polls: 48,
    });
    expect(pages.calls).toHaveLength(48);
    expect(d.prompts).toHaveLength(1);
    expect(h.lines.filter((l) => l.startsWith("watch prompt=refused"))).toHaveLength(1);
  });
});

describe("runStewardDaily", () => {
  it("ends with one closing line and reports a page that arrives on its own", async () => {
    const pages = pageReader([404, 200]);
    const d = dailyClient({ statuses: [null, "running"] });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.dispatch.action).toBe("create");
    expect(out.watch).toEqual({
      page: "present",
      session: "running",
      prompted: 0,
      replaced: 0,
      polls: 2,
    });
    expect(h.lines.at(-1)).toBe("watch page=present session=running prompted=0 replaced=0");
  });

  it("does not count the dispatch's own prompt as the watch's", async () => {
    // The dispatch found a live session and prompted it; the turn then works.
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: ["idle", "running"] });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.dispatch.action).toBe("prompt");
    expect(out.watch.prompted).toBe(0);
    expect(d.prompts).toHaveLength(1);
  });

  it("prompts when the session the dispatch prompted ends without the page", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: ["idle", "idle"] });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch).toMatchObject({ session: "idle", prompted: 1, replaced: 0 });
    expect(d.prompts).toHaveLength(2);
  });

  it("replaces a failed session after a refused prompt, counts no prompt", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({
      statuses: ["idle", "idle", "failed"],
      promptResults: [undefined, Object.assign(new Error("prompt failed: 400"), { status: 400 })],
    });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch).toEqual({
      page: "missing",
      session: "failed",
      prompted: 0,
      replaced: 1,
      polls: 48,
    });
    expect(h.lines.filter((l) => l.startsWith("watch prompt=refused"))).toHaveLength(1);
    expect(d.calls.filter((c) => c === "delete:day")).toEqual(["delete:day"]);
    expect(d.calls.filter((c) => c.startsWith("create"))).toEqual([
      `create:agency-steward-${DAY}`,
    ]);
  });

  it.each([
    ["Provider is not configured: deepseek", "Provider is not configured: deepseek"],
    ["402 Insufficient Balance", "Insufficient Balance"],
  ])(
    "exits 1 with the provider's answer when the watch's recovery prompt is refused with %s",
    async (providerError, expected) => {
      const pages = pageReader([404]);
      const d = dailyClient({
        statuses: ["idle", "idle"],
        promptResults: [undefined, new Error(providerError)],
      });
      const h = harness();
      const error = await runStewardDaily({
        ...runBase,
        date: DAY,
        client: d.client,
        readPage: pages.readPage,
        log: h.log,
        sleep: h.sleep,
      }).catch((e: unknown) => e);
      expect(error).toBeInstanceOf(DispatchUnconfirmedError);
      expect(dispatchExitCode(error)).toBe(1);
      expect((error as Error).message).toContain(expected);
      expect(pages.calls).toHaveLength(1);
      expect(h.sleeps).toEqual([]);
      const lines: unknown[] = [];
      reportDispatchError(error, (line) => lines.push(line));
      expect(lines).toHaveLength(1);
      expect(String(lines[0])).toContain(expected);
      expect(d.prompts).toHaveLength(2);
    },
  );

  it("keeps the watch waiting and the job green on an ordinary refused prompt", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({
      statuses: ["idle", "idle"],
      promptResults: [
        undefined,
        Object.assign(new Error("prompt failed: 400"), { status: 400 }),
      ],
    });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch).toEqual({
      page: "missing",
      session: "idle",
      prompted: 0,
      replaced: 0,
      polls: 48,
    });
    expect(pages.calls).toHaveLength(48);
  });

  it("redacts the role token from the watch's printed provider line", async () => {
    const token = "glpat-steward-secret-token";
    const pages = pageReader([404]);
    const d = dailyClient({
      statuses: ["idle", "idle"],
      promptResults: [
        undefined,
        new Error(`Provider is not configured: deepseek (${token})`),
      ],
    });
    const h = harness();
    const error = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      env: { GITLAB_TOKEN: token },
      log: h.log,
      sleep: h.sleep,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(DispatchUnconfirmedError);
    expect(h.lines.join("\n")).not.toContain(token);
    expect(h.lines.some((l) => l.includes("[redacted]"))).toBe(true);
    expect((error as Error).message).not.toContain(token);
    expect((error as Error).message).toContain("[redacted]");
  });

  it("writes no watch output for a dispatch that produced no session", async () => {
    const pages = pageReader([200]);
    const d = dailyClient({
      statuses: [null],
      createErrors: [Object.assign(new Error("create failed: 401"), { status: 401 })],
    });
    const h = harness();
    const error = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    }).catch((e: unknown) => e);
    expect(error).toBeInstanceOf(Error);
    expect((error as Error).message).toContain("create rejected");
    // No receipt, no watch lines, no watch window: the refusal exits at once.
    expect(h.lines).toEqual([]);
    expect(pages.calls).toEqual([]);
    expect(h.sleeps).toEqual([]);
    // The refusal keeps the exit code it always had.
    expect(dispatchExitCode(error)).toBe(1);
  });

  it("watches the day it dispatched across UTC midnight", async () => {
    let clock = Date.parse("2026-11-30T23:59:50Z");
    const pages = pageReader([404, 404, 200]);
    const d = dailyClient({ statuses: [null, "running"] });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      client: d.client,
      readPage: pages.readPage,
      now: () => new Date(clock),
      sleep: async (ms: number) => {
        h.sleeps.push(ms);
        clock += ms;
      },
      log: h.log,
    });
    expect(d.calls).toContain("create:agency-steward-2026-11-30");
    expect(pages.calls.every((url) => url.includes("2026-11-30.md"))).toBe(true);
    expect(out.watch.polls).toBe(3);
    // The clock crossed midnight while the watch ran, and the watch kept its day.
    expect(clock).toBeGreaterThan(Date.parse("2026-12-01T00:00:00Z"));
  });

  it("deletes and replaces a failed session once without prompting", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: [null, "failed"] });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch).toEqual({
      page: "missing",
      session: "failed",
      prompted: 0,
      replaced: 1,
      polls: 48,
    });
    expect(d.prompts).toEqual([]);
    // The watch replaced the session the dispatch created; the later polls
    // read the new one and start no third session.
    expect(d.calls.filter((c) => c === "delete:new-1")).toEqual(["delete:new-1"]);
    expect(d.calls.filter((c) => c.startsWith("delete"))).toHaveLength(1);
    expect(d.calls.filter((c) => c.startsWith("create"))).toEqual([
      `create:agency-steward-${DAY}`,
      `create:agency-steward-${DAY}`,
    ]);
    expect(d.readIds.at(-1)).toBe("new-2");
    expect(h.lines).toContain("watch replace=accepted id=new-2");
    expect(h.lines.at(-1)).toBe(
      "watch page=missing session=failed prompted=0 replaced=1",
    );
  });

  it("replaces a working session that later fails once", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: [null, "running", "failed"] });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch).toMatchObject({
      session: "failed",
      prompted: 0,
      replaced: 1,
    });
    expect(d.calls.filter((c) => c.startsWith("delete"))).toEqual(["delete:new-1"]);
    expect(d.calls.filter((c) => c.startsWith("create"))).toHaveLength(2);
    expect(d.prompts).toEqual([]);
  });

  it("replaces an absent session with create inputs once and deletes nothing", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: [null, null] });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch).toEqual({
      page: "missing",
      session: "absent",
      prompted: 0,
      replaced: 1,
      polls: 48,
    });
    expect(d.calls.filter((c) => c.startsWith("delete"))).toEqual([]);
    expect(d.calls.filter((c) => c.startsWith("create"))).toEqual([
      `create:agency-steward-${DAY}`,
      `create:agency-steward-${DAY}`,
    ]);
    expect(d.inputs[1]).toEqual(d.inputs[0]);
    expect(h.lines).toContain("watch replace=accepted id=new-2");
  });

  it("starts no second replacement when the fresh session stays failed", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: [null, "failed"] });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch.replaced).toBe(1);
    expect(d.calls.filter((c) => c.startsWith("delete"))).toHaveLength(1);
    expect(d.calls.filter((c) => c.startsWith("create"))).toHaveLength(2);
    expect(d.readIds.at(-1)).toBe("new-2");
  });

  it("names a refused replacement and starts no second one", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({
      statuses: [null, "failed"],
      createErrors: [undefined, Object.assign(new Error("create failed: 401"), { status: 401 })],
    });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch).toEqual({
      page: "missing",
      session: "failed",
      prompted: 0,
      replaced: 0,
      polls: 48,
    });
    expect(d.calls.filter((c) => c.startsWith("delete"))).toHaveLength(1);
    expect(d.calls.filter((c) => c.startsWith("create"))).toHaveLength(2);
    expect(h.lines.filter((l) => l === "watch replace=refused")).toHaveLength(1);
    expect(h.lines.at(-1)).toBe(
      "watch page=missing session=failed prompted=0 replaced=0",
    );
  });

  it("names an unconfirmed replacement create", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({
      statuses: [null, "failed", null],
      createErrors: [undefined, new TypeError("fetch failed")],
    });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch).toMatchObject({ replaced: 0, prompted: 0 });
    expect(d.calls.filter((c) => c.startsWith("delete"))).toHaveLength(1);
    expect(d.calls.filter((c) => c.startsWith("create"))).toHaveLength(2);
    expect(h.lines.filter((l) => l === "watch replace=unconfirmed")).toHaveLength(1);
  });

  it("stops before create when the delete is refused", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({
      statuses: [null, "failed"],
      deleteErrors: [Object.assign(new Error("delete failed: 401"), { status: 401 })],
    });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch).toMatchObject({ session: "failed", replaced: 0, prompted: 0 });
    expect(d.calls.filter((c) => c.startsWith("delete"))).toEqual(["delete:new-1"]);
    // Only the dispatch's create ran; the replacement stopped at the delete.
    expect(d.calls.filter((c) => c.startsWith("create"))).toHaveLength(1);
    expect(h.lines.filter((l) => l === "watch replace=refused")).toHaveLength(1);
  });

  it("stops before create when the delete is unconfirmed", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({
      statuses: [null, "failed"],
      deleteErrors: [new TypeError("fetch failed")],
    });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch).toMatchObject({ session: "failed", replaced: 0, prompted: 0 });
    expect(d.calls.filter((c) => c.startsWith("delete"))).toEqual(["delete:new-1"]);
    expect(d.calls.filter((c) => c.startsWith("create"))).toHaveLength(1);
    expect(h.lines.filter((l) => l === "watch replace=unconfirmed")).toHaveLength(1);
  });

  it("sends no prompt when the re-read after a failed session is live", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: [null, "failed", "running"] });
    const h = harness();
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch).toMatchObject({
      session: "running",
      prompted: 0,
      replaced: 1,
    });
    expect(d.prompts).toEqual([]);
    expect(d.readIds.at(-1)).toBe("new-2");
    expect(h.lines.some((l) => l.startsWith("watch prompt="))).toBe(false);
  });

  it("sends the replacement the first dispatch's inputs and logs no secret", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({ statuses: [null, "failed"] });
    const h = harness();
    const env = { GITLAB_TOKEN: "secret-pat", BRAVE_API_KEY: "brave-x" };
    await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      env,
      log: h.log,
      sleep: h.sleep,
    });
    expect(d.inputs).toHaveLength(2);
    expect(d.inputs[1]).toEqual(d.inputs[0]);
    expect(d.inputs[0]).toMatchObject({
      name: `agency-steward-${DAY}`,
      agent: "repo.slopkit.dev/agency-steward:latest",
      env,
      work: {
        prompt: buildDailyPrompt(DAY),
        context: {
          conversationId: stewardConversationId(DAY),
          projectId: "42",
          projectPath: "slopkit/agency",
          role: "steward",
          date: DAY,
          mode: "daily",
        },
      },
      workdir: {
        kind: "clone",
        url: runBase.agencyRepoUrl,
        ref: "main",
      },
    });
    expect(
      h.lines.some((l) => l.includes("secret-pat") || l.includes("brave-x")),
    ).toBe(false);
    expect(h.lines).toContain("watch replace=accepted id=new-2");
  });

  it("retries the replacement with the caller's retry sleep", async () => {
    const pages = pageReader([404]);
    const d = dailyClient({
      statuses: [null, "failed"],
      deleteErrors: [
        Object.assign(new Error("DELETE session failed: 522"), { status: 522 }),
      ],
    });
    const h = harness();
    const retrySleeps: number[] = [];
    const out = await runStewardDaily({
      ...runBase,
      date: DAY,
      client: d.client,
      readPage: pages.readPage,
      retrySleep: async (ms) => {
        retrySleeps.push(ms);
      },
      log: h.log,
      sleep: h.sleep,
    });
    expect(out.watch.replaced).toBe(1);
    expect(d.calls.filter((c) => c === "delete:new-1")).toHaveLength(2);
    expect(retrySleeps).toHaveLength(1);
  });
});

describe("parseArgs", () => {
  it("defaults the window to the policy the job runs", () => {
    expect(WATCH_WINDOW_S).toBe(720);
    expect(WATCH_POLL_S).toBe(15);
    expect(parseArgs([])).toEqual({ watchWindowS: WATCH_WINDOW_S });
  });

  it("takes --watch-s in seconds, inline or separate", () => {
    expect(parseArgs(["--watch-s", "60"])).toEqual({ watchWindowS: 60 });
    expect(parseArgs(["--watch-s=90"])).toEqual({ watchWindowS: 90 });
  });

  it("refuses a window that is not a positive number", () => {
    for (const value of ["0", "-5", "soon", ""]) {
      expect(parseArgs(["--watch-s", value])).toEqual({
        error: "--watch-s needs a positive number of seconds",
      });
    }
    expect(parseArgs(["--nope"])).toEqual({ error: "unknown argument: --nope" });
  });

  it("names the one flag the entry takes", () => {
    expect(USAGE).toBe("usage: steward-daily.ts [--watch-s S]");
  });
});
