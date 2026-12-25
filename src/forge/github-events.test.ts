import { createHmac } from "node:crypto";
import { describe, expect, it } from "vitest";
import { gitHubEvent, verifyGitHubSignature } from "./github-events.ts";

const repository = {
  id: 55,
  full_name: "acme/app",
  default_branch: "main",
  owner: { login: "acme" },
};
const sender = { id: 3, login: "alice" };
const pull = {
  number: 7,
  id: 700,
  title: "Add thing",
  state: "open",
  merged_at: null,
  html_url: "https://github.com/acme/app/pull/7",
  labels: [{ name: "status:ready-for-review" }],
  base: { ref: "main" },
  user: { id: 1, login: "bob" },
};

describe("verifyGitHubSignature", () => {
  const body = '{"a":1}';
  const good = "sha256=" + createHmac("sha256", "s3cret").update(body).digest("hex");

  it("admits the HMAC of the raw body", () => {
    expect(verifyGitHubSignature("s3cret", body, good)).toBe(true);
    expect(verifyGitHubSignature("s3cret", Buffer.from(body), good)).toBe(true);
  });

  it("refuses a wrong, missing or malformed signature", () => {
    expect(verifyGitHubSignature("other", body, good)).toBe(false);
    expect(verifyGitHubSignature("s3cret", body + " ", good)).toBe(false);
    expect(verifyGitHubSignature("s3cret", body, null)).toBe(false);
    expect(verifyGitHubSignature("s3cret", body, "sha1=abc")).toBe(false);
    expect(verifyGitHubSignature("", body, good)).toBe(false);
  });
});

describe("gitHubEvent", () => {
  it("reads a label change as an update with its delta", () => {
    const event = gitHubEvent("pull_request", {
      action: "labeled",
      label: { name: "status:ready-for-review" },
      pull_request: pull,
      repository,
      sender,
    });
    expect(event).toEqual({
      hostKind: "pull_request.labeled",
      repo: { id: "55", defaultBranch: "main", path: "acme/app", namespace: "acme" },
      actor: { id: 3, username: "alice" },
      kind: "change",
      action: "update",
      change: {
        number: 7,
        id: 700,
        title: "Add thing",
        state: "open",
        labels: ["status::ready-for-review"],
        url: "https://github.com/acme/app/pull/7",
        targetBranch: "main",
        mergedAt: null,
        author: { id: 1, username: "bob" },
      },
      labelDelta: { added: ["status::ready-for-review"], removed: [] },
    });
  });

  it("reads a merged close as merge and a plain close as close", () => {
    const merged = gitHubEvent("pull_request", {
      action: "closed",
      pull_request: { ...pull, state: "closed", merged: true, merged_at: "t" },
      repository,
    });
    expect(merged.kind === "change" && merged.action).toBe("merge");
    expect(merged.kind === "change" && merged.change.state).toBe("merged");
    const closed = gitHubEvent("pull_request", {
      action: "closed",
      pull_request: { ...pull, state: "closed", merged: false },
      repository,
    });
    expect(closed.kind === "change" && closed.action).toBe("close");
    const opened = gitHubEvent("pull_request", {
      action: "opened",
      pull_request: pull,
      repository,
    });
    expect(opened.kind === "change" && opened.action).toBe("open");
  });

  it("reads a comment on a pull request as a note on the change", () => {
    const event = gitHubEvent("issue_comment", {
      action: "created",
      comment: { id: 11, body: "@agency developer go" },
      issue: { ...pull, pull_request: { url: "x" } },
      repository,
      sender,
    });
    expect(event.kind).toBe("note");
    if (event.kind !== "note") return;
    expect(event.note).toEqual({ id: 11, body: "@agency developer go", system: false });
    expect(event.change?.number).toBe(7);
    expect(event.issueNumber).toBeUndefined();
  });

  it("reads a comment on an issue as a note on the issue", () => {
    const event = gitHubEvent("issue_comment", {
      action: "created",
      comment: { id: 12, body: "hi" },
      issue: { number: 3, title: "Bug" },
      repository,
    });
    expect(event.kind === "note" && event.issueNumber).toBe(3);
    expect(event.kind === "note" && event.change).toBeUndefined();
  });

  it("says whether a comment's author may write to the repository", () => {
    const note = (association?: string) => gitHubEvent("issue_comment", {
      action: "created",
      comment: { id: 12, body: "hi", ...(association ? { author_association: association } : {}) },
      issue: { number: 3, title: "Bug" },
      repository,
    });
    for (const writer of ["OWNER", "MEMBER", "COLLABORATOR"]) {
      expect(note(writer)).toMatchObject({ authorCanWrite: true });
    }
    for (const reader of ["CONTRIBUTOR", "FIRST_TIME_CONTRIBUTOR", "NONE"]) {
      expect(note(reader)).toMatchObject({ authorCanWrite: false });
    }
    expect(note()).not.toHaveProperty("authorCanWrite");
  });

  it("ignores edited comments and empty reviews", () => {
    expect(gitHubEvent("issue_comment", {
      action: "edited",
      comment: { id: 1, body: "x" },
      issue: pull,
      repository,
    }).kind).toBe("other");
    expect(gitHubEvent("pull_request_review", {
      action: "submitted",
      review: { id: 2, body: "" },
      pull_request: pull,
      repository,
    }).kind).toBe("other");
  });

  it("reads a review comment as a note on the change", () => {
    const event = gitHubEvent("pull_request_review_comment", {
      action: "created",
      comment: { id: 13, body: "nit" },
      pull_request: pull,
      repository,
    });
    expect(event.kind === "note" && event.change?.number).toBe(7);
  });

  it("reads a push, a branch deletion and a tag", () => {
    const push = gitHubEvent("push", {
      ref: "refs/heads/main",
      before: "a".repeat(40),
      after: "b".repeat(40),
      repository,
    });
    expect(push).toMatchObject({
      kind: "push",
      ref: "refs/heads/main",
      sha: "b".repeat(40),
      previousSha: "a".repeat(40),
      deleted: false,
    });
    expect(gitHubEvent("push", {
      ref: "refs/heads/x",
      before: "a".repeat(40),
      after: "0".repeat(40),
      deleted: true,
      repository,
    })).toMatchObject({ sha: null, deleted: true });
    expect(gitHubEvent("push", {
      ref: "refs/tags/v1",
      before: "0".repeat(40),
      after: "c".repeat(40),
      repository,
    })).toMatchObject({ sha: null, previousSha: null, deleted: false });
  });

  it("reads a finished workflow run as a CI event in pipeline words", () => {
    const event = gitHubEvent("workflow_run", {
      action: "completed",
      workflow_run: {
        id: 99,
        status: "completed",
        conclusion: "failure",
        head_branch: "feature",
        html_url: "https://github.com/acme/app/actions/runs/99",
        pull_requests: [{ number: 7 }],
      },
      repository,
    });
    expect(event).toMatchObject({
      kind: "ci",
      runId: 99,
      status: "failed",
      ref: "feature",
      changeNumber: 7,
    });
  });

  it("reads issues and unknown events", () => {
    expect(gitHubEvent("issues", {
      action: "opened",
      issue: { number: 4 },
      repository,
    })).toMatchObject({ kind: "issue", action: "open", number: 4 });
    expect(gitHubEvent("ping", { zen: "z", repository }).kind).toBe("other");
  });
});
