import { describe, expect, it } from "vitest";
import { KIT } from "./labels.ts";
import type { Change } from "../forge/types.ts";
import {
  isJanitorMr,
  isJanitorPlanMr,
  isRefactorMr,
  JANITOR_USERNAME,
  janitorMrSince,
  janitorPlanBranch,
  openJanitorLaneMr,
  type JanitorLaneMr,
} from "./janitor-lane.ts";

function mr(partial: Partial<JanitorLaneMr> & Pick<JanitorLaneMr, "iid">): JanitorLaneMr {
  return { labels: [], ...partial };
}

describe("janitor lane", () => {
  it("names the janitor identity and not a hardcoded second copy", () => {
    expect(JANITOR_USERNAME).toBe("bot-janitor");
  });

  it("recognises the direct lane from the kind label", () => {
    expect(isRefactorMr(mr({ iid: 1, labels: [KIT.refactor] }))).toBe(true);
    expect(isRefactorMr(mr({ iid: 1, labels: [KIT.spec] }))).toBe(false);
  });

  it("recognises the planned lane by author", () => {
    expect(isJanitorPlanMr(mr({
      iid: 2,
      labels: [KIT.spec],
      author: { username: "bot-janitor" },
    }))).toBe(true);
  });

  it("falls back to the branch when the author is missing", () => {
    expect(isJanitorPlanMr(mr({
      iid: 2,
      labels: [KIT.spec],
      source_branch: "spec/janitor-extract-reader",
    }))).toBe(true);
    expect(isJanitorPlanMr(mr({
      iid: 2,
      labels: [KIT.spec],
      source_branch: "spec/steward-research",
    }))).toBe(false);
  });

  it("does not take another role's spec for a janitor plan", () => {
    expect(isJanitorPlanMr(mr({
      iid: 3,
      labels: [KIT.spec, KIT.protector],
      author: { username: "bot-guardian" },
    }))).toBe(false);
    expect(isJanitorPlanMr(mr({ iid: 4, labels: [KIT.refactor] }))).toBe(false);
  });

  it("returns the first open MR per lane", () => {
    const open = [
      mr({ iid: 5, labels: [KIT.refactor] }),
      mr({
        iid: 6,
        labels: [KIT.spec],
        author: { username: "bot-janitor" },
      }),
    ];
    expect(openJanitorLaneMr("refactor", open)?.iid).toBe(5);
    expect(openJanitorLaneMr("plan", open)?.iid).toBe(6);
  });

  it("answers null for an empty lane", () => {
    expect(openJanitorLaneMr("refactor", [])).toBeNull();
    expect(openJanitorLaneMr("plan", [])).toBeNull();
  });
});

describe("janitorMrSince", () => {
  function change(partial: Partial<Change> & Pick<Change, "number">): Change {
    return {
      id: partial.number,
      title: "t",
      description: null,
      state: "open",
      labels: [],
      draft: false,
      url: "",
      sourceBranch: "feature/x",
      targetBranch: "main",
      ...partial,
    };
  }
  const opened = (...changes: Change[]) => {
    const asked: string[] = [];
    return {
      asked,
      forge: {
        listChangesCreatedSince: async (since: string) => {
          asked.push(since);
          return changes;
        },
      },
    };
  };

  it("asks from the start of the UTC day", async () => {
    const { forge, asked } = opened();
    expect(await janitorMrSince(forge, "2026-12-30")).toBeNull();
    expect(asked).toEqual(["2026-12-30T00:00:00Z"]);
  });

  it("finds the day's MR after it merged, whichever lane it was", async () => {
    for (const label of [KIT.refactor, KIT.spec]) {
      const { forge } = opened(change({
        number: 8,
        state: "merged",
        labels: [label],
        author: { username: "bot-janitor" },
      }));
      expect((await janitorMrSince(forge, "2026-12-30"))?.iid).toBe(8);
    }
  });

  it("finds a plan the scaffolder retyped to a task", () => {
    expect(isJanitorMr(mr({
      iid: 9,
      labels: [KIT.task],
      author: { username: "bot-janitor" },
    }))).toBe(true);
  });

  it("knows its plan by the branch where every role posts as one account", () => {
    for (const label of [KIT.spec, KIT.task]) {
      expect(isJanitorMr(mr({
        iid: 9,
        labels: [label],
        author: { username: "group_12_bot_agency" },
        source_branch: janitorPlanBranch("one-reader"),
      }))).toBe(true);
    }
    expect(janitorPlanBranch("janitor-one-reader")).toBe("spec/janitor-one-reader");
  });

  it("ignores the epics and tasks a merged plan split into", async () => {
    const { forge } = opened(
      change({
        number: 10,
        labels: [KIT.epic],
        author: { username: "bot-scaffolder" },
        sourceBranch: "plan/epic/janitor-one-reader",
      }),
      change({
        number: 11,
        labels: [KIT.task],
        author: { username: "bot-scaffolder" },
        sourceBranch: "plan/one-reader",
      }),
    );
    expect(await janitorMrSince(forge, "2026-12-30")).toBeNull();
  });
});
