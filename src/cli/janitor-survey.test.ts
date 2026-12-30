import { describe, expect, it } from "vitest";
import {
  assertJanitorConfigured,
  buildSurveyPrompt,
  dispatchJanitorSurvey,
  runJanitorSurvey,
} from "./janitor-survey.ts";
import type { Change } from "../forge/types.ts";
import { dispatchLine } from "../runtime/daily-session.ts";
import { janitorSurveyBriefing } from "../runtime/daily-briefings.ts";

function fakeClient(existing: unknown, sessions: unknown[] = []) {
  const calls: string[] = [];
  const creates: Array<{
    name?: string;
    agent?: string;
    work?: { context?: unknown };
    workdir?: { kind: "clone"; url: string; ref?: string; depth?: number };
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
        work?: { context?: unknown };
        workdir?: { kind: "clone"; url: string; ref?: string; depth?: number };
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
  return { id: "day", name: "agency-janitor-42-2026-11-09", agent: "a", status };
}

/** Cloudflare's read timeout: the call may well have reached the runtime. */
function edgeTimeout() {
  return Object.assign(new Error("POST prompt session failed: 524"), { status: 524 });
}

const base = {
  date: "2026-11-09",
  repoUrl: "https://gitlab.techtailors.net/slopkit/agency.git",
  defaultBranch: "main",
  projectId: "42",
  projectPath: "slopkit/agency",
};

describe("buildSurveyPrompt", () => {
  it("names both lanes and the stop rule", () => {
    const prompt = buildSurveyPrompt("slopkit/agency", "2026-11-09");
    expect(prompt).toContain("kit::refactor");
    expect(prompt).toContain("kit::spec");
    expect(prompt).toContain("dev shell");
    expect(prompt).toContain("stop");
  });

  it("carries the briefing's own text, not a paraphrase of it", () => {
    expect(buildSurveyPrompt("slopkit/agency", "2026-11-09")).toContain(
      janitorSurveyBriefing(),
    );
  });

  it("carries an optional focus", () => {
    const prompt = buildSurveyPrompt("slopkit/agency", "2026-11-09", "src/relay");
    expect(prompt).toContain('A manual run pointed you at: "src/relay".');
    expect(prompt).toContain(janitorSurveyBriefing("src/relay"));
  });
});

describe("assertJanitorConfigured", () => {
  it("names the missing token and the bootstrap", () => {
    expect(() => assertJanitorConfigured({} as NodeJS.ProcessEnv)).toThrow(
      /KIT_TOKEN_JANITOR is not set; run kit:ensure-identities/,
    );
    expect(() =>
      assertJanitorConfigured({
        KIT_TOKEN_JANITOR: "pat",
      } as NodeJS.ProcessEnv)
    ).not.toThrow();
  });
});

describe("dispatchJanitorSurvey", () => {
  it("creates a per-project day session and prunes old ones", async () => {
    const { client, calls } = fakeClient(null, [{
      id: "old",
      name: "agency-janitor-42-2026-10-01",
      agent: "a",
      status: "stopped",
    }]);
    const out = await dispatchJanitorSurvey({ ...base, client: client as never });
    expect(out.action).toBe("create");
    expect(calls).toContain("create:agency-janitor-42-2026-11-09");
    expect(out.pruned).toBe(1);
  });

  it("sends survey mode and focus as work.context", async () => {
    const { client, creates } = fakeClient(null);
    await dispatchJanitorSurvey({
      ...base,
      client: client as never,
      focus: " src/relay ",
    });
    expect(creates[0]?.work?.context).toMatchObject({
      projectId: "42",
      projectPath: "slopkit/agency",
      role: "janitor",
      date: "2026-11-09",
      mode: "survey",
      focus: "src/relay",
    });
  });

  it("forwards the janitor PAT as create-time env", async () => {
    const { client, creates } = fakeClient(null);
    await dispatchJanitorSurvey({
      ...base,
      client: client as never,
      env: { GITLAB_TOKEN: "janitor-pat" },
    });
    expect(creates[0]?.env).toEqual({ GITLAB_TOKEN: "janitor-pat" });
  });

  it("clones the default branch with full history", async () => {
    const { client, creates } = fakeClient(null);
    await dispatchJanitorSurvey({ ...base, client: client as never });
    expect(creates[0]?.workdir).toEqual({
      kind: "clone",
      url: base.repoUrl,
      ref: "main",
      depth: 0,
    });
  });

  it.each([
    ["running", "verified-running"],
    ["creating", "verified-creating"],
    ["idle", "verified-started"],
    ["suspended", "verified-started"],
  ])("starts nothing when the day's survey is %s", async (status, verdict) => {
    const { client, calls } = fakeClient(daySession(status));
    const out = await dispatchJanitorSurvey({ ...base, client: client as never });
    expect(dispatchLine(out)).toBe(
      `janitor-survey join id=day pruned=0 verdict=${verdict}`,
    );
    expect(calls).toEqual([]);
  });

  it("replaces a day's session that failed", async () => {
    const { client, calls } = fakeClient(daySession("failed"));
    const out = await dispatchJanitorSurvey({ ...base, client: client as never });
    expect(out.action).toBe("create");
    expect(calls).toEqual(["delete:day", "create:agency-janitor-42-2026-11-09"]);
  });

  it("surveys again for a person once the day's turn has ended, not during it", async () => {
    const ended = fakeClient(daySession("idle"));
    await dispatchJanitorSurvey({ ...base, again: true, client: ended.client as never });
    expect(ended.calls).toEqual(["prompt:day"]);
    const working = fakeClient(daySession("running"));
    await dispatchJanitorSurvey({ ...base, again: true, client: working.client as never });
    expect(working.calls).toEqual([]);
  });
});

describe("dispatchJanitorSurvey after a timed-out call", () => {
  it("verifies a timed-out prompt whose session is creating", async () => {
    const { client, calls } = fakeClient(daySession("idle"));
    client.prompt = () => {
      calls.push("prompt:day");
      return Promise.reject(edgeTimeout());
    };
    let reads = 0;
    client.getByName = async () =>
      reads++ === 0 ? daySession("idle") : daySession("creating");
    const out = await dispatchJanitorSurvey({
      ...base,
      again: true,
      client: client as never,
      pipeline: "17149",
    });
    expect(out.verdict).toBe("verified-creating");
    expect(dispatchLine(out)).toBe(
      "janitor-survey prompt id=day pruned=0 verdict=verified-creating",
    );
    expect(calls.filter((c) => c.startsWith("prompt:"))).toHaveLength(1);
  });

  it("fails a timed-out prompt that reads idle instead of the turn running", async () => {
    const { client } = fakeClient(daySession("idle"));
    client.prompt = () => Promise.reject(edgeTimeout());
    await expect(
      dispatchJanitorSurvey({ ...base, again: true, client: client as never, pipeline: "17149" }),
    ).rejects.toThrow(
      /janitor-survey prompt unconfirmed session=agency-janitor-42-2026-11-09 pipeline=17149: the call answered 524 and the session reads idle, so the turn did not start/,
    );
  });

  it("reports a timed-out create whose session came up as started", async () => {
    const { client, calls } = fakeClient(null);
    client.create = (i: { name?: string }) => {
      calls.push(`create:${i.name}`);
      return Promise.reject(
        Object.assign(new Error("POST session failed: 524"), { status: 524 }),
      );
    };
    let reads = 0;
    client.getByName = async () => (reads++ === 0 ? null : { ...daySession("running"), id: "new" });
    const out = await dispatchJanitorSurvey({
      ...base,
      client: client as never,
      pipeline: "17149",
    });
    expect(out.verdict).toBe("verified-started");
    expect(out.id).toBe("new");
    expect(dispatchLine(out)).toBe(
      "janitor-survey create id=new pruned=0 verdict=verified-started",
    );
    expect(calls.filter((c) => c.startsWith("create:"))).toHaveLength(1);
  });

  it("fails a timed-out create whose session never appeared", async () => {
    const { client, calls } = fakeClient(null);
    client.create = (i: { name?: string }) => {
      calls.push(`create:${i.name}`);
      return Promise.reject(
        Object.assign(new Error("POST session failed: 524"), { status: 524 }),
      );
    };
    await expect(
      dispatchJanitorSurvey({ ...base, client: client as never, pipeline: "17149" }),
    ).rejects.toThrow(
      /janitor-survey create unconfirmed session=agency-janitor-42-2026-11-09 pipeline=17149: the call answered 524 and no session exists under that name, so the work did not start/,
    );
    expect(calls.filter((c) => c.startsWith("create:"))).toHaveLength(1);
  });
});

describe("dispatchJanitorSurvey rejection", () => {
  it("reports a rejected create with its status, and reads nothing back", async () => {
    const { client, calls } = fakeClient(null);
    client.create = (i: { name?: string }) => {
      calls.push(`create:${i.name}`);
      return Promise.reject(
        Object.assign(new Error("POST session failed: 401"), { status: 401 }),
      );
    };
    let reads = 0;
    client.getByName = async () => {
      reads++;
      return null;
    };
    await expect(
      dispatchJanitorSurvey({ ...base, client: client as never, pipeline: "17149" }),
    ).rejects.toThrow(
      /janitor-survey create rejected session=agency-janitor-42-2026-11-09 pipeline=17149 status=401: the runtime refused the request, so no read was made/,
    );
    // Only the lookup the dispatch always makes.
    expect(reads).toBe(1);
    expect(calls.filter((c) => c.startsWith("create:"))).toHaveLength(1);
  });
});

describe("runJanitorSurvey one clean-up a day", () => {
  const env = {
    KIT_TOKEN_JANITOR: "pat",
    CI_PROJECT_ID: "42",
    CI_PROJECT_PATH: "slopkit/agency",
    CI_PROJECT_URL: "https://gitlab.techtailors.net/slopkit/agency",
    CI_DEFAULT_BRANCH: "main",
  } as NodeJS.ProcessEnv;
  const merged: Change = {
    number: 9,
    id: 9,
    title: "refactor: x",
    description: null,
    state: "merged",
    author: { username: "bot-janitor" },
    labels: ["kit::refactor"],
    draft: false,
    url: "",
    sourceBranch: "refactor/x",
    targetBranch: "main",
  };

  it("starts no session once the day's MR is open or merged", async () => {
    const { client, calls } = fakeClient(null);
    const line = await runJanitorSurvey(env, {
      client: client as never,
      forge: { listChangesCreatedSince: async () => [merged] },
    });
    expect(line).toMatch(
      /^janitor-survey skipped mr=!9 reason=already opened on \d{4}-\d{2}-\d{2}$/,
    );
    expect(calls).toEqual([]);
  });

  it("starts the survey on a day with no janitor MR", async () => {
    const { client, calls } = fakeClient(null);
    const line = await runJanitorSurvey(env, {
      client: client as never,
      forge: {
        listChangesCreatedSince: async () => [
          { ...merged, labels: ["kit::task"], author: { username: "bot-developer" } },
        ],
      },
    });
    expect(line).toContain("janitor-survey create id=new");
    expect(calls).toHaveLength(1);
  });

  it("dispatches when the day cannot be read, because the tool refuses too", async () => {
    const { client, calls } = fakeClient(null);
    const logged: string[] = [];
    await runJanitorSurvey(env, {
      client: client as never,
      forge: {
        listChangesCreatedSince: async () => {
          throw new Error("gitlab down");
        },
      },
      log: (line) => logged.push(line),
    });
    expect(calls).toHaveLength(1);
    expect(logged).toEqual([
      "janitor-survey day check failed, dispatching: gitlab down",
    ]);
  });
});
