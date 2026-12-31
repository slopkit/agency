/**
 * One shared judgement of a `failed` CI run from its jobs.
 *
 * GitLab appends a commit status posted for a commit to that commit's
 * pipeline, so the agency's own reviewer and tester verdict checks
 * (`agency/review`, `agency/test`) turn a green merge request pipeline red when
 * a verdict is `failed`. A run is CI-failed only when one of its jobs failed;
 * a job list that was read with every job `success` or `skipped`, or a run
 * with no jobs at all, is not CI-failed.
 *
 * A job list that could not be read, a forge that cannot list a run's jobs,
 * or a run with a job in another state answers `unknown`. Every reader keeps
 * the run's failed reading then: a failed read must not hide a real red.
 */
import type { Forge } from "./types.ts";

export type CiFailureJudgement = "ci_failed" | "not_ci_failed" | "unknown";

/**
 * Judge one `failed` run from its jobs. `null` is a job list that could not
 * be read or a forge with no listing; `[]` is a run that genuinely has no
 * jobs.
 */
export function judgeFailedRun(
  jobs: readonly { status: string }[] | null,
): CiFailureJudgement {
  if (jobs === null) return "unknown";
  if (jobs.some((job) => job.status === "failed")) return "ci_failed";
  if (jobs.every((job) => job.status === "success" || job.status === "skipped")) {
    return "not_ci_failed";
  }
  return "unknown";
}

/**
 * Judge a failed run through the forge port. A forge without a job listing or
 * a listing that throws answers `unknown`.
 */
export async function judgeRunFromForge(
  forge: Pick<Forge, "listCiRunJobs">,
  runId: number,
): Promise<CiFailureJudgement> {
  if (!forge.listCiRunJobs) return "unknown";
  try {
    return judgeFailedRun(await forge.listCiRunJobs(runId));
  } catch {
    return "unknown";
  }
}
