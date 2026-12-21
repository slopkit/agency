import { describe, expect, it } from "vitest";
import { gitLabEvent, gitLabState, repoFromGitLab } from "./gitlab-events.ts";

const ZERO = "0000000000000000000000000000000000000000";

describe("gitLabState", () => {
  it("maps GitLab's state words and blanks the rest", () => {
    expect(gitLabState("opened")).toBe("open");
    expect(gitLabState("merged")).toBe("merged");
    expect(gitLabState("closed")).toBe("closed");
    expect(gitLabState("locked")).toBe("locked");
    expect(gitLabState("reopened")).toBe("");
    expect(gitLabState(undefined)).toBe("");
  });
});

describe("repoFromGitLab", () => {
  it("is null without a project id", () => {
    expect(repoFromGitLab({})).toBeNull();
    expect(repoFromGitLab({ project: { path_with_namespace: "a/b" } })).toBeNull();
  });

  it("keeps the default branch only when the payload has one", () => {
    expect(repoFromGitLab({ project: { id: 7 } })).toEqual({ id: "7" });
    expect(repoFromGitLab({ project: { id: 7, default_branch: "trunk" } }))
      .toEqual({ id: "7", defaultBranch: "trunk" });
  });

  it("reads the namespace from a string, an object, or the path", () => {
    expect(repoFromGitLab({ project: { id: 1, namespace: "grp" } })?.namespace)
      .toBe("grp");
    expect(repoFromGitLab({
      project: { id: 1, namespace: { full_path: "grp/sub" } },
    })?.namespace).toBe("grp/sub");
    expect(repoFromGitLab({
      project: { id: 1, path_with_namespace: "grp/sub/app" },
    })).toEqual({ id: "1", path: "grp/sub/app", namespace: "grp/sub" });
  });
});

describe("gitLabEvent", () => {
  it("reads a branch push", () => {
    const event = gitLabEvent({
      object_kind: "push",
      ref: "refs/heads/main",
      before: "aaa",
      after: "bbb",
      checkout_sha: "bbb",
      user: { id: 3, username: "alice" },
      project: { id: 42, default_branch: "main" },
    });
    expect(event).toEqual({
      hostKind: "push",
      repo: { id: "42", defaultBranch: "main" },
      actor: { id: 3, username: "alice" },
      kind: "push",
      ref: "refs/heads/main",
      sha: "bbb",
      previousSha: "aaa",
      deleted: false,
    });
  });

  it("marks a deleted branch", () => {
    const event = gitLabEvent({
      object_kind: "push",
      ref: "refs/heads/gone",
      before: "aaa",
      after: ZERO,
      checkout_sha: null,
    });
    expect(event).toMatchObject({ kind: "push", sha: null, deleted: true });
  });

  it("reads an MR event with its label delta", () => {
    const event = gitLabEvent({
      object_kind: "merge_request",
      object_attributes: {
        action: "update",
        iid: 12,
        id: 900,
        title: "Fix",
        state: "opened",
        target_branch: "main",
        labels: [{ title: "kit::task" }],
        url: "https://gitlab.example/g/p/-/merge_requests/12",
      },
      merge_request: { author: { username: "bot-developer" } },
      changes: {
        labels: {
          previous: [],
          current: [{ title: "kit::task" }],
        },
      },
    });
    expect(event.kind).toBe("change");
    if (event.kind !== "change") return;
    expect(event.action).toBe("update");
    expect(event.change).toEqual({
      number: 12,
      id: 900,
      title: "Fix",
      state: "open",
      labels: ["kit::task"],
      url: "https://gitlab.example/g/p/-/merge_requests/12",
      targetBranch: "main",
      author: { username: "bot-developer" },
    });
    expect(event.labelDelta.added).toEqual(["kit::task"]);
  });

  it("falls back to top-level labels and the merge_request URL", () => {
    const event = gitLabEvent({
      object_kind: "merge_request",
      object_attributes: { action: "open", iid: 4 },
      labels: [{ title: "status::ready" }],
      merge_request: { web_url: "https://gitlab.example/mr/4" },
    });
    if (event.kind !== "change") throw new Error(event.kind);
    expect(event.change.labels).toEqual(["status::ready"]);
    expect(event.change.url).toBe("https://gitlab.example/mr/4");
  });

  it("reads an MR note", () => {
    const event = gitLabEvent({
      object_kind: "note",
      user: { username: "alice" },
      object_attributes: { id: 5, note: "@agency reviewer", system: false },
      merge_request: {
        iid: 3,
        id: 99,
        title: "Add",
        state: "merged",
        labels: [{ title: "kit::task" }],
        web_url: "https://gitlab.example/mr/3",
      },
    });
    expect(event).toMatchObject({
      kind: "note",
      actor: { username: "alice" },
      note: { id: 5, body: "@agency reviewer", system: false },
      change: {
        number: 3,
        id: 99,
        title: "Add",
        state: "merged",
        labels: ["kit::task"],
        url: "https://gitlab.example/mr/3",
      },
    });
  });

  it("reads an issue note without a change", () => {
    const event = gitLabEvent({
      object_kind: "note",
      object_attributes: { id: "8", note: "sync" },
      issue: { iid: 2 },
    });
    if (event.kind !== "note") throw new Error(event.kind);
    expect(event.change).toBeUndefined();
    expect(event.issueNumber).toBe(2);
    expect(event.note.id).toBe(8);
  });

  it("reads a pipeline as a CI run", () => {
    const event = gitLabEvent({
      object_kind: "pipeline",
      object_attributes: {
        id: 77,
        status: "failed",
        ref: "feature",
        url: "https://gitlab.example/p/77",
      },
      merge_request: { iid: 6, author: { username: "bot-developer" } },
    });
    expect(event).toMatchObject({
      kind: "ci",
      runId: 77,
      status: "failed",
      ref: "feature",
      url: "https://gitlab.example/p/77",
      changeNumber: 6,
      changeAuthor: { username: "bot-developer" },
    });
  });

  it("reads an issue event", () => {
    expect(gitLabEvent({
      object_kind: "issue",
      object_attributes: { action: "open", iid: 9 },
    })).toMatchObject({ kind: "issue", action: "open", number: 9 });
  });

  it("keeps anything else as other", () => {
    expect(gitLabEvent({ object_kind: "wiki_page" }))
      .toMatchObject({ kind: "other", hostKind: "wiki_page" });
    expect(gitLabEvent({ object_kind: "merge_request" }))
      .toMatchObject({ kind: "other", hostKind: "merge_request" });
    expect(gitLabEvent({})).toMatchObject({ kind: "other", hostKind: "?" });
  });
});
