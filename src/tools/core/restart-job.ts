/**
 * Restart a failed CI job on the session's own merge request, twice at most.
 *
 * The count lives in the merge request's notes: each restart posts one, with a
 * hidden mark naming the job it restarted. GitLab's list of retried jobs cannot
 * carry it, because GitLab's own `retry:` attempts appear there under the same
 * user, and an outage that used those up is when a role needs this tool. Notes
 * also outlive the wake and the session, and show a person what was restarted.
 *
 * A failure is one job name on one commit. A push starts a new count, and a
 * second pipeline on the same commit does not.
 */
import { forgeText } from "../../forge/vocabulary.ts";
import { errorMessage } from "../../errors.ts";
import { startNoteBody } from "../../gitlab/start-note.ts";
import type { CiJob } from "../../forge/types.ts";
import type { StepRunner } from "../step.ts";
import type { ToolContext } from "../types.ts";
import { assertAllowed } from "./acl.ts";
import { attachSessionFooter } from "./gitlab-actions.ts";

export const MAX_JOB_RESTARTS = 2;

export type RestartJobInput = {
  /** The job's name, or its id. */
  job: string;
  /** Why the failure is not this change's. */
  reason: string;
};

export type RestartJobOutput = Record<string, string | number | boolean>;

const MARK = /<!-- kit:job-restart sha=(\S+) job=(\d+) name=(\S+) -->/g;

function restartMark(sha: string, job: CiJob): string {
  return `<!-- kit:job-restart sha=${sha} job=${job.id} name=${encodeURIComponent(job.name)} -->`;
}

/** Ids of the attempts of `name` on `sha` that a note says a role restarted. */
function restartedAttempts(
  notes: ReadonlyArray<{ body: string }>,
  sha: string,
  name: string,
): Set<number> {
  const ids = new Set<number>();
  for (const note of notes) {
    for (const [, markSha, id, markName] of note.body.matchAll(MARK)) {
      if (markSha === sha && markName === encodeURIComponent(name)) ids.add(Number(id));
    }
  }
  return ids;
}

export async function restartJob(
  ctx: ToolContext,
  data: RestartJobInput,
  step: StepRunner,
): Promise<RestartJobOutput> {
  assertAllowed(ctx, "mr.restartJob");
  const refuse = (
    reason: string,
    detail: string,
    facts: RestartJobOutput = {},
  ): RestartJobOutput => ({
    restarted: false,
    reason,
    detail: forgeText(detail, ctx.forge.kind),
    ...facts,
  });

  const wanted = data.job.trim();
  const why = data.reason.trim();
  if (!wanted || !why) {
    throw new Error("a restart needs the failed job and the reason it is not this change's failure");
  }
  // A steward session is per day, not per merge request: an iid in its context
  // is the last mention's, which may belong to another project.
  const mrIid = ctx.role === "steward" ? 0 : ctx.mrIid;
  if (!(mrIid > 0)) {
    return refuse(
      "no_merge_request",
      "This session works on no merge request, and a restart is only for a session's own. If the restart matters, call `mr_ask_human` on that merge request.",
    );
  }
  const ci = ctx.forge.ciRestart;
  if (!ci) {
    return refuse(
      "not_supported",
      "Restarting a job is not supported on this host. Call `mr_ask_human` to have it restarted.",
    );
  }
  const change = await ctx.forge.getChange(mrIid);
  if (change.state !== "open") {
    return refuse("merge_request_not_open", `This merge request is ${change.state}.`);
  }
  const run = await ci.latestRun(mrIid);
  if (!run) {
    return refuse("no_pipeline", "This merge request has no pipeline yet.");
  }
  const job = run.jobs.find((j) => String(j.id) === wanted) ??
    run.jobs.find((j) => j.name === wanted);
  if (!job) {
    const failed = run.jobs.filter((j) => j.status === "failed").map((j) => j.name);
    return refuse(
      "job_not_found",
      `The latest pipeline of this merge request has no job ${JSON.stringify(wanted)}. ` +
        `Its failed jobs: ${failed.join(", ") || "none"}.`,
    );
  }
  if (job.status !== "failed") {
    return refuse(
      "job_not_failed",
      `${job.name} did not fail: its status is ${job.status}. Only a failed job can be restarted.`,
      { status: job.status },
    );
  }
  if (await ci.deploysToProduction(job.id)) {
    return refuse(
      "production_deploy",
      `${job.name} deploys to production, which a person restarts. Call \`mr_ask_human\`.`,
    );
  }
  const marked = restartedAttempts(
    await ctx.forge.listChangeNotes(mrIid),
    run.sha,
    job.name,
  );
  // The mark is written before the restart, so a crash between the two cannot
  // lose a count. A mark on the attempt that is still the newest one says its
  // restart never happened.
  const alreadyMarked = marked.delete(job.id);
  if (marked.size >= MAX_JOB_RESTARTS) {
    return refuse(
      "restart_limit",
      `${job.name} was already restarted ${MAX_JOB_RESTARTS} times on this commit and failed again. ` +
        "Do not restart it again: call `mr_ask_human` with what keeps failing.",
      { restarts: marked.size },
    );
  }

  const restart = marked.size + 1;
  const started = await step.do("restart-job", async () => {
    if (!alreadyMarked) {
      const name = job.url ? `[\`${job.name}\`](${job.url})` : `\`${job.name}\``;
      const text = `Restarting the failed job ${name}, restart ${restart} of ${MAX_JOB_RESTARTS} on this commit: ${why}`;
      await ctx.forge.addChangeNote(
        mrIid,
        // A start note, so preflight does not read it as the role's report.
        attachSessionFooter(startNoteBody(`${text}\n\n${restartMark(run.sha, job)}`), ctx),
      );
    }
    try {
      const next = await ci.restart(job.id);
      return { id: next.id, url: next.url ?? "", refusal: "" };
    } catch (error) {
      // 403: the token may not restart it, or another role just did.
      if ((error as { status?: unknown }).status !== 403) throw error;
      return { id: 0, url: "", refusal: errorMessage(error).slice(0, 200) };
    }
  });
  if (started.refusal) {
    return refuse(
      "restart_refused",
      `The host refused the restart (${started.refusal}). If the job is still failed, call \`mr_ask_human\`.`,
    );
  }
  return {
    restarted: true,
    mrIid,
    job: job.name,
    jobId: started.id,
    restart,
    restartsLeft: MAX_JOB_RESTARTS - restart,
    webUrl: started.url,
    // The relay sends a green pipeline only to the role that may merge.
    next: "A pass may wake nobody. If your next step needs the result, watch this job until it ends.",
  };
}
