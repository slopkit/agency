import { describe, expect, it } from "vitest";
import { availableActions, isTaskAction, planStatusAction } from "./actions.ts";

describe("planStatusAction", () => {
  it("moves draft to ready on approve-design and keeps the other labels", () => {
    expect(planStatusAction("approve-design", ["kit::spec", "status::draft"])).toEqual({
      ok: true,
      from: "status::draft",
      to: "status::ready",
      labels: ["kit::spec", "status::ready"],
    });
  });

  it("requests changes only on a change waiting for review", () => {
    expect(planStatusAction("request-changes", ["status::ready-for-review"]).ok).toBe(true);
    expect(planStatusAction("request-changes", ["status::in-progress"])).toEqual({
      ok: false,
      error: "request-changes needs status::ready-for-review; the task is status::in-progress",
    });
  });

  it("unblocks to draft, and refuses actions that are not status moves", () => {
    expect(planStatusAction("unblock", ["status::blocked"]).ok).toBe(true);
    expect(planStatusAction("unblock", [])).toMatchObject({ ok: false, error: expect.stringContaining("unlabelled") });
    expect(planStatusAction("merge", ["status::approved"])).toMatchObject({ ok: false });
  });
});

describe("availableActions", () => {
  it("offers the status move that fits, merge, and stop with a live session", () => {
    expect(availableActions({ labels: ["status::draft"], state: "open", hasSession: false }))
      .toEqual(["approve-design", "merge"]);
    expect(availableActions({ labels: ["status::ready-for-review"], state: "open", hasSession: true }))
      .toEqual(["request-changes", "merge", "stop"]);
    expect(availableActions({ labels: ["status::draft"], state: "merged", hasSession: true })).toEqual([]);
  });

  it("knows its own action names", () => {
    expect(isTaskAction("merge")).toBe(true);
    expect(isTaskAction("delete")).toBe(false);
  });
});
