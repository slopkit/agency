import { describe, expect, it } from "vitest";
import { webhookRefusalLine, webhookTarget } from "./webhook-refusal.ts";

describe("webhookTarget", () => {
  it("reads the merge request of a merge request event", () => {
    expect(webhookTarget({
      object_kind: "merge_request",
      project: { id: 102 },
      object_attributes: { iid: 288 },
    })).toEqual({ projectId: "102", mrIid: 288 });
  });

  it("reads the merge request a note or pipeline event carries", () => {
    for (const kind of ["note", "pipeline"]) {
      expect(webhookTarget({
        object_kind: kind,
        project: { id: 364 },
        merge_request: { iid: 102 },
      })).toEqual({ projectId: "364", mrIid: 102 });
    }
  });

  it("takes project_id from a push and names no merge request", () => {
    expect(webhookTarget({ object_kind: "push", project_id: 5 })).toEqual({
      projectId: "5",
    });
  });

  it("knows nothing about a body that was never parsed", () => {
    expect(webhookTarget(null)).toEqual({});
  });
});

describe("webhookRefusalLine", () => {
  it("is one greppable line with what the relay knew", () => {
    expect(webhookRefusalLine({
      status: 400,
      reason: "body too large",
      gitlabEvent: "Merge Request Hook",
      bytes: 77810,
      projectId: "102",
      mrIid: 288,
    })).toBe(
      'relay: webhook refused status=400 event="Merge Request Hook" project=102 mr=!288 bytes=77810 reason="body too large"',
    );
  });
});
