import { describe, expect, it } from "vitest";
import {
  type ApprovedMr,
  mergeRefusal,
  newestPipelineStatus,
  reportStalledMerges,
  stalledApprovedMerges,
  stalledDrives,
} from "./approved-merge-latency.ts";

const NOW = new Date("2026-10-23T12:00:00.000Z");

function mr(overrides: Partial<ApprovedMr> = {}): ApprovedMr {
  return {
    iid: 53,
    labels: ["kit::docs", "status::approved"],
    detailedMergeStatus: "conflict",
    hasConflicts: false,
    approvedAt: "2026-10-22T12:00:00.000Z",
    ...overrides,
  };
}

describe("stalledApprovedMerges", () => {
  it("counts an approved MR that reports a conflict", () => {
    expect(stalledApprovedMerges([mr()], NOW, 24)).toEqual([
      { iid: 53, statusLabel: "status::approved", reason: "conflict", ageHours: 24 },
    ]);
  });

  it("skips an MR with no work label", () => {
    expect(
      stalledApprovedMerges([mr({ labels: ["status::approved"] })], NOW, 24),
    ).toEqual([]);
  });

  it("skips an MR with a work label and no approval status", () => {
    expect(
      stalledApprovedMerges([mr({ labels: ["kit::task", "status::testing"] })], NOW, 24),
    ).toEqual([]);
  });

  it("accepts deploy-approved as well as approved", () => {
    const out = stalledApprovedMerges(
      [mr({ labels: ["kit::task", "status::deploy-approved"] })],
      NOW,
      24,
    );
    expect(out[0]?.statusLabel).toBe("status::deploy-approved");
  });

  it.each([
    "conflict",
    "checking",
    "blocked",
    "pipeline",
  ] as const)("counts %s", (status) => {
    const out = stalledApprovedMerges(
      [mr({ detailedMergeStatus: status })],
      NOW,
      24,
    );
    expect(out).toHaveLength(1);
    expect(out[0]?.reason).toBe(status);
  });

  it.each(["mergeable", "not_approved", "draft", "ci_must_pass", null])(
    "skips detailedMergeStatus %s",
    (status) => {
      expect(
        stalledApprovedMerges([mr({ detailedMergeStatus: status })], NOW, 24),
      ).toEqual([]);
    },
  );

  it("lets a conflict win over a status that would otherwise be skipped", () => {
    const out = stalledApprovedMerges(
      [mr({ detailedMergeStatus: "mergeable", hasConflicts: true })],
      NOW,
      24,
    );
    expect(out).toEqual([
      { iid: 53, statusLabel: "status::approved", reason: "conflict", ageHours: 24 },
    ]);
  });

  it("counts a frozen checking MR whose pipeline failed", () => {
    // Live case: !65 sits on `checking` because nothing recomputed it, and its
    // pipeline failed a week ago. Reporting "mergeable-ish" would hide it.
    const out = stalledApprovedMerges(
      [mr({ detailedMergeStatus: "checking", latestPipelineStatus: "failed" })],
      NOW,
      24,
    );
    expect(out).toEqual([
      { iid: 53, statusLabel: "status::approved", reason: "pipeline", ageHours: 24 },
    ]);
  });

  it("lets a conflict outrank a failed pipeline", () => {
    const out = stalledApprovedMerges(
      [mr({ hasConflicts: true, latestPipelineStatus: "failed" })],
      NOW,
      24,
    );
    expect(out[0]?.reason).toBe("conflict");
  });

  it.each(["success", "running", null])(
    "leaves a %s pipeline to detailedMergeStatus",
    (status) => {
      expect(
        stalledApprovedMerges(
          [mr({ detailedMergeStatus: "mergeable", latestPipelineStatus: status })],
          NOW,
          24,
        ),
      ).toEqual([]);
    },
  );

  it("keeps the status reason when the pipeline succeeded", () => {
    const out = stalledApprovedMerges(
      [mr({ detailedMergeStatus: "blocked", latestPipelineStatus: "success" })],
      NOW,
      24,
    );
    expect(out[0]?.reason).toBe("blocked");
  });

  it("counts an MR with no recorded approval at age 0", () => {
    expect(
      stalledApprovedMerges([mr({ approvedAt: null })], NOW, 0),
    ).toEqual([
      { iid: 53, statusLabel: "status::approved", reason: "conflict", ageHours: 0 },
    ]);
  });

  it("counts an MR with no recorded approval even under a minimum age", () => {
    // The bug this guards: `!59` was hand-labelled, so it has no `add` event,
    // reports age 0, and `--min-age-hours 24` dropped it — the nightly reported
    // nothing while a conflicted MR sat there. A missing age is missing
    // evidence, not a young MR.
    expect(
      stalledApprovedMerges([mr({ approvedAt: null })], NOW, 24),
    ).toEqual([
      { iid: 53, statusLabel: "status::approved", reason: "conflict", ageHours: 0 },
    ]);
  });

  it("drops an MR below the minimum age", () => {
    expect(
      stalledApprovedMerges(
        [mr({ approvedAt: "2026-10-23T11:30:00.000Z" })],
        NOW,
        24,
      ),
    ).toEqual([]);
  });

  it("rounds the age down and never reports negative hours", () => {
    const [young] = stalledApprovedMerges(
      [mr({ approvedAt: "2026-10-22T11:10:00.000Z" })],
      NOW,
      0,
    );
    expect(young?.ageHours).toBe(24);
    const [skewed] = stalledApprovedMerges(
      [mr({ approvedAt: "2026-10-24T12:00:00.000Z" })],
      NOW,
      0,
    );
    expect(skewed?.ageHours).toBe(0);
  });

  it("lists the oldest first, then by iid", () => {
    const out = stalledApprovedMerges(
      [
        mr({ iid: 65, approvedAt: "2026-10-21T12:00:00.000Z" }),
        mr({ iid: 59, approvedAt: "2026-09-23T12:00:00.000Z" }),
        mr({ iid: 60, approvedAt: "2026-09-23T12:00:00.000Z" }),
        mr({ iid: 53, approvedAt: null }),
      ],
      NOW,
      0,
    );
    expect(out.map((s) => s.iid)).toEqual([59, 60, 65, 53]);
  });
});

