/**
 * The janitor's post-merge sweep: when a `kit::refactor` MR merges, the direct
 * lane is empty, so the relay asks for the next refactor immediately instead of
 * waiting for the next daily cron. That way a fresh refactor is always waiting.
 *
 * Two rules keep it from turning into a second queue:
 *
 *   - the sweep never runs for another kind of merge, nor while the merged MR
 *     is still the one the event is about;
 *   - it never runs while a lane is already filled (`openRefactorMr` /
 *     `openJanitorPlanMr`). A refactor that is already open is exactly what the
 *     sweep exists to produce, and a janitor plan that is already open is work
 *     waiting for the same slot budget. When either exists the relay skips and
 *     leaves the daily schedule to run as usual.
 *
 * `mr_open_draft` refuses a second MR in a lane for the same reason
 * (`assertJanitorLaneFree`), so a scheduled survey that races a filled lane
 * cannot bypass this decision.
 */
import { dispatchJanitorSurvey } from "../cli/janitor-survey.ts";
import {
  openJanitorPlanMr,
  openRefactorMr,
  type JanitorLaneMr,
} from "../gitlab/janitor-lane.ts";
import { KIT } from "../gitlab/labels.ts";
import type { DailySessionClient } from "../runtime/daily-session.ts";
import { janitorCreateEnv } from "../runtime/janitor-env.ts";
import { utcDay } from "../util/day.ts";

/** What the pure decision needs: the merged MR's labels and the open list. */
export type JanitorSweepInput = {
  mergedLabels: readonly string[];
  openMrs: readonly JanitorLaneMr[];
};

export type JanitorSweepDecision =
  | { run: true; reason: "lane_free" }
  | { run: false; reason: string };

/**
 * Whether a merge should start the extra sweep.
 *
 * The reason is always set, so the relay's log says why it did or did not run:
 * `not_a_refactor_merge`, `open_refactor !12`, `open_plan !13`, or `lane_free`.
 */
export function decideJanitorSweep(
  input: JanitorSweepInput,
): JanitorSweepDecision {
  if (!input.mergedLabels.includes(KIT.refactor)) {
    return { run: false, reason: "not_a_refactor_merge" };
  }
  const refactor = openRefactorMr(input.openMrs);
  if (refactor) return { run: false, reason: `open_refactor !${refactor.iid}` };
  const plan = openJanitorPlanMr(input.openMrs);
  if (plan) return { run: false, reason: `open_plan !${plan.iid}` };
  return { run: true, reason: "lane_free" };
}

export type JanitorSweepOutcome =
  | {
    ran: true;
    action: "create" | "prompt";
    session: string;
    reason: "lane_free";
  }
  | { ran: false; reason: string };

/**
 * Start the survey session when the decision says so.
 *
 * The session is the janitor's day-scoped one, so a merge on a day that already
 * had a scheduled survey reuses that conversation instead of starting a second
 * one; `dispatchDailySession` prompts a live session and replaces a dead one.
 * Without the janitor's own PAT the session could not open an MR, so the sweep
 * skips rather than starting work that cannot finish.
 */
export async function dispatchJanitorSweep(opts: {
  projectId: string;
  projectPath: string;
  repoUrl: string;
  defaultBranch: string;
  /** The merged refactor, named in the prompt so the run fetches the merge. */
  mrIid: number;
  mergedLabels: readonly string[];
  openMrs: readonly JanitorLaneMr[];
  client: DailySessionClient;
  env?: NodeJS.ProcessEnv;
  /** `YYYY-MM-DD`; injectable so a test names the day it asserts. */
  date?: string;
}): Promise<JanitorSweepOutcome> {
  const decision = decideJanitorSweep({
    mergedLabels: opts.mergedLabels,
    openMrs: opts.openMrs,
  });
  if (!decision.run) return { ran: false, reason: decision.reason };

  const env = opts.env ?? process.env;
  if (!(env.KIT_TOKEN_JANITOR || "").trim()) {
    return { ran: false, reason: "no_janitor_token" };
  }
  const date = opts.date ?? utcDay();
  const result = await dispatchJanitorSurvey({
    client: opts.client,
    date,
    repoUrl: opts.repoUrl,
    defaultBranch: opts.defaultBranch,
    projectId: opts.projectId,
    projectPath: opts.projectPath,
    env: janitorCreateEnv(env, { projectPath: opts.projectPath }),
    // The day-scoped session may already hold this morning's clone. A sweep
    // runs after a merge, so it must see the merged tree rather than survey
    // the commit the session started on.
    promptNote:
      `A \`${KIT.refactor}\` MR (!${opts.mrIid}) just merged into ${opts.defaultBranch}. ` +
      `Run \`git fetch origin\` and check out ${opts.defaultBranch} before you survey, ` +
      "so this run sees the merged tree.",
  });
  return {
    ran: true,
    action: result.action,
    session: result.id,
    reason: "lane_free",
  };
}
