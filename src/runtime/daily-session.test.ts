import { describe, expect, it } from "vitest";
import {
  ciRunFromEnv,
  DISPATCH_TEMPFAIL_EXIT,
  DispatchUnconfirmedError,
  dispatchDailySession,
  dispatchExitCode,
  reportDispatchError,
  runDailyEntrypoint,
  type DailySessionClient,
  type DailySessionResult,
} from "./daily-session.ts";
import { DISPATCH_ATTEMPTS } from "./dispatch-retry.ts";
import { utcDay } from "../util/day.ts";

/**
 * The exit code is what a pipeline acts on, so it is asserted as a code and not
 * read out of a sentence: `75` is the only one the daily jobs retry.
 */
const TEMPFAIL = 75;

function httpError(status: number, what = "GET session x"): Error {
  return Object.assign(
    new Error(`${what} failed: ${status} no available server`),
    { status },
  );
}

function fakeClient(over: Partial<DailySessionClient> = {}) {
  const calls: string[] = [];
  const client: DailySessionClient = {
    getByName: async () => null,
    list: async () => [],
    create: async () => ({ id: "new", agent: "a", status: "running" }),
    prompt: async () => undefined,
    delete: async () => undefined,
    ...over,
  };
  return {
    calls,
    client: {
      ...client,
      getByName: (name: string) => {
        calls.push("getByName");
        return client.getByName(name);
      },
      prompt: (session: { id: string }, prompt: string) => {
        calls.push("prompt");
        return client.prompt(session, prompt);
      },
    } satisfies DailySessionClient,
  };
}

function dispatch(client: DailySessionClient) {
  return dispatchDailySession({
    client,
    label: "steward-daily",
    name: "agency-steward-2026-11-13",
    prefix: "agency-steward-",
    date: "2026-11-13",
    agent: "agency-steward",
    prompt: "review",
    role: "steward",
    mode: "daily",
    conversationId: "conversation-1",
    projectId: "42",
    projectPath: "slopkit/agency",
    repoUrl: "https://gitlab.example/slopkit/agency.git",
    defaultBranch: "main",
    pipeline: "17439",
    retrySleep: () => Promise.resolve(),
  });
}

async function failure(client: DailySessionClient): Promise<unknown> {
  return dispatch(client).catch((error: unknown) => error);
}

describe("dispatchExitCode", () => {
  it("retries a handoff whose first read never answered", async () => {
    // Pipeline 17439 exactly: three 503s from getByName, exit status 1, while
    // the runtime answered again 86 seconds later.
    const { client, calls } = fakeClient({
      getByName: () => Promise.reject(httpError(503)),
    });
    const error = await failure(client);
    expect(error).toBeInstanceOf(DispatchUnconfirmedError);
    expect(dispatchExitCode(error)).toBe(TEMPFAIL);
    expect(dispatchExitCode(error)).toBe(DISPATCH_TEMPFAIL_EXIT);
    expect(calls.filter((c) => c === "getByName")).toHaveLength(
      DISPATCH_ATTEMPTS,
    );
    expect((error as Error).message).toContain(
      `getByName got no answer after ${DISPATCH_ATTEMPTS} tries`,
    );
  });

  it("retries a handoff whose read-back found no session", async () => {
    let reads = 0;
    const error = await failure(fakeClient({
      getByName: async () =>
        reads++ === 0 ? { id: "day", agent: "a", status: "running" } : null,
      prompt: () => Promise.reject(httpError(524, "POST prompt session")),
    }).client);
    expect(dispatchExitCode(error)).toBe(TEMPFAIL);
    expect((error as Error).message).toContain("no session exists under that name");
  });

  it("retries a handoff whose call carried no status at all", async () => {
    const error = await failure(fakeClient({
      getByName: async () => null,
      create: () => Promise.reject(new TypeError("fetch failed")),
    }).client);
    expect(dispatchExitCode(error)).toBe(TEMPFAIL);
    expect((error as Error).message).toContain("the call got no answer");
  });

  it.each([401, 403, 404])(
    "does not retry a handoff the runtime refused (%i)",
    async (status) => {
      const { client, calls } = fakeClient({
        getByName: () => Promise.reject(httpError(status)),
      });
      const error = await failure(client);
      expect(dispatchExitCode(error)).toBe(1);
      expect((error as Error).message).toContain(
        `getByName was refused (GET session x failed: ${status}`,
      );
      // One answer is enough: a credential problem reaches a person first.
      expect(calls).toEqual(["getByName"]);
    },
  );

  it("does not retry a refusal from the call that starts the turn", async () => {
    const error = await failure(fakeClient({
      getByName: async () => ({ id: "day", agent: "a", status: "running" }),
      prompt: () =>
        Promise.reject(httpError(401, "POST prompt session")),
    }).client);
    expect(dispatchExitCode(error)).toBe(1);
    expect((error as Error).message).toContain("status=401");
  });

  it("names the call a refusal came from, which has no retry line", async () => {
    const { client } = fakeClient({
      getByName: () => Promise.reject(httpError(403)),
    });
    const error = await failure(client);
    expect(dispatchExitCode(error)).toBe(1);
    expect((error as Error).message).toContain(
      "getByName was refused (GET session x failed: 403 no available server)",
    );
  });

  it("does not retry a refusal the read-back met", async () => {
    // The prompt timed out, so the read-back runs; it is refused. A credential
    // problem has to reach a person on its first answer, exactly as the same
    // status does on the first read.
    let reads = 0;
    const error = await failure(fakeClient({
      getByName: async () => {
        if (reads++ === 0) return { id: "day", agent: "a", status: "running" };
        throw httpError(401);
      },
      prompt: () => Promise.reject(httpError(524, "POST prompt session")),
    }).client);
    expect(dispatchExitCode(error)).toBe(1);
    expect((error as Error).message).toContain("the read-back was refused");
  });

  it("does not retry a configuration error", () => {
    // A missing KIT_TOKEN_JANITOR is thrown before any dispatch; retrying it
    // three times would only delay the person who can fix it.
    const error = new Error("KIT_TOKEN_JANITOR is not set; run kit:ensure-identities");
    expect(dispatchExitCode(error)).toBe(1);
    expect(dispatchExitCode(undefined)).toBe(1);
  });

  it("treats a verified-working turn as a result, not a failure", async () => {
    const { client } = fakeClient({
      getByName: async () => ({ id: "day", agent: "a", status: "running" }),
      prompt: () => Promise.reject(httpError(524, "POST prompt session")),
    });
    const result: DailySessionResult = await dispatch(
      // The read-back finds the turn running: the prompt did reach the runtime.
      { ...client, getByName: async () => ({ id: "day", agent: "a", status: "running" }) },
    );
    expect(result.verdict).toBe("verified-running");
  });
});

