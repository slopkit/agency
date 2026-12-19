import { describe, expect, it } from "vitest";
import type { GitLabMr } from "../../src/gitlab/client.ts";
import { changeFromGitLab } from "../../src/forge/gitlab.ts";
import { HUMAN, KIT, STATUS } from "../../src/gitlab/labels.ts";
import { toConsoleMr, type ProjectRef } from "./collect.ts";

const project: ProjectRef = {
  id: 8,
  path: "slopkit/agency",
  name: "agency",
};

function gitlabMr(labels: string[]): GitLabMr {
  return {
    id: 100,
    iid: 55,
    title: "Demo",
    state: "opened",
    labels,
    draft: false,
    web_url: "https://gitlab.example/slopkit/agency/-/merge_requests/55",
    source_branch: "demo",
    target_branch: "main",
  };
}

describe("toConsoleMr", () => {
  it("carries an open human::question into the inbox row", () => {
    const row = toConsoleMr(
      changeFromGitLab(gitlabMr([KIT.task, STATUS.readyForReview, HUMAN.question])),
      project,
      null,
      2,
    );
    expect(row.question).toBe(true);
    expect(row.status).toBe(STATUS.readyForReview);
    expect(row.kind).toBe("task");
  });

  it("leaves question false when no question label is present", () => {
    const row = toConsoleMr(
      changeFromGitLab(gitlabMr([KIT.task, STATUS.readyForReview])),
      project,
      null,
      null,
    );
    expect(row.question).toBe(false);
  });
});
