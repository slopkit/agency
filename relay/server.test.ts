import { describe, it, expect } from "vitest";
import {
  hasKitOrStatusLabelChange,
  isOnlyNextLabelChange,
  mapWebhookToTriggerVars,
  projectFromWebhook,
} from "./server.ts";

describe("mapWebhookToTriggerVars", () => {
  it("maps issue open", () => {
    const vars = mapWebhookToTriggerVars({
      object_kind: "issue",
      object_attributes: { action: "open", iid: 9 },
    });
    expect(vars).toEqual({
      KIT_EVENT: "issue",
      KIT_ACTION: "open",
      KIT_IID: "9",
      KIT_MESSAGE: "Sync issue #9 (open)",
    });
  });

  it("maps merge request note from a human", () => {
    const vars = mapWebhookToTriggerVars({
      object_kind: "note",
      user: { username: "wsosnowski" },
      object_attributes: { id: 1, note: "please deepen auth" },
      merge_request: { iid: 3 },
    });
    expect(vars?.KIT_EVENT).toBe("note");
    expect(vars?.KIT_MR_IID).toBe("3");
    expect(vars?.KIT_NOTE_BODY).toBe("please deepen auth");
  });

  it("ignores bot notes", () => {
    expect(
      mapWebhookToTriggerVars({
        object_kind: "note",
        user: { username: "group_158_bot_abc" },
        object_attributes: { id: 1, note: "agent reply" },
        merge_request: { iid: 3 },
      }),
    ).toBeNull();
    expect(
      mapWebhookToTriggerVars({
        object_kind: "note",
        user: { username: "kit-scaffolder" },
        object_attributes: { id: 1, note: "agent reply" },
        merge_request: { iid: 3 },
      }),
    ).toBeNull();
  });

  it("ignores MR open/reopen (native pipeline already runs)", () => {
    expect(
      mapWebhookToTriggerVars({
        object_kind: "merge_request",
        object_attributes: {
          action: "open",
          iid: 4,
          labels: [{ title: "kit::spec" }, { title: "status::draft" }],
        },
      }),
    ).toBeNull();
    expect(
      mapWebhookToTriggerVars({
        object_kind: "merge_request",
        object_attributes: {
          action: "reopen",
          iid: 4,
          labels: [{ title: "kit::task" }, { title: "status::draft" }],
        },
      }),
    ).toBeNull();
  });

  it("ignores MR updates that only change next:: labels", () => {
    expect(
      mapWebhookToTriggerVars({
        object_kind: "merge_request",
        object_attributes: {
          action: "update",
          iid: 4,
          labels: [
            { title: "kit::spec" },
            { title: "next::scaffolder" },
          ],
        },
        changes: {
          labels: {
            previous: [{ title: "kit::spec" }],
            current: [
              { title: "kit::spec" },
              { title: "next::scaffolder" },
            ],
          },
        },
      }),
    ).toBeNull();
  });

  it("ignores MR updates without kit/status label changes (pipeline churn)", () => {
    expect(
      mapWebhookToTriggerVars({
        object_kind: "merge_request",
        object_attributes: {
          action: "update",
          iid: 4,
          labels: [{ title: "kit::task" }, { title: "status::draft" }],
        },
        changes: {
          title: { previous: "a", current: "b" },
        },
      }),
    ).toBeNull();
  });

  it("dispatches MR updates when status:: changes", () => {
    const vars = mapWebhookToTriggerVars({
      object_kind: "merge_request",
      object_attributes: {
        action: "update",
        iid: 4,
        labels: [
          { title: "kit::task" },
          { title: "status::ready-for-review" },
        ],
      },
      changes: {
        labels: {
          previous: [
            { title: "kit::task" },
            { title: "status::ready" },
          ],
          current: [
            { title: "kit::task" },
            { title: "status::ready-for-review" },
          ],
        },
      },
    });
    expect(vars?.KIT_AGENT_ROLE).toBe("reviewer");
  });

  it("ignores unknown events", () => {
    expect(mapWebhookToTriggerVars({ object_kind: "pipeline" })).toBeNull();
  });
});

describe("isOnlyNextLabelChange", () => {
  it("detects next:: add/remove only", () => {
    expect(
      isOnlyNextLabelChange({
        changes: {
          labels: {
            previous: [{ title: "kit::task" }, { title: "next::developer" }],
            current: [{ title: "kit::task" }],
          },
        },
      }),
    ).toBe(true);
  });

  it("is false when status also changes", () => {
    expect(
      isOnlyNextLabelChange({
        changes: {
          labels: {
            previous: [{ title: "status::ready" }],
            current: [
              { title: "status::ready-for-review" },
              { title: "next::reviewer" },
            ],
          },
        },
      }),
    ).toBe(false);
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
    ).toEqual({ id: "317", defaultBranch: "main" });
  });
});
