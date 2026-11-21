import { describe, expect, it } from "vitest";
import { KIT, STATUS } from "../gitlab/labels.ts";
import { MAX_CONSECUTIVE_CI_FAILURES } from "../gitlab/mr-history.ts";
import {
  ciWakeMessage,
  decidePipelineWake,
  leadingFailures,
  pipelineMrIid,
  pipelineStatus,
} from "./pipeline-wake.ts";

function event(ref: string, status = "success") {
  return {
    object_kind: "pipeline",
    ref,
    object_attributes: { id: 900, status },
  };
}

describe("pipelineMrIid", () => {
  it("reads the MR from a merge-request ref", () => {
    expect(pipelineMrIid(event("refs/merge-requests/12/head"))).toBe(12);
  });

  it("falls back to merge_request.iid on the payload", () => {
    expect(pipelineMrIid({
      object_kind: "pipeline",
      ref: "refs/heads/main",
      object_attributes: { merge_request: { iid: 7 } },
    })).toBe(7);
  });

  it("ignores branch pipelines with no MR", () => {
    expect(pipelineMrIid(event("refs/heads/main"))).toBeNull();
    expect(pipelineMrIid({ object_kind: "push" })).toBeNull();
  });

  it("reads the pipeline status", () => {
    expect(pipelineStatus(event("refs/merge-requests/1/head", "failed")))
      .toBe("failed");
  });
});

describe("leadingFailures", () => {
  it("counts only the newest run of failures", () => {
    expect(leadingFailures([
      { status: "failed" },
      { status: "failed" },
      { status: "success" },
      { status: "failed" },
    ])).toBe(2);
  });
});

describe("decidePipelineWake", () => {
  const base = {
    labels: [KIT.task, STATUS.deployApproved],
    mrState: "opened",
    consecutiveFailures: 0,
    capAlreadyNotified: false,
  };

  it("wakes the developer to merge on green when deploy-approved", () => {
    expect(decidePipelineWake({ ...base, pipelineStatus: "success" }))
      .toEqual({ wake: true, role: "developer", reason: "ci_green" });
  });

  it("stays quiet on green before deploy-approval", () => {
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "success",
      labels: [KIT.task, STATUS.readyForReview],
    }).wake).toBe(false);
  });

  it("wakes the documenter for a green approved docs MR", () => {
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "success",
      labels: [KIT.docs, STATUS.approved],
    })).toEqual({ wake: true, role: "documenter", reason: "ci_green" });
  });

  it("leaves a preview docs MR to deploy-approval", () => {
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "success",
      labels: [KIT.docs, KIT.preview, STATUS.approved],
    }).wake).toBe(false);
  });

  it("wakes the developer on any failure of a live code MR", () => {
    for (const status of [
      STATUS.inProgress,
      STATUS.readyForReview,
      STATUS.changesRequested,
      STATUS.approved,
      STATUS.testing,
      STATUS.deployApproved,
    ]) {
      expect(decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels: [KIT.task, status],
      })).toEqual({ wake: true, role: "developer", reason: "ci_failed" });
    }
  });

  it("does not wake for a merged or closed MR", () => {
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "failed",
      mrState: "merged",
    }).wake).toBe(false);
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "success",
      mrState: "closed",
    }).wake).toBe(false);
  });

  it("wakes the documenter on a failed docs MR the merge gate accepts", () => {
    for (const status of [STATUS.approved, STATUS.deployApproved]) {
      expect(decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels: [KIT.docs, status],
      })).toEqual({ wake: true, role: "documenter", reason: "ci_failed" });
    }
  });

  it("leaves a docs MR nobody may merge yet alone", () => {
    for (const labels of [
      [KIT.docs, STATUS.readyForReview],
      [KIT.docs, STATUS.changesRequested],
      [KIT.docs, STATUS.testing],
      [KIT.docs, STATUS.inProgress],
      [KIT.docs],
      // A preview docs MR waits for deploy approval, exactly as on green.
      [KIT.docs, KIT.preview, STATUS.approved],
    ]) {
      const decision = decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels,
      });
      expect(decision.wake).toBe(false);
    }
  });

  it("gives a docs MR the same failure cap as a code MR", () => {
    const atCap = {
      ...base,
      pipelineStatus: "failed",
      labels: [KIT.docs, STATUS.approved],
      consecutiveFailures: MAX_CONSECUTIVE_CI_FAILURES,
    };
    expect(decidePipelineWake(atCap)).toEqual({
      wake: true,
      role: "documenter",
      reason: "ci_failed_cap",
    });
    expect(decidePipelineWake({ ...atCap, capAlreadyNotified: true }).wake)
      .toBe(false);
  });

  it("delivers the cap wake once, then stops", () => {
    const atCap = {
      ...base,
      pipelineStatus: "failed",
      labels: [KIT.task, STATUS.inProgress],
      consecutiveFailures: MAX_CONSECUTIVE_CI_FAILURES,
    };
    expect(decidePipelineWake(atCap)).toEqual({
      wake: true,
      role: "developer",
      reason: "ci_failed_cap",
    });
    expect(decidePipelineWake({ ...atCap, capAlreadyNotified: true }).wake)
      .toBe(false);
  });

  it("ignores running and canceled pipelines", () => {
    expect(decidePipelineWake({ ...base, pipelineStatus: "running" }).wake)
      .toBe(false);
    expect(decidePipelineWake({ ...base, pipelineStatus: "canceled" }).wake)
      .toBe(false);
  });
});

describe("ciWakeMessage", () => {
  it("tells the developer to stop at the cap", () => {
    const message = ciWakeMessage(
      { wake: true, role: "developer", reason: "ci_failed_cap" },
      4,
    );
    expect(message).toContain("mr_ask_human");
    expect(message).not.toContain("Fix it");
  });

  it("says the same words for a docs failure and a code failure", () => {
    const code = ciWakeMessage(
      { wake: true, role: "developer", reason: "ci_failed" },
      4,
    );
    const docs = ciWakeMessage(
      { wake: true, role: "documenter", reason: "ci_failed" },
      4,
    );
    expect(docs).toBe(code);
    expect(docs).toContain("!4");
    expect(docs).toContain("Fix it, push, and wait");
    expect(docs).toContain("mr_ask_human");
  });

  it("asks for a merge only on green", () => {
    expect(ciWakeMessage(
      { wake: true, role: "developer", reason: "ci_green" },
      4,
    )).toContain("mr_merge");
  });
});