describe("a retried handoff", () => {
  it("finds the earlier attempt's session instead of creating a second", async () => {
    // What the pipeline's second attempt sees: attempt 1 created the session
    // and then could not reach it to prompt. The first call is the same read.
    const created: string[] = [];
    const attempted = await dispatch(fakeClient({
      getByName: async () => ({ id: "day", agent: "a", status: "running" }),
      prompt: async () => {
        created.push("prompt");
      },
      create: async () => {
        throw new Error("a working session must not be created twice");
      },
    }).client);
    expect(attempted.action).toBe("prompt");
    expect(created).toEqual(["prompt"]);
  });
});

describe("reportDispatchError", () => {
  it("prints an unconfirmed handoff as one line, and anything else as itself", () => {
    const lines: unknown[] = [];
    const unconfirmed = new DispatchUnconfirmedError("steward-daily dispatch unconfirmed", "unconfirmed");
    reportDispatchError(unconfirmed, (line) => lines.push(line));
    const config = new Error("KIT_TOKEN_JANITOR is not set");
    reportDispatchError(config, (line) => lines.push(line));
    expect(lines).toEqual(["steward-daily dispatch unconfirmed", config]);
  });
});

describe("runDailyEntrypoint", () => {
  it("prints the summary line a lane returns", async () => {
    const lines: string[] = [];
    let exited: number | null = null;
    await runDailyEntrypoint(async () => "guardian-daily prompt id=s1 pruned=0 verdict=accepted", {
      log: (line) => lines.push(line),
      exit: (code) => {
        exited = code;
      },
    });
    expect(lines).toEqual([
      "guardian-daily prompt id=s1 pruned=0 verdict=accepted",
    ]);
    expect(exited).toBeNull();
  });

  it("prints nothing when the lane logs its own run", async () => {
    const lines: string[] = [];
    await runDailyEntrypoint(async () => undefined, {
      log: (line) => lines.push(line),
    });
    expect(lines).toEqual([]);
  });

  it("reports a dispatch failure and exits with its code", async () => {
    const logged: unknown[] = [];
    let exited: number | null = null;
    await runDailyEntrypoint(async () => {
      throw new DispatchUnconfirmedError("guardian-daily create unconfirmed");
    }, {
      logError: (line) => logged.push(line),
      exit: (code) => {
        exited = code;
      },
    });
    expect(logged).toEqual(["guardian-daily create unconfirmed"]);
    expect(exited).toBe(DISPATCH_TEMPFAIL_EXIT);
  });
});

describe("ciRunFromEnv", () => {
  const job = {
    CI_PROJECT_URL: "https://gitlab.example/slopkit/agency",
    CI_PROJECT_ID: "42",
    CI_PROJECT_PATH: "slopkit/agency",
    CI_DEFAULT_BRANCH: "trunk",
    CI_PIPELINE_ID: "9001",
  };

  it("reads the run off the job, with the project URL as the clone", () => {
    const run = ciRunFromEnv(job);
    expect(run).toEqual({
      date: utcDay(),
      projectId: "42",
      projectPath: "slopkit/agency",
      repoUrl: "https://gitlab.example/slopkit/agency.git",
      defaultBranch: "trunk",
      pipeline: "9001",
    });
  });

  it("lets the lane's own repo variable win, and keeps no pipeline when the job has none", () => {
    const run = ciRunFromEnv(
      {
        CI_PROJECT_URL: "https://gitlab.example/slopkit/agency",
        CI_PROJECT_ID: "42",
        CI_PROJECT_PATH: "slopkit/agency",
      },
      { repoUrl: "https://gitlab.example/slopkit/other.git" },
    );
    expect(run.repoUrl).toBe("https://gitlab.example/slopkit/other.git");
    expect(run.defaultBranch).toBe("main");
    expect(run.pipeline).toBeUndefined();
  });

  it("has no clone URL to offer when the job names no project URL", () => {
    expect(ciRunFromEnv({}).repoUrl).toBe("");
  });
});
