import { describe, expect, it, vi } from "vitest";
import {
  judgeFailedRun,
  judgeRunFromForge,
  type CiFailureJudgement,
} from "./ci-failure.ts";

describe("judgeFailedRun", () => {
  it("is CI-failed when any job failed", () => {
    expect(judgeFailedRun([
      { status: "success" },
      { status: "failed" },
      { status: "skipped" },
    ])).toBe("ci_failed");
  });

  it("is not CI-failed when every job succeeded", () => {
    expect(judgeFailedRun([{ status: "success" }, { status: "success" }]))
      .toBe("not_ci_failed");
  });

  it("is not CI-failed when every job was skipped", () => {
    expect(judgeFailedRun([{ status: "skipped" }])).toBe("not_ci_failed");
  });

  it("is not CI-failed when the run has no jobs", () => {
    expect(judgeFailedRun([])).toBe("not_ci_failed");
  });

  it("accepts success and skipped together", () => {
    expect(judgeFailedRun([
      { status: "success" },
      { status: "skipped" },
    ])).toBe("not_ci_failed");
  });

  it("answers unknown for a job list that could not be read", () => {
    expect(judgeFailedRun(null)).toBe("unknown");
  });

  it("answers unknown for a job in another state with no failed job", () => {
    for (const status of ["canceled", "manual", "running", "pending"]) {
      expect(judgeFailedRun([{ status }]), status).toBe("unknown");
    }
  });
});

describe("judgeRunFromForge", () => {
  it("judges the forge's job listing", async () => {
    const listCiRunJobs = vi.fn(async () => [
      { id: 1, name: "test-node", status: "success" },
    ]);
    expect(await judgeRunFromForge({ listCiRunJobs }, 9))
      .toBe("not_ci_failed");
    expect(listCiRunJobs).toHaveBeenCalledWith(9);
  });

  it("keeps the failed reading for a forge with no job listing", async () => {
    const verdict: CiFailureJudgement = await judgeRunFromForge({}, 9);
    expect(verdict).toBe("unknown");
  });

  it("keeps the failed reading when the listing answers null", async () => {
    expect(await judgeRunFromForge(
      { listCiRunJobs: async () => null },
      9,
    )).toBe("unknown");
  });

  it("keeps the failed reading when the listing throws", async () => {
    expect(await judgeRunFromForge({
      listCiRunJobs: async () => {
        throw new Error("403");
      },
    }, 9)).toBe("unknown");
  });
});
