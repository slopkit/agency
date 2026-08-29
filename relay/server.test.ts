import { describe, it, expect } from "vitest";
import {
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

  it("maps MR update with labels to KIT_AGENT_ROLE", () => {
    const vars = mapWebhookToTriggerVars({
      object_kind: "merge_request",
      object_attributes: {
        action: "update",
        iid: 4,
        labels: [{ title: "kit::spec" }, { title: "status::draft" }],
      },
    });
    expect(vars?.KIT_AGENT_ROLE).toBe("scaffolder");
  });

  it("ignores unknown events", () => {
    expect(mapWebhookToTriggerVars({ object_kind: "pipeline" })).toBeNull();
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
