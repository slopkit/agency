import { afterEach, describe, expect, it, vi } from "vitest";
import { KIT, STATUS } from "../gitlab/labels.ts";
import type { LabelEvent } from "../gitlab/mr-history.ts";
import {
  buildSweepPrompt,
  findUndocumentedCommits,
  findUndocumentedMerges,
  runDocumenterSweep,
  type SweepMr,
} from "./documenter-sweep.ts";

function mr(overrides: Partial<SweepMr> = {}): SweepMr {
  return {
    iid: 12,
    title: "Lower timeout",
    merged_at: "2026-11-14T10:00:00Z",
    labels: [KIT.task],
    web_url: "https://gitlab.example/g/p/-/merge_requests/12",
    ...overrides,
  };
}

function add(label: string): LabelEvent {
  return { action: "add", label, createdAt: "2026-11-14T10:01:00Z" };
}

const SINCE = new Date("2026-11-13T10:00:00Z");

describe("findUndocumentedMerges", () => {
  it("counts a merge without the marker as a gap", async () => {
    const gaps = await findUndocumentedMerges({
      mrs: [mr()],
      labelEvents: async () => [add(STATUS.deployApproved)],
      since: SINCE,
    });
    expect(gaps.map((gap) => gap.kind === "mr" && gap.iid)).toEqual([12]);
  });

  it("skips a merge carrying the permanent marker", async () => {
    const labelEvents = vi.fn(async () => [] as LabelEvent[]);
    const gaps = await findUndocumentedMerges({
      mrs: [mr({ labels: [KIT.task, KIT.documented] })],
      labelEvents,
      since: SINCE,
    });
    expect(gaps).toEqual([]);
    // The marker is the answer, so no event read is paid for.
    expect(labelEvents).not.toHaveBeenCalled();
  });

  it("accepts the label history when the marker is missing", async () => {
    const gaps = await findUndocumentedMerges({
      mrs: [mr()],
      labelEvents: async () => [add(STATUS.documented)],
      since: SINCE,
    });
    expect(gaps).toEqual([]);
  });

  it("ignores merges outside the window", async () => {
    const gaps = await findUndocumentedMerges({
      mrs: [mr({ merged_at: "2026-11-01T10:00:00Z" })],
      labelEvents: async () => [],
      since: SINCE,
    });
    expect(gaps).toEqual([]);
  });

  it("treats an unreadable history as no evidence, not as documented", async () => {
    const gaps = await findUndocumentedMerges({
      mrs: [mr()],
      labelEvents: async () => {
        throw new Error("502");
      },
      since: SINCE,
    });
    expect(gaps.map((gap) => gap.kind === "mr" && gap.iid)).toEqual([12]);
  });
});

describe("buildSweepPrompt", () => {
  it("names every gap merge and the budget", () => {
    const prompt = buildSweepPrompt("group/project", "2026-11-15", [
      {
        kind: "mr",
        iid: 12,
        title: "Lower timeout",
        mergedAt: "2026-11-14T10:00:00Z",
        webUrl: "",
      },
      {
        kind: "commit",
        sha: "deadbeef0123456789",
        title: "Add retry",
        committedAt: "2026-11-14T11:00:00Z",
      },
    ]);
    expect(prompt).toContain("!12 Lower timeout");
    expect(prompt).toContain("commit deadbeef0123 Add retry");
    expect(prompt).toContain("ONE `kit::docs` MR");
    expect(prompt).toContain("capped at 200 lines");
    expect(prompt).toContain("open nothing and stop");
  });
});

describe("findUndocumentedCommits", () => {
  it("counts a plain push with no merge request as a gap", async () => {
    const gaps = await findUndocumentedCommits({
      commits: [{ id: "abc123", title: "hotfix", parent_ids: ["parent"] }],
      mergeRequestsFor: async () => [],
      since: SINCE,
    });
    expect(gaps).toEqual([
      {
        kind: "commit",
        sha: "abc123",
        title: "hotfix",
        committedAt: SINCE.toISOString(),
      },
    ]);
  });

  it("skips a merge commit, which carries the change", async () => {
    const mergeRequestsFor = vi.fn(async () => []);
    const gaps = await findUndocumentedCommits({
      commits: [{ id: "m1", title: "Merge branch x", parent_ids: ["a", "b"] }],
      mergeRequestsFor,
      since: SINCE,
    });
    expect(gaps).toEqual([]);
    expect(mergeRequestsFor).not.toHaveBeenCalled();
  });

  it("skips a commit a squash merge links to its MR", async () => {
    const gaps = await findUndocumentedCommits({
      commits: [{ id: "squash", title: "feat", parent_ids: ["parent"] }],
      mergeRequestsFor: async () => [{ iid: 4 }],
      since: SINCE,
    });
    expect(gaps).toEqual([]);
  });
});

describe("runDocumenterSweep", () => {
  afterEach(() => vi.unstubAllGlobals());

  const env = {
    GITLAB_TOKEN: "glpat-test",
    KIT_TOKEN_DOCUMENTER: "glpat-test",
    GITLAB_HOST: "gitlab.example",
    CI_PROJECT_ID: "102",
    CI_PROJECT_PATH: "slopkit/agency",
    CI_PROJECT_URL: "https://gitlab.example/slopkit/agency",
    CI_DEFAULT_BRANCH: "main",
  };

  /** A project without merges, whose commit list gives `commits`. */
  function stubGitLab(commits: () => Response) {
    vi.stubGlobal("fetch", async (url: string | URL) =>
      String(url).includes("/repository/commits") ? commits() : Response.json([])
    );
  }

  it("fails when the commits cannot be read, instead of finding nothing missing", async () => {
    stubGitLab(() => new Response("bad gateway", { status: 502 }));
    await expect(runDocumenterSweep(env)).rejects.toThrow(/list commits.*502/);
  });

  it("reports a window without changes", async () => {
    stubGitLab(() => Response.json([]));
    await expect(runDocumenterSweep(env)).resolves.toMatch(/nothing missing since/);
  });
});
