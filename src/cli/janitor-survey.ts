#!/usr/bin/env node
import { roleRuntimeClient } from "../runtime/role-runtime.ts";
import { janitorConversationId } from "../agent-ci/conversation-id.ts";
import {
  agencyJanitorSessionName,
  agencyJanitorSessionPrefix,
} from "../runtime/session.ts";
import { janitorCreateEnv } from "../runtime/janitor-env.ts";
import { assertRoleToken } from "../runtime/role-env.ts";
import {
  ciRunFromEnv,
  dispatchDailySession,
  dispatchLine,
  runDailyEntrypoint,
  type DailySessionClient,
  type DailySessionResult,
} from "../runtime/daily-session.ts";
import { janitorSurveyBriefing } from "../runtime/daily-briefings.ts";
import { errorMessage } from "../errors.ts";
import { forgeFromEnv } from "../forge/from-env.ts";
import type { Forge } from "../forge/types.ts";
import { janitorMrSince } from "../gitlab/janitor-lane.ts";

const AGENT = "repo.slopkit.dev/agency-janitor:latest";

export type JanitorRuntimeClient = DailySessionClient;

/**
 * The run's framing, then the same briefing the session's system brief carries
 * — including the focus of a manual run, which is part of the job rather than
 * of the framing.
 */
export function buildSurveyPrompt(
  projectPath: string,
  date: string,
  focus?: string,
): string {
  return [
    `Code-quality survey for ${projectPath} on ${date}.`,
    janitorSurveyBriefing(focus),
  ].join(" ");
}

/**
 * The survey job needs the janitor's own PAT to open MRs. A missing one is a
 * configuration error, not a quiet no-op: fail the manual/scheduled job with a
 * name the operator can act on instead of dispatching a session that cannot
 * comment or push.
 */
export function assertJanitorConfigured(
  env: NodeJS.ProcessEnv = process.env,
): void {
  assertRoleToken("janitor", env);
}

export async function dispatchJanitorSurvey(opts: {
  client: JanitorRuntimeClient;
  date: string;
  repoUrl: string;
  defaultBranch: string;
  projectId: string;
  projectPath: string;
  /** Optional path or area a manual run was pointed at. */
  focus?: string;
  /** Survey again on a day whose survey has ended: a person asked for it. */
  again?: boolean;
  /** Extra create-time env (see `janitorCreateEnv`). */
  env?: Record<string, string>;
  /** The CI pipeline that dispatched this run, named in a failure line. */
  pipeline?: string;
  /** The waits between retries; a test injects a no-op (see dispatch-retry.ts). */
  retrySleep?: (ms: number) => Promise<void>;
}): Promise<DailySessionResult> {
  const focus = opts.focus?.trim();
  return dispatchDailySession({
    client: opts.client,
    label: "janitor-survey",
    name: agencyJanitorSessionName(opts.projectId, opts.date),
    prefix: agencyJanitorSessionPrefix(opts.projectId),
    date: opts.date,
    agent: AGENT,
    prompt: buildSurveyPrompt(opts.projectPath, opts.date, focus),
    role: "janitor",
    mode: "survey",
    conversationId: janitorConversationId(opts.projectId, opts.date),
    projectId: opts.projectId,
    projectPath: opts.projectPath,
    ...(focus ? { context: { focus } } : {}),
    repoUrl: opts.repoUrl,
    defaultBranch: opts.defaultBranch,
    // Full history, not a shallow snapshot: the survey reads blame, deleted
    // code, and how an abstraction evolved, and rig treats `depth: 0` as the
    // full clone. The relay sends the same depth for janitor MR sessions.
    workdirDepth: 0,
    join: opts.again ? "working" : "ran",
    env: opts.env,
    pipeline: opts.pipeline,
    retrySleep: opts.retrySleep,
  });
}

/**
 * One project's janitor survey; see `runGuardianDaily` for the env.
 *
 * A project gets one clean-up a day. A second start of the daily job (its retry,
 * a replay by hand, the relay after a manual survey) leaves the day's session
 * alone; only `again`, the manual survey job's `--again`, prompts it once more.
 * Neither starts anything when the janitor has already opened that day's MR,
 * since it could only survey for an MR `mr_open_draft` refuses. A check that
 * fails dispatches anyway, because the tool refuses on the same rule.
 */
export async function runJanitorSurvey(
  env: NodeJS.ProcessEnv,
  deps: {
    forge?: Pick<Forge, "listChangesCreatedSince">;
    client?: JanitorRuntimeClient;
    again?: boolean;
    log?: (line: string) => void;
  } = {},
): Promise<string> {
  assertJanitorConfigured(env);
  const run = ciRunFromEnv(env, { repoUrl: env.KIT_JANITOR_REPO_URL });
  const log = deps.log ?? ((line: string) => console.error(line));
  try {
    const forge = deps.forge ?? forgeFromEnv(run.projectId, env);
    const opened = await janitorMrSince(forge, run.date);
    if (opened) {
      return `janitor-survey skipped mr=!${opened.iid} reason=already opened on ${run.date}`;
    }
  } catch (error) {
    log(`janitor-survey day check failed, dispatching: ${errorMessage(error)}`);
  }
  const result = await dispatchJanitorSurvey({
    client: deps.client ??
      roleRuntimeClient("janitor", env) as unknown as JanitorRuntimeClient,
    ...run,
    focus: env.KIT_JANITOR_FOCUS,
    again: deps.again,
    env: janitorCreateEnv(env),
  });
  return dispatchLine(result);
}

if (import.meta.main) {
  void runDailyEntrypoint(() =>
    runJanitorSurvey(process.env, { again: process.argv.includes("--again") })
  );
}
