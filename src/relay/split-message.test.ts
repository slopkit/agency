import { describe, expect, it } from "vitest";
import {
  buildEpicSplitMessage,
  buildSpecSplitMessage,
  buildSplitModeMessage,
} from "./split-message.ts";

describe("buildSpecSplitMessage", () => {
  it("covers staged epic-only / tiny-task rules", () => {
    const msg = buildSpecSplitMessage({
      mrIid: 12,
      title: "Landing copy",
      defaultBranch: "master",
    });
    expect(msg).toContain('kit::spec merge request !12 ("Landing copy")');
    expect(msg).toContain("merged into master");
    expect(msg).toContain("check out master");
    expect(msg).toContain("tiny → one kit::task only");
    expect(msg).toContain("do **not** open task MRs in this mode");
    expect(msg).toContain("do not open epic+task MRs together");
    expect(msg).toContain("per-file MRs");
    expect(msg).toContain("spec_split_to_plans");
    expect(msg).toContain("mr_open_draft");
    expect(msg).toContain(".kit-split-mr-{iid}");
    expect(msg).toContain("write-tech-epic-plan");
    expect(msg).toContain("mr_update_description");
    expect(msg).not.toContain("at most 3");
    expect(msg).not.toContain("medium → one epic + at most 3 tasks");
  });

  it("falls back when title is missing", () => {
    const msg = buildSpecSplitMessage({ mrIid: 1 });
    expect(msg).toContain('!1 ("untitled")');
    expect(msg).toContain("merged into main");
  });
});

describe("buildEpicSplitMessage", () => {
  it("covers tasks-only rules and epic marker", () => {
    const msg = buildEpicSplitMessage({
      mrIid: 9,
      title: "Auth epic",
    });
    expect(msg).toContain('kit::epic merge request !9 ("Auth epic")');
    expect(msg).toContain("check out main");
    expect(msg).toContain("task plans only");
    expect(msg).toContain("Do **not** open new epics or milestones");
    expect(msg).toContain("**task** items only");
    expect(msg).toContain("per-file MRs");
    expect(msg).toContain("spec_split_to_plans");
    expect(msg).toContain("mr_open_draft");
    expect(msg).toContain(".kit-split-epic-mr-9");
    expect(msg).toContain("write-tech-task-plan");
    expect(msg).toContain("mr_update_description");
    expect(msg).not.toContain("at most 3");
  });
});

describe("buildSplitModeMessage", () => {
  it("dispatches by mode", () => {
    expect(
      buildSplitModeMessage({ mode: "split", mrIid: 3, title: "S" }),
    ).toContain("kit::spec");
    expect(
      buildSplitModeMessage({ mode: "epic-split", mrIid: 4, title: "E" }),
    ).toContain("kit::epic");
  });
});
