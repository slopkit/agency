import { describe, expect, it } from "vitest";
import { KIT, STATUS } from "../gitlab/labels.ts";
import { MAX_CONSECUTIVE_CI_FAILURES } from "../gitlab/mr-history.ts";
import {
  ciWakeMessage,
  decidePipelineWake,
  greenOwner,
  mergeOwner,
  leadingFailures,
  pipelineMrIid,
  pipelineStatus,
  WAITING_STATUSES,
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
  it("counts only the newest run of failures", async () => {
    expect(await leadingFailures([
      { status: "failed" },
      { status: "failed" },
      { status: "success" },
      { status: "failed" },
    ])).toBe(2);
  });

  it("counts a clean failed head only once a real failure follows it", async () => {
    const judgements: Record<number, "ci_failed" | "not_ci_failed" | "unknown"> = {
      1: "ci_failed",
      2: "not_ci_failed",
      3: "ci_failed",
    };
    expect(await leadingFailures(
      [
        { id: 1, status: "failed" },
        { id: 2, status: "failed" },
        { id: 3, status: "failed" },
      ],
      async (runId) => judgements[runId] ?? "unknown",
    )).toBe(1);
  });

  it("ends the leading run at a clean failed pipeline", async () => {
    expect(await leadingFailures(
      [
        { id: 4, status: "failed" },
        { id: 5, status: "failed" },
      ],
      async (runId) => runId === 4 ? "not_ci_failed" : "ci_failed",
    )).toBe(0);
  });

  it("counts an unknown judgement as failed", async () => {
    expect(await leadingFailures(
      [{ id: 1, status: "failed" }, { id: 2, status: "failed" }],
      async () => "unknown",
    )).toBe(2);
  });

  it("counts a failed pipeline with no id or no job read as failed", async () => {
    expect(await leadingFailures(
      [{ status: "failed" }, { id: 2, status: "failed" }],
      async () => "not_ci_failed",
    )).toBe(1);
    expect(await leadingFailures([{ id: 1, status: "failed" }])).toBe(1);
  });
});

describe("decidePipelineWake", () => {
  const base = {
    labels: [KIT.task, STATUS.deployApproved],
    mrState: "open",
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

  it("wakes the developer on a failure in every state work waits in", () => {
    for (const status of WAITING_STATUSES) {
      expect(decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels: [KIT.task, status],
      }), status).toEqual({ wake: true, role: "developer", reason: "ci_failed" });
    }
  });

  it("wakes the developer on !244: a failure while the MR still says ready", () => {
    // The reference case: the developer's whole implementation happens at
    // `status::ready`, so a red pipeline on that state must reach it.
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "failed",
      labels: [KIT.task, STATUS.ready],
    })).toEqual({ wake: true, role: "developer", reason: "ci_failed" });
  });

  it("wakes nobody on a failure at draft or blocked", () => {
    for (const status of [STATUS.draft, STATUS.blocked]) {
      expect(decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels: [KIT.task, status],
      }), status).toEqual({ wake: false, reason: "no_implementing_status" });
    }
  });

  it("wakes the kind's owner on a failure", () => {
    for (const status of WAITING_STATUSES) {
      expect(decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels: [KIT.refactor, status],
      }), status).toEqual({ wake: true, role: "janitor", reason: "ci_failed" });
      expect(decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels: [KIT.protector, KIT.spec, status],
      }), status).toEqual({ wake: true, role: "guardian", reason: "ci_failed" });
      for (const kind of [KIT.task, KIT.epic, KIT.spec]) {
        expect(decidePipelineWake({
          ...base,
          pipelineStatus: "failed",
          labels: [kind, status],
        }), `${kind} ${status}`).toEqual({
          wake: true,
          role: "developer",
          reason: "ci_failed",
        });
      }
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
      pipelineStatus: "failed",
      mrState: "closed",
    }).wake).toBe(false);
  });

  it("wakes the documenter on a failed docs MR the merge gate accepts", () => {
    for (const status of [STATUS.approved, STATUS.deployApproved]) {
      expect(decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels: [KIT.docs, status],
      }), status).toEqual({
        wake: true,
        role: "documenter",
        reason: "ci_failed",
      });
    }
  });

  it("leaves a docs MR nobody may merge yet alone on a failure", () => {
    for (const labels of [
      [KIT.docs, STATUS.readyForReview],
      [KIT.docs, STATUS.changesRequested],
      [KIT.docs, STATUS.testing],
      [KIT.docs, STATUS.inProgress],
      [KIT.docs],
      // A preview docs MR waits for deploy approval, exactly as on green.
      [KIT.docs, KIT.preview, STATUS.approved],
    ]) {
      expect(decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels,
      }), labels.join(",")).toEqual({
        wake: false,
        reason: "docs_not_merge_ready",
      });
    }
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

  it("gives a docs MR the same one-shot cap as a work MR", () => {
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

  it("caps to the same owner the ordinary failures woke", () => {
    for (const [kind, role] of [
      [KIT.task, "developer"],
      [KIT.refactor, "janitor"],
      [KIT.protector, "guardian"],
    ] as const) {
      expect(decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels: [kind, STATUS.ready],
        consecutiveFailures: MAX_CONSECUTIVE_CI_FAILURES,
      })).toEqual({ wake: true, role, reason: "ci_failed_cap" });
    }
  });

  it("ignores running and canceled pipelines", () => {
    expect(decidePipelineWake({ ...base, pipelineStatus: "running" }).wake)
      .toBe(false);
    expect(decidePipelineWake({ ...base, pipelineStatus: "canceled" }).wake)
      .toBe(false);
  });

  it("wakes nobody for a failed run with no failed job", () => {
    expect(decidePipelineWake({
      ...base,
      pipelineStatus: "failed",
      labels: [KIT.task, STATUS.inProgress],
      runJudgement: "not_ci_failed",
      consecutiveFailures: MAX_CONSECUTIVE_CI_FAILURES,
    })).toEqual({ wake: false, reason: "no_failed_job" });
  });

  it("still wakes on an unknown or a CI-failed judgement", () => {
    for (const runJudgement of ["ci_failed", "unknown"] as const) {
      expect(decidePipelineWake({
        ...base,
        pipelineStatus: "failed",
        labels: [KIT.task, STATUS.inProgress],
        runJudgement,
      }), runJudgement).toEqual({
        wake: true,
        role: "developer",
        reason: "ci_failed",
      });
    }
  });
});

