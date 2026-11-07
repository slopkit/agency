import { describe, expect, it } from "vitest";
import { HUMAN, KIT, STATUS } from "../gitlab/labels.ts";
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
    labels: [KIT.task, STATUS.deployApproved, HUMAN.approved],
    mrState: "opened",
    consecutiveFailures: 0,
    capAlreadyNotified: false,
  };

  it("wakes the developer to merge on green when approval is complete", () => {
    expect(decidePipelineWake({ ...base, pipelineStatus: "success" }))
      .toEqual({ wake: true, role: "developer", reason: "ci_green" });
  });

  it("stays quiet on green without a human approval", () => {
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "success",
      labels: [KIT.task, STATUS.deployApproved],
    }).wake).toBe(false);
  });

  it("stays quiet on green before deploy-approval", () => {
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "success",
      labels: [KIT.task, STATUS.readyForReview, HUMAN.approved],
    }).wake).toBe(false);
  });

  it("wakes the documenter for a green approved docs MR", () => {
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "success",
      labels: [KIT.docs, STATUS.approved, HUMAN.approved],
    })).toEqual({ wake: true, role: "documenter", reason: "ci_green" });
  });

  it("leaves a preview docs MR to deploy-approval", () => {
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "success",
      labels: [KIT.docs, KIT.preview, STATUS.approved, HUMAN.approved],
    }).wake).toBe(false);
  });

  it("wakes the developer on any failure of a live code MR", () => {
    for (const status of [STATUS.inProgress, STATUS.readyForReview, STATUS.testing]) {
      expect(decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels: [KIT.task, status],
      })).toEqual({ wake: true, role: "developer", reason: "ci_failed" });
    }
  });

  it("does not wake for a merged, closed or docs MR", () => {
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "failed",
      mrState: "merged",
    }).wake).toBe(false);
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "failed",
      labels: [KIT.docs, STATUS.readyForReview],
    }).wake).toBe(false);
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
    expect(message).toContain("status::blocked");
    expect(message).not.toContain("Fix it");
  });

  it("asks for a merge only on green", () => {
    expect(ciWakeMessage(
      { wake: true, role: "developer", reason: "ci_green" },
      4,
    )).toContain("mr_merge");
  });
});
