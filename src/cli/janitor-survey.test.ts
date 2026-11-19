import { describe, expect, it } from "vitest";
import { buildSurveyPrompt, dispatchJanitorSurvey, assertJanitorConfigured } from "./janitor-survey.ts";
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

  it("appends the wake's own note after the briefing", () => {
    const prompt = buildSurveyPrompt(
      "slopkit/agency",
      "2026-11-09",
      undefined,
      "A refactor merged; run `git fetch origin`.",
    );
    expect(prompt).toContain(
      "A refactor merged; run `git fetch origin`.",
    );
    expect(prompt.endsWith("A refactor merged; run `git fetch origin`.")).toBe(
      true,
    );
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

  it("prompts an existing day session", async () => {
    const { client, calls } = fakeClient({
      id: "day",
      name: "agency-janitor-42-2026-11-09",
      agent: "a",
      status: "running",
    });
    const out = await dispatchJanitorSurvey({ ...base, client: client as never });
    expect(out.action).toBe("prompt");
    expect(calls).toContain("prompt:day");
  });
});

describe("dispatchJanitorSurvey after a timed-out call", () => {
  it("verifies a timed-out prompt whose session is creating", async () => {
    const { client, calls } = fakeClient(daySession("running"));
    client.prompt = () => {
      calls.push("prompt:day");
      return Promise.reject(edgeTimeout());
    };
    let reads = 0;
    client.getByName = async () =>
      reads++ === 0 ? daySession("running") : daySession("creating");
    const out = await dispatchJanitorSurvey({
      ...base,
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
    const { client } = fakeClient(daySession("running"));
    client.prompt = () => Promise.reject(edgeTimeout());
    let reads = 0;
    client.getByName = async () =>
      reads++ === 0 ? daySession("running") : daySession("idle");
    await expect(
      dispatchJanitorSurvey({ ...base, client: client as never, pipeline: "17149" }),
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
