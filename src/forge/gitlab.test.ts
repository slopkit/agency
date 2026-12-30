import { describe, expect, it, vi } from "vitest";
import type { GitLabClient, GitLabMr } from "../gitlab/client.ts";
import { changeFromGitLab, gitLabForge, gitLabUpdateBody } from "./gitlab.ts";

const mr: GitLabMr = {
  id: 9001,
  iid: 12,
  title: "Draft: fix the relay",
  description: "body",
  state: "opened",
  author: { username: "bot-developer" },
  labels: ["status::in-progress"],
  draft: true,
  web_url: "https://gitlab.example/g/p/-/merge_requests/12",
  source_branch: "plan/fix",
  target_branch: "main",
  sha: "abc123",
  has_conflicts: false,
};

describe("changeFromGitLab", () => {
  it("names a merge request in the forge's words", () => {
    expect(changeFromGitLab(mr)).toEqual({
      number: 12,
      id: 9001,
      title: "Draft: fix the relay",
      description: "body",
      state: "open",
      author: { username: "bot-developer" },
      labels: ["status::in-progress"],
      draft: true,
      url: "https://gitlab.example/g/p/-/merge_requests/12",
      sourceBranch: "plan/fix",
      targetBranch: "main",
      headSha: "abc123",
      hasConflicts: false,
    });
  });

  it("maps every GitLab state, keeping locked apart from open", () => {
    const state = (s: string) => changeFromGitLab({ ...mr, state: s }).state;
    expect(state("opened")).toBe("open");
    expect(state("closed")).toBe("closed");
    expect(state("merged")).toBe("merged");
    expect(state("locked")).toBe("locked");
  });

  it("reads a sparse payload without inventing fields", () => {
    const sparse = changeFromGitLab({
      iid: 3,
      state: "merged",
    } as unknown as GitLabMr);
    expect(sparse.labels).toEqual([]);
    expect(sparse.draft).toBe(false);
    expect(sparse.description).toBeNull();
    expect("headSha" in sparse).toBe(false);
    expect("hasConflicts" in sparse).toBe(false);
  });
});

describe("gitLabUpdateBody", () => {
  it("sends labels as GitLab's comma list and only the fields given", () => {
    expect(gitLabUpdateBody({ labels: ["a", "b::c"] })).toEqual({
      labels: "a,b::c",
    });
    expect(gitLabUpdateBody({ draft: false, title: "t" })).toEqual({
      draft: false,
      title: "t",
    });
    expect(gitLabUpdateBody({ labels: [] })).toEqual({ labels: "" });
  });
});

describe("GitLabForge", () => {
  it("makes the same client call the module made before", async () => {
    const client = {
      updateMergeRequest: vi.fn(async () => mr),
      listMergeRequestsByLabels: vi.fn(async () => ({ mrs: [mr], pages: 1 })),
      listMergeRequestPipelines: vi.fn(async () => [
        { id: 1, status: "success", web_url: "https://p/1" },
        { id: 2, status: "skipped" },
      ]),
    } as unknown as GitLabClient;
    const forge = gitLabForge(client);

    await forge.updateChange(12, { labels: ["x"] });
    expect(client.updateMergeRequest).toHaveBeenCalledWith(12, { labels: "x" });

    const open = await forge.listOpenChangesByLabels(["kit::spec"]);
    expect(open.map((c) => c.number)).toEqual([12]);

    expect(await forge.listCiRuns(12)).toEqual([
      { id: 1, status: "success", url: "https://p/1" },
      { id: 2, status: "skipped" },
    ]);
  });

  it("lists a run's jobs, and answers null when the read fails", async () => {
    const listPipelineJobs = vi.fn(async () => [
      { id: 11, name: "test-node", status: "success", web_url: "https://p/j/11" },
      { id: 12, name: "lint", status: "failed" },
    ]);
    const client = { listPipelineJobs } as unknown as GitLabClient;
    expect(await gitLabForge(client).listCiRunJobs(5)).toEqual([
      { id: 11, name: "test-node", status: "success", url: "https://p/j/11" },
      { id: 12, name: "lint", status: "failed" },
    ]);
    expect(listPipelineJobs).toHaveBeenCalledWith(5);

    const failing = {
      listPipelineJobs: vi.fn(async () => {
        throw new Error("500 second page");
      }),
    } as unknown as GitLabClient;
    expect(await gitLabForge(failing).listCiRunJobs(5)).toBeNull();
  });

  it("reads the latest default-branch pipeline, skipping merged-results pipelines", async () => {
    const client = {
      getProject: vi.fn(async () => ({ default_branch: "main" })),
      listProjectPipelines: vi.fn(async () => [
        {
          id: 6,
          status: "failed",
          source: "merge_request_event",
          web_url: "https://p/6",
        },
        { id: 5, status: "success", source: "push", web_url: "https://p/5" },
      ]),
    } as unknown as GitLabClient;
    expect(await gitLabForge(client).latestDefaultBranchPipeline()).toEqual({
      id: 5,
      status: "success",
      url: "https://p/5",
    });
    expect(client.listProjectPipelines).toHaveBeenCalledWith({
      ref: "main",
      perPage: 20,
    });
  });
});
