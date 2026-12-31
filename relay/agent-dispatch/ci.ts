/**
 * The CI event's wake decision: merge request and pipeline reads, the
 * consecutive-failure cap and its single cap-wake record, the wake message,
 * and the missing token, runtime and merge request returns.
 */
import type { CiEvent } from "../../src/forge/events.ts";
import {
  judgeFailedRun,
  type CiFailureJudgement,
} from "../../src/forge/ci-failure.ts";
import {
  ciWakeMessage,
  decidePipelineWake,
  leadingFailures,
} from "../../src/relay/pipeline-wake.ts";
import type { DispatchDeps } from "../dispatch.ts";
import {
  ciCapKey,
  defaultReadMr,
  defaultReadMrPipelines,
  defaultReadRunJobs,
} from "../env-deps.ts";
import type { AgentHandleResult } from "../webhook.ts";
import { missingRuntime, type RunWork } from "./shared.ts";
import type {
  ReadMrFn,
  ReadMrPipelinesFn,
  ReadRunJobsFn,
} from "../../src/relay/types.ts";

export type CiHandlerInput = {
  projectId: string;
  apiToken: string;
  dispatchDeps: DispatchDeps | null;
  readMr?: ReadMrFn;
  readMrPipelines?: ReadMrPipelinesFn;
  readRunJobs?: ReadRunJobsFn;
  ciCapNotified: Set<string>;
  run: RunWork;
};

export async function handleCiEvent(
  event: CiEvent,
  ctx: CiHandlerInput,
): Promise<AgentHandleResult> {
  const mrIid = event.changeNumber;
  const status = event.status;
  if (!mrIid || !status) return null;
  if (!ctx.apiToken) return null;
  if (!ctx.dispatchDeps) return missingRuntime();
  // GitLab sends one event per status step and only the end wakes anyone, so
  // the other steps read nothing.
  if (status !== "success" && status !== "failed") {
    console.log(
      `relay: pipeline project=${ctx.projectId} mr=!${mrIid} status=${status} ` +
        `wake=false reason=pipeline_${status}`,
    );
    return { dispatched: 0 };
  }
  const readMr = ctx.readMr ?? defaultReadMr;
  const readPipelines = ctx.readMrPipelines ?? defaultReadMrPipelines;
  const readRunJobs = ctx.readRunJobs ?? defaultReadRunJobs;
  const mr = await readMr({
    projectId: ctx.projectId,
    mrIid,
    token: ctx.apiToken,
  });
  if (!mr) return null;
  // Only a failed pipeline reads earlier pipelines and its own run's jobs.
  const pipelines = status === "failed"
    ? await readPipelines({
      projectId: ctx.projectId,
      mrIid,
      token: ctx.apiToken,
    }).catch(() => [])
    : [];
  const judgements = new Map<number, Promise<CiFailureJudgement>>();
  const judgeRun = (runId: number): Promise<CiFailureJudgement> => {
    let pending = judgements.get(runId);
    if (!pending) {
      pending = runId > 0
        ? readRunJobs({
          projectId: ctx.projectId,
          runId,
          token: ctx.apiToken,
        }).then(
          (jobs) => judgeFailedRun(jobs),
          () => "unknown" as const,
        )
        : Promise.resolve<CiFailureJudgement>("unknown");
      judgements.set(runId, pending);
    }
    return pending;
  };
  const runJudgement = status === "failed"
    ? await judgeRun(event.runId)
    : "unknown";
  const consecutiveFailures = status === "failed"
    ? await leadingFailures(pipelines, judgeRun)
    : 0;
  const decision = decidePipelineWake({
    pipelineStatus: status,
    labels: mr.labels,
    mrState: mr.state,
    runJudgement: status === "failed" ? runJudgement : undefined,
    consecutiveFailures,
    capAlreadyNotified: ctx.ciCapNotified.has(
      ciCapKey(ctx.projectId, mrIid),
    ),
  });
  console.log(
    `relay: pipeline project=${ctx.projectId} mr=!${mrIid} status=${status} ` +
      `wake=${decision.wake} reason=${decision.reason}`,
  );
  if (!decision.wake) return { dispatched: 0 };
  if (decision.reason === "ci_failed_cap") {
    ctx.ciCapNotified.add(ciCapKey(ctx.projectId, mrIid));
  }
  await ctx.run({
    projectId: ctx.projectId,
    mrIid,
    mrId: mr.id,
    role: decision.role,
    mode: "agent",
    message: ciWakeMessage(decision, mrIid),
    reason: decision.reason,
    // A pipeline result is a new fact even when the role posted since the
    // last label change; the preflight latch would drop exactly the wake the
    // role promised to act on.
    pipelineResult: true,
  });
  return { dispatched: 1 };
}
