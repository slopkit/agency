import { describe, expect, it, vi } from "vitest";
import type { ToolStep } from "@flue/runtime";
import { HUMAN, STATUS } from "../../gitlab/labels.ts";
import type { ToolContext } from "../types.ts";
import { revokeApproval } from "./approval.ts";

const stepStub: ToolStep = {
  async do(_name, fn) {
    return await fn();
  },
};

function ctx(labels: string[]): ToolContext & {
  updateMergeRequest: ReturnType<typeof vi.fn>;
  unapproveMergeRequest: ReturnType<typeof vi.fn>;
  createMrNote: ReturnType<typeof vi.fn>;
} {
  const updateMergeRequest = vi.fn(async () => ({}));
  const unapproveMergeRequest = vi.fn(async () => undefined);
  const createMrNote = vi.fn(async () => ({ id: 1 }));
  const gitlab = {
    getMergeRequest: vi.fn(async () => ({
      id: 1,
      iid: 3,
      state: "opened",
      labels,
      source_branch: "plan/x",
      target_branch: "main",
      has_conflicts: false,
    })),
    updateMergeRequest,
    unapproveMergeRequest,
    createMrNote,
  };
  return {
    role: "reviewer",
    projectId: "1",
    mrIid: 3,
    gitlab: gitlab as unknown as ToolContext["gitlab"],
    getCurrentLabels: async () => labels,
    getLabelEvents: async () => [],
    applyStatusChange: async () => undefined,
    updateMergeRequest,
    unapproveMergeRequest,
    createMrNote,
  } as ToolContext & {
    updateMergeRequest: ReturnType<typeof vi.fn>;
    unapproveMergeRequest: ReturnType<typeof vi.fn>;
    createMrNote: ReturnType<typeof vi.fn>;
  };
}

describe("revokeApproval", () => {
  it("removes the label, unapproves, and posts the reason", async () => {
    const made = ctx([STATUS.deployApproved, HUMAN.approved]);
    const result = await revokeApproval(
      made,
      { reason: "The plan changed to a different data model." },
      stepStub,
    );
    expect(result.revoked).toBe(true);
    expect(made.updateMergeRequest).toHaveBeenCalledWith(3, {
      labels: STATUS.deployApproved,
    });
    expect(made.unapproveMergeRequest).toHaveBeenCalledWith(3);
    const note = String(made.createMrNote.mock.calls[0]?.[1] ?? "");
    expect(note).toContain("revoked the human approval");
    expect(note).toContain("different data model");
  });

  it("does nothing when the MR is not approved", async () => {
    const made = ctx([STATUS.deployApproved]);
    const result = await revokeApproval(made, { reason: "why" }, stepStub);
    expect(result).toEqual({ revoked: false, reason: "not_approved" });
    expect(made.updateMergeRequest).not.toHaveBeenCalled();
    expect(made.unapproveMergeRequest).not.toHaveBeenCalled();
  });

  it("refuses without a reason", async () => {
    const made = ctx([HUMAN.approved]);
    await expect(revokeApproval(made, { reason: "  " }, stepStub))
      .rejects.toThrow(/needs a reason/);
  });
});
