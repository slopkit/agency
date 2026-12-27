import { describe, expect, it } from "vitest";
import {
  buildDailyPrompt,
  dispatchGuardianDaily,
  runGuardianDaily,
} from "./guardian-daily.ts";
import { dispatchLine, reportDispatchError } from "../runtime/daily-session.ts";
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

/** This run's session, live so the dispatch prompts it. */
function daySession(status: string) {
  return { id: "day", name: "agency-guardian-42-2026-10-04", agent: "a", status };
}

/** Cloudflare's read timeout: the call may well have reached the runtime. */
function edgeTimeout() {
  return Object.assign(new Error("POST prompt session failed: 524"), { status: 524 });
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

  it("sends a timed-out prompt once, then reads the session back", async () => {
    const { client, calls } = fakeClient(daySession("running"));
    client.prompt = () => {
      calls.push("prompt:day");
      return Promise.reject(edgeTimeout());
    };
    let reads = 0;
    client.getByName = async () => {
      reads++;
      return daySession("running");
    };
    const out = await dispatchGuardianDaily({
      ...base,
      client: client as never,
      pipeline: "17149",
    });
    expect(reads).toBe(2);
    expect(calls.filter((c) => c.startsWith("prompt:"))).toHaveLength(1);
    expect(out.verdict).toBe("verified-running");
    expect(dispatchLine(out)).toBe(
      "guardian-daily prompt id=day pruned=0 verdict=verified-running",
    );
  });

  it("fails a timed-out prompt whose session reads idle, naming it", async () => {
    const { client, calls } = fakeClient(daySession("running"));
    client.prompt = () => {
      calls.push("prompt:day");
      return Promise.reject(edgeTimeout());
    };
    let reads = 0;
    client.getByName = async () => (reads++ === 0 ? daySession("running") : daySession("idle"));
    const error = await dispatchGuardianDaily({
      ...base,
      client: client as never,
      pipeline: "17149",
    }).catch((e: unknown) => e);
    const lines: unknown[] = [];
    reportDispatchError(error, (line) => lines.push(line));
    expect(lines).toEqual([
      "guardian-daily prompt unconfirmed session=agency-guardian-42-2026-10-04 pipeline=17149: the call answered 524 and the session reads idle, so the turn did not start",
    ]);
  });

  it("fails a timed-out prompt whose session is gone, naming it", async () => {
    const { client, calls } = fakeClient(daySession("running"));
    client.prompt = () => {
      calls.push("prompt:day");
      return Promise.reject(edgeTimeout());
    };
    let reads = 0;
    client.getByName = async () => (reads++ === 0 ? daySession("running") : null);
    await expect(
      dispatchGuardianDaily({ ...base, client: client as never, pipeline: "17149" }),
    ).rejects.toThrow(
      /prompt unconfirmed session=agency-guardian-42-2026-10-04 pipeline=17149: the call answered 524 and no session exists under that name/,
    );
  });

  it("fails a timed-out prompt whose status cannot be read", async () => {
    const { client, calls } = fakeClient(daySession("running"));
    client.prompt = () => {
      calls.push("prompt:day");
      return Promise.reject(edgeTimeout());
    };
    let reads = 0;
    client.getByName = async () => {
      reads++;
      if (reads === 1) return daySession("running");
      throw Object.assign(new Error("GET session x failed: 503"), { status: 503 });
    };
    await expect(
      dispatchGuardianDaily({
        ...base,
        client: client as never,
        pipeline: "17149",
        retrySleep: () => Promise.resolve(),
      }),
    ).rejects.toThrow(
      /the session status could not be read \(GET session x failed: 503\)/,
    );
  });

  it("reads back a call that got no answer, and says it got none", async () => {
    // No status: a dead socket, not a refusal. Nothing said no, so the read
    // decides.
    const { client } = fakeClient(daySession("running"));
    client.prompt = () => Promise.reject(new TypeError("fetch failed"));
    let reads = 0;
    client.getByName = async () => (reads++ === 0 ? daySession("running") : daySession("running"));
    const out = await dispatchGuardianDaily({
      ...base,
      client: client as never,
      pipeline: "17149",
    });
    expect(out.verdict).toBe("verified-running");
    expect(reads).toBe(2);
  });

  it("fails a call that got no answer and reads idle, naming the absence", async () => {
    const { client } = fakeClient(daySession("running"));
    client.prompt = () => Promise.reject(new TypeError("fetch failed"));
    let reads = 0;
    client.getByName = async () => (reads++ === 0 ? daySession("running") : daySession("idle"));
    await expect(
      dispatchGuardianDaily({ ...base, client: client as never, pipeline: "17149" }),
    ).rejects.toThrow(
      /prompt unconfirmed session=agency-guardian-42-2026-10-04 pipeline=17149: the call got no answer \(fetch failed\) and the session reads idle, so the turn did not start/,
    );
  });

  it("reports a rejected prompt as rejected, and reads nothing back", async () => {
    const { client, calls } = fakeClient(daySession("running"));
    client.prompt = () => {
      calls.push("prompt:day");
      return Promise.reject(
        Object.assign(new Error("POST prompt x failed: 401"), { status: 401 }),
      );
    };
    let reads = 0;
    client.getByName = async () => {
      reads++;
      return daySession("running");
    };
    await expect(
      dispatchGuardianDaily({ ...base, client: client as never, pipeline: "17149" }),
    ).rejects.toThrow(
      /prompt rejected session=agency-guardian-42-2026-10-04 pipeline=17149 status=401: the runtime refused the request, so no read was made/,
    );
    // Only the lookup the dispatch always makes: a rejection is not a timeout.
    expect(reads).toBe(1);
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

describe("runGuardianDaily lane gate", () => {
  const env = {
    CI_PROJECT_ID: "42",
    CI_PROJECT_PATH: "slopkit/protector-demo",
    CI_PROJECT_URL: "https://gitlab.techtailors.net/slopkit/protector-demo",
    CI_DEFAULT_BRANCH: "main",
  };

  it("starts no session while a kit::protector MR is open", async () => {
    const line = await runGuardianDaily(env, {
      forge: {
        listOpenChangesByLabels: async (labels) =>
          labels.includes("kit::protector")
            ? [{
              number: 9,
              id: 9,
              title: "spec",
              description: null,
              state: "open",
              labels: ["kit::spec", "kit::protector"],
              draft: true,
              url: "",
              sourceBranch: "spec/guardian-x",
              targetBranch: "main",
            }]
            : [],
        getChange: async () => {
          throw new Error("not read");
        },
        getFile: async () => null,
      },
    });
    expect(line).toBe(
      "guardian-daily skipped lane=!9 reason=open kit::protector MR",
    );
  });
});