describe("mergeRefusal", () => {
  it("names a conflict the authoritative merge status reports, beside a failed pipeline", () => {
    // `!246`: `detailed_merge_status` said conflict and the head pipeline had
    // failed. The pipeline outranked it, so a reader repaired CI and still could
    // not merge.
    expect(
      mergeRefusal({
        hasConflicts: false,
        detailedMergeStatus: "conflict",
        latestPipelineStatus: "failed",
      }),
    ).toBe("conflict");
  });

  it("names a conflict the listing's flag reports, whatever else says", () => {
    expect(
      mergeRefusal({ hasConflicts: true, detailedMergeStatus: "mergeable" }),
    ).toBe("conflict");
    expect(
      mergeRefusal({ hasConflicts: true, latestPipelineStatus: "failed" }),
    ).toBe("conflict");
  });

  it("names a failed pipeline when no conflict signal is present", () => {
    expect(
      mergeRefusal({ detailedMergeStatus: "checking", latestPipelineStatus: "failed" }),
    ).toBe("pipeline");
    expect(
      mergeRefusal({ detailedMergeStatus: null, latestPipelineStatus: "canceled" }),
    ).toBe("pipeline");
  });

  it("keeps the merges where nothing is blocking silent", () => {
    expect(
      mergeRefusal({ detailedMergeStatus: "mergeable", latestPipelineStatus: "success" }),
    ).toBeNull();
    expect(
      mergeRefusal({ detailedMergeStatus: "ci_must_pass", latestPipelineStatus: "success" }),
    ).toBeNull();
  });

  it("never returns a string this module does not know", () => {
    // `detailed_merge_status` is host-supplied, and this word can reach a prompt.
    expect(
      mergeRefusal({ detailedMergeStatus: "some_future_status_xyz" }),
    ).toBeNull();
    expect(
      mergeRefusal({ detailedMergeStatus: "not_approved", latestPipelineStatus: "manual" }),
    ).toBe("pipeline");
  });
});

describe("newestPipelineStatus", () => {
  it("picks the newest by id, not by the order the host sent", () => {
    expect(
      newestPipelineStatus([
        { id: 12, status: "failed" },
        { id: 18, status: "success" },
        { id: 15, status: "canceled" },
      ]),
    ).toBe("success");
  });

  it("answers nothing when a list without ids cannot be placed", () => {
    expect(
      newestPipelineStatus([{ status: "failed" }, { status: "success" }]),
    ).toBeNull();
    expect(newestPipelineStatus([{ status: "failed" }])).toBe("failed");
    expect(newestPipelineStatus([])).toBeNull();
  });
});

describe("stalledDrives", () => {
  const stalled = [{
    iid: 53,
    statusLabel: "status::approved",
    reason: "conflict" as const,
    ageHours: 24,
  }];

  it("hands a stall the role its labels name and the approval clock", () => {
    expect(stalledDrives([mr()], stalled)).toEqual([
      {
        iid: 53,
        role: "documenter",
        statusLabel: "status::approved",
        clockAt: "2026-10-22T12:00:00.000Z",
        ageHours: 24,
      },
    ]);
  });

  it("names a person-held stall in the issue but offers it to no drive", () => {
    for (
      const labels of [
        ["kit::docs", "status::approved", "human::question"],
        ["kit::docs", "status::approved", "status::blocked"],
      ]
    ) {
      expect(stalledDrives([mr({ labels })], stalled)).toEqual([]);
    }
  });

  it("does not drive a draft", () => {
    expect(stalledDrives([mr({ draft: true })], stalled)).toEqual([]);
  });

  it("does not drive a stall whose approval clock cannot be read", () => {
    expect(stalledDrives([mr({ approvedAt: null })], stalled)).toEqual([]);
    expect(stalledDrives([mr({ approvedAt: "not a time" })], stalled)).toEqual([]);
  });

  it("drives the stalls it was handed and no others", () => {
    expect(stalledDrives([mr({ iid: 59 })], stalled)).toEqual([]);
  });
});

describe("reportStalledMerges", () => {
  it("writes one line per stall plus a total", () => {
    const lines: string[] = [];
    const written = reportStalledMerges(
      [
        { iid: 59, statusLabel: "status::approved", reason: "conflict", ageHours: 720 },
        { iid: 53, statusLabel: "status::deploy-approved", reason: "pipeline", ageHours: 0 },
      ],
      (line) => lines.push(line),
    );
    expect(lines).toEqual([
      "stalled !59 status::approved conflict 720h",
      "stalled !53 status::deploy-approved pipeline 0h",
      "2 approved merge request(s) with no merge step",
    ]);
    expect(written).toBe(3);
  });

  it("still writes the clean line when nothing is stalled", () => {
    const lines: string[] = [];
    const written = reportStalledMerges([], (line) => lines.push(line));
    expect(lines).toEqual(["0 approved merge request(s) with no merge step"]);
    expect(written).toBe(1);
  });
});