describe("greenOwner", () => {
  it("answers the role that owns green per kind", () => {
    expect(greenOwner([KIT.task, STATUS.ready])).toBe("developer");
    expect(greenOwner([KIT.epic, STATUS.ready])).toBe("developer");
    expect(greenOwner([KIT.spec, STATUS.ready])).toBe("developer");
    expect(greenOwner([KIT.refactor, STATUS.ready])).toBe("janitor");
    expect(greenOwner([KIT.protector, KIT.spec, STATUS.ready])).toBe("guardian");
  });

  it("gives docs MRs no owner in this lane", () => {
    // The documenter's green wake is the deploy-approved branch, not this one.
    expect(greenOwner([KIT.docs, STATUS.approved])).toBeNull();
  });

  it("counts every waiting state and no other", () => {
    expect([...WAITING_STATUSES].sort()).toEqual(
      [
        STATUS.ready,
        STATUS.inProgress,
        STATUS.readyForReview,
        STATUS.changesRequested,
        STATUS.approved,
        STATUS.testing,
        // The documentation step: a red pipeline on the branch is still the
        // developer's to fix, and the branch is neither draft nor blocked.
        STATUS.testingDone,
        STATUS.documented,
        STATUS.deployApproved,
      ].sort(),
    );
  });
});

describe("mergeOwner", () => {
  it("answers the merge gate's docs lane", () => {
    expect(mergeOwner([KIT.docs, STATUS.approved])).toBe("documenter");
    expect(mergeOwner([KIT.docs, STATUS.deployApproved])).toBe("documenter");
  });

  it("leaves a preview docs MR to deploy approval", () => {
    expect(mergeOwner([KIT.docs, KIT.preview, STATUS.approved])).toBeNull();
    expect(mergeOwner([KIT.docs, STATUS.readyForReview])).toBeNull();
  });

  it("answers the developer at deploy approval, on any other kind", () => {
    expect(mergeOwner([KIT.task, STATUS.deployApproved])).toBe("developer");
    expect(mergeOwner([KIT.task, STATUS.ready])).toBeNull();
  });

  it("answers the janitor for a refactor at deploy approval", () => {
    expect(mergeOwner([KIT.refactor, STATUS.deployApproved])).toBe("janitor");
    expect(mergeOwner([KIT.refactor, STATUS.ready])).toBeNull();
  });

  it("answers the guardian for its protector spec only", () => {
    expect(mergeOwner([KIT.spec, KIT.protector, STATUS.deployApproved]))
      .toBe("guardian");
    // The merge gate refuses the guardian on a protector MR that is no spec.
    expect(mergeOwner([KIT.protector, STATUS.deployApproved])).toBe("developer");
    expect(mergeOwner([KIT.spec, STATUS.deployApproved])).toBe("developer");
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

  it("asks for a merge only on green", () => {
    expect(ciWakeMessage(
      { wake: true, role: "developer", reason: "ci_green" },
      4,
    )).toContain("mr_merge");
  });

  it("tells a push-capable owner to fix and push", () => {
    for (const role of ["developer", "janitor"] as const) {
      const message = ciWakeMessage({ wake: true, role, reason: "ci_failed" }, 4);
      expect(message).toContain("pipeline failed");
      expect(message).toContain("push");
    }
  });

  it("says the same words for a docs failure as for a code failure", () => {
    expect(ciWakeMessage(
      { wake: true, role: "documenter", reason: "ci_failed" },
      4,
    )).toBe(ciWakeMessage({ wake: true, role: "developer", reason: "ci_failed" }, 4));
  });

  it("gives the guardian only actions it has: no push, ask a human", () => {
    const message = ciWakeMessage(
      { wake: true, role: "guardian", reason: "ci_failed" },
      4,
    );
    expect(message).toContain("pipeline failed");
    expect(message).toContain("mr_ask_human");
    expect(message).not.toContain("push");
    expect(message).not.toContain("git_push_branch");
  });

  it("caps the guardian to a human too", () => {
    const message = ciWakeMessage(
      { wake: true, role: "guardian", reason: "ci_failed_cap" },
      4,
    );
    expect(message).toContain("mr_ask_human");
    expect(message).not.toContain("Fix it");
  });
});
