import { describe, expect, it } from "vitest";
import { KIT } from "./labels.ts";
import {
  isJanitorPlanMr,
  isRefactorMr,
  JANITOR_USERNAME,
  openJanitorLaneMr,
  openJanitorPlanMr,
  openRefactorMr,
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
    expect(openRefactorMr(open)?.iid).toBe(5);
    expect(openJanitorPlanMr(open)?.iid).toBe(6);
    expect(openJanitorLaneMr("refactor", open)?.iid).toBe(5);
    expect(openJanitorLaneMr("plan", open)?.iid).toBe(6);
  });

  it("answers null for an empty lane", () => {
    expect(openRefactorMr([])).toBeNull();
    expect(openJanitorPlanMr([])).toBeNull();
  });
});
