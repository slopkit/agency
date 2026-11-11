import { describe, expect, it } from "vitest";
import { buildSurveyPrompt, dispatchJanitorSurvey, assertJanitorConfigured } from "./janitor-survey.ts";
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
    expect(prompt).toContain("behavior-preserving");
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
