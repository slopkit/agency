import { describe, expect, it } from "vitest";
import { KIT } from "../gitlab/labels.ts";
import type { JanitorLaneMr } from "../gitlab/janitor-lane.ts";
import {
  decideJanitorSweep,
  dispatchJanitorSweep,
} from "./janitor-sweep.ts";
import type {
  DailySessionClient,
  DailySessionRef,
} from "../runtime/daily-session.ts";

function mr(partial: Partial<JanitorLaneMr> & Pick<JanitorLaneMr, "iid">): JanitorLaneMr {
  return { labels: [], ...partial };
}

function fakeClient(existing: DailySessionRef[] = []) {
  const created: Array<Parameters<DailySessionClient["create"]>[0]> = [];
  const prompted: string[] = [];
  const client: DailySessionClient = {
    async getByName(name) {
      return existing.find((s) => s.name === name) ?? null;
    },
    async list() {
      return existing;
    },
    async create(input) {
      created.push(input);
      return {
        id: `sess-${created.length}`,
        name: input.name,
        agent: input.agent,
        status: "running",
      };
    },
    async prompt(session) {
      prompted.push(session.id);
    },
    async delete() {},
  };
  return { client, created, prompted };
}

const ENV = {
  KIT_TOKEN_JANITOR: "janitor-pat",
  GITLAB_HOST: "gitlab.example",
} as NodeJS.ProcessEnv;

describe("decideJanitorSweep", () => {
  it("refuses a merge that is not a refactor", () => {
    expect(decideJanitorSweep({
      mergedLabels: [KIT.task],
      openMrs: [],
    })).toEqual({ run: false, reason: "not_a_refactor_merge" });
  });

  it("refuses while a refactor is already open", () => {
    expect(decideJanitorSweep({
      mergedLabels: [KIT.refactor],
      openMrs: [mr({ iid: 12, labels: [KIT.refactor] })],
    })).toEqual({ run: false, reason: "open_refactor !12" });
  });

  it("refuses while a janitor plan is already open", () => {
    expect(decideJanitorSweep({
      mergedLabels: [KIT.refactor],
      openMrs: [mr({
        iid: 13,
        labels: [KIT.spec],
        author: { username: "kit-janitor" },
      })],
    })).toEqual({ run: false, reason: "open_plan !13" });
  });

  it("runs when both janitor lanes are free", () => {
    expect(decideJanitorSweep({
      mergedLabels: [KIT.refactor],
      openMrs: [mr({
        iid: 14,
        labels: [KIT.spec],
        author: { username: "kit-steward" },
      })],
    })).toEqual({ run: true, reason: "lane_free" });
  });
});

describe("dispatchJanitorSweep", () => {
  const base = {
    projectId: "42",
    projectPath: "slopkit/child",
    repoUrl: "https://gitlab.example/slopkit/child.git",
    defaultBranch: "main",
    mrIid: 30,
    mergedLabels: [KIT.refactor],
    openMrs: [],
    env: ENV,
    date: "2026-11-19",
  };

  it("creates the day's survey session as the janitor's PAT", async () => {
    const { client, created } = fakeClient();
    const outcome = await dispatchJanitorSweep({ ...base, client });
    expect(outcome).toEqual({
      ran: true,
      action: "create",
      session: "sess-1",
      reason: "lane_free",
    });
    expect(created).toHaveLength(1);
    const input = created[0]!;
    expect(input.name).toBe("agency-janitor-42-2026-11-19");
    expect(input.agent).toBe("repo.slopkit.dev/agency-janitor:latest");
    expect(input.work?.context).toEqual(expect.objectContaining({
      mode: "survey",
      role: "janitor",
      projectId: "42",
      projectPath: "slopkit/child",
      date: "2026-11-19",
    }));
    expect(input.work?.prompt).toContain("git fetch origin");
    expect(input.work?.prompt).toContain("!30");
    expect(input.workdir).toEqual({
      kind: "clone",
      url: "https://gitlab.example/slopkit/child.git",
      ref: "main",
      depth: 0,
    });
    expect(input.env?.GITLAB_TOKEN).toBe("janitor-pat");
  });

  it("prompts the live session when the day already had a survey", async () => {
    const existing = [{
      id: "live",
      name: "agency-janitor-42-2026-11-19",
      agent: "repo.slopkit.dev/agency-janitor:latest",
      status: "idle",
    }];
    const { client, created, prompted } = fakeClient(existing);
    const outcome = await dispatchJanitorSweep({ ...base, client });
    expect(outcome).toEqual({
      ran: true,
      action: "prompt",
      session: "live",
      reason: "lane_free",
    });
    expect(created).toEqual([]);
    expect(prompted).toEqual(["live"]);
  });

  it("does nothing while a lane is open", async () => {
    const { client, created, prompted } = fakeClient();
    const outcome = await dispatchJanitorSweep({
      ...base,
      client,
      openMrs: [mr({ iid: 20, labels: [KIT.refactor] })],
    });
    expect(outcome).toEqual({ ran: false, reason: "open_refactor !20" });
    expect(created).toEqual([]);
    expect(prompted).toEqual([]);
  });

  it("skips rather than starting a session that cannot open an MR", async () => {
    const { client, created } = fakeClient();
    const outcome = await dispatchJanitorSweep({
      ...base,
      client,
      env: {},
    });
    expect(outcome).toEqual({ ran: false, reason: "no_janitor_token" });
    expect(created).toEqual([]);
  });
});
