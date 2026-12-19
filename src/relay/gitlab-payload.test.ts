import { describe, expect, it } from "vitest";
import { gitLabEvent } from "../forge/gitlab-events.ts";
import {
  hasKitOrStatusLabelChange,
  mapWebhookToTriggerVars,
  projectFromWebhook,
  pushCheckoutSha,
  pushDeletedBranch,
  pushPreviousSha,
} from "./gitlab-payload.ts";

describe("mapWebhookToTriggerVars", () => {
  it("maps issue open for sync pipeline", () => {
    const vars = mapWebhookToTriggerVars(gitLabEvent({
      object_kind: "issue",
      object_attributes: { action: "open", iid: 9 },
    }));
    expect(vars).toEqual({
      KIT_EVENT: "issue",
      KIT_ACTION: "open",
      KIT_IID: "9",
      KIT_MESSAGE: "Sync issue #9 (open)",
    });
  });

  it("ignores issue writes by an access-token bot", () => {
    // The stall report's own bookkeeping lands on issue #5 every night; before
    // this rule that write started the full `main` pipeline seconds after the
    // maintenance schedule started the same work.
    for (const username of ["group_365_bot_9f2c", "project_42_bot", "group_1_bot_"]) {
      expect(
        mapWebhookToTriggerVars(gitLabEvent({
          object_kind: "issue",
          user: { username },
          object_attributes: { action: "update", iid: 5 },
        })),
      ).toBeNull();
    }
  });

  it("still syncs issue writes by a human or a bot-* role", () => {
    // The actor rule exists so our bookkeeping starts no pipeline, not as a
    // security boundary: the guardian's and janitor's own findings must keep
    // mirroring, and a human whose name merely contains "bot" too.
    for (const username of ["wsosnowski", "bot-guardian", "bot-janitor", "robotnic"]) {
      expect(
        mapWebhookToTriggerVars(gitLabEvent({
          object_kind: "issue",
          user: { username },
          object_attributes: { action: "update", iid: 5 },
        })),
      ).toMatchObject({ KIT_EVENT: "issue", KIT_IID: "5" });
    }
  });

  it("maps issue notes for sync; ignores MR notes (dispatch path)", () => {
    expect(
      mapWebhookToTriggerVars(gitLabEvent({
        object_kind: "note",
        user: { username: "alice" },
        object_attributes: { id: 1, note: "sync me" },
        issue: { iid: 2 },
      })),
    ).toMatchObject({ KIT_EVENT: "note", KIT_IID: "2" });

    expect(
      mapWebhookToTriggerVars(gitLabEvent({
        object_kind: "note",
        user: { username: "alice" },
        object_attributes: { id: 1, note: "please deepen auth" },
        merge_request: { iid: 3, id: 99 },
      })),
    ).toBeNull();
  });

  it("ignores bot notes", () => {
    expect(
      mapWebhookToTriggerVars(gitLabEvent({
        object_kind: "note",
        user: { username: "group_158_bot_abc" },
        object_attributes: { id: 1, note: "agent reply" },
        issue: { iid: 3 },
      })),
    ).toBeNull();
  });

  it("ignores unknown events", () => {
    expect(mapWebhookToTriggerVars(gitLabEvent({ object_kind: "pipeline" }))).toBeNull();
  });
});

describe("hasKitOrStatusLabelChange", () => {
  it("detects status:: changes", () => {
    expect(
      hasKitOrStatusLabelChange({
        changes: {
          labels: {
            previous: [{ title: "status::ready" }],
            current: [{ title: "status::ready-for-review" }],
          },
        },
      }),
    ).toBe(true);
  });

  it("is false for next::-only deltas", () => {
    expect(
      hasKitOrStatusLabelChange({
        changes: {
          labels: {
            previous: [{ title: "kit::task" }],
            current: [{ title: "kit::task" }, { title: "next::planner" }],
          },
        },
      }),
    ).toBe(false);
  });
});

describe("projectFromWebhook", () => {
  it("reads project id and default branch", () => {
    expect(
      projectFromWebhook({
        project: { id: 317, default_branch: "main" },
      }),
    ).toMatchObject({ id: "317", defaultBranch: "main" });
  });

  it("reads path_with_namespace and namespace for kit-memory", () => {
    expect(
      projectFromWebhook({
        project: {
          id: 391,
          path_with_namespace: "slopkit/child-app",
          namespace: "slopkit",
        },
      }),
    ).toEqual({
      id: "391",
      defaultBranch: "main",
      pathWithNamespace: "slopkit/child-app",
      namespace: "slopkit",
    });
  });
});

describe("pushCheckoutSha", () => {
  it("reads a branch push SHA", () => {
    expect(pushCheckoutSha({
      object_kind: "push",
      ref: "refs/heads/main",
      checkout_sha: "abc123",
      after: "abc123",
    })).toBe("abc123");
  });

  it("ignores tags, deleted branches, and non-push events", () => {
    expect(pushCheckoutSha({
      object_kind: "push",
      ref: "refs/tags/v1",
      checkout_sha: "abc123",
    })).toBeNull();
    expect(pushCheckoutSha({
      object_kind: "push",
      ref: "refs/heads/gone",
      after: "0000000000000000000000000000000000000000",
      checkout_sha: null,
    })).toBeNull();
    expect(pushCheckoutSha({ object_kind: "note" })).toBeNull();
  });
});

describe("pushPreviousSha", () => {
  it("reads the previous SHA from a branch push", () => {
    expect(pushPreviousSha({
      object_kind: "push",
      ref: "refs/heads/main",
      before: "0123456789abcdef",
      after: "fedcba9876543210",
    })).toBe("0123456789abcdef");
  });

  it("returns null for a new branch, deleted ref, tag, and non-push", () => {
    expect(pushPreviousSha({
      object_kind: "push",
      ref: "refs/heads/new",
      before: "0000000000000000000000000000000000000000",
      after: "fedcba9876543210",
    })).toBeNull();
    expect(pushPreviousSha({
      object_kind: "push",
      ref: "refs/heads/gone",
      before: "",
      after: "0000000000000000000000000000000000000000",
    })).toBeNull();
    expect(pushPreviousSha({
      object_kind: "push",
      ref: "refs/tags/v1",
      before: "0123456789abcdef",
    })).toBeNull();
    expect(pushPreviousSha({ object_kind: "note" })).toBeNull();
  });
});

describe("pushDeletedBranch", () => {
  it("recognizes a branch deletion and ignores tags and live pushes", () => {
    expect(pushDeletedBranch({
      object_kind: "push",
      ref: "refs/heads/gone",
      after: "0000000000000000000000000000000000000000",
      checkout_sha: null,
    })).toBe(true);
    expect(pushDeletedBranch({
      object_kind: "push",
      ref: "refs/heads/main",
      after: "deadbeef",
    })).toBe(false);
    expect(pushDeletedBranch({
      object_kind: "push",
      ref: "refs/tags/v1",
      after: "0000000000000000000000000000000000000000",
    })).toBe(false);
    expect(pushDeletedBranch({ object_kind: "note" })).toBe(false);
  });
});
