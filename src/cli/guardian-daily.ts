#!/usr/bin/env node
import { roleRuntimeClient } from "../runtime/role-runtime.ts";
import { guardianConversationId } from "../agent-ci/conversation-id.ts";
import {
  agencyGuardianSessionName,
  agencyGuardianSessionPrefix,
} from "../runtime/session.ts";
import { guardianCreateEnv } from "../runtime/guardian-env.ts";
import {
  ciRunFromEnv,
  dispatchDailySession,
  dispatchExitCode,
  dispatchLine,
  reportDispatchError,
  type DailySessionClient,
  type DailySessionResult,
} from "../runtime/daily-session.ts";
import { guardianDailyBriefing } from "../runtime/daily-briefings.ts";

const AGENT = "repo.slopkit.dev/agency-guardian:latest";

export type GuardianRuntimeClient = DailySessionClient;

/**
 * The run's framing, then the same briefing the session's system brief carries.
 * The framing says which run this is; the job text is not restated here.
 */
export function buildDailyPrompt(projectPath: string, date: string): string {
  return [
    `Daily guardian review for ${projectPath} on ${date}.`,
    guardianDailyBriefing(),
  ].join(" ");
}

export async function dispatchGuardianDaily(opts: {
  client: GuardianRuntimeClient;
  date: string;
  repoUrl: string;
  defaultBranch: string;
  projectId: string;
  projectPath: string;
  /** Extra create-time env (see `guardianCreateEnv`). */
  env?: Record<string, string>;
  /** The CI pipeline that dispatched this run, named in a failure line. */
  pipeline?: string;
  /** The waits between retries; a test injects a no-op (see dispatch-retry.ts). */
  retrySleep?: (ms: number) => Promise<void>;
}): Promise<DailySessionResult> {
  return dispatchDailySession({
    client: opts.client,
    label: "guardian-daily",
    name: agencyGuardianSessionName(opts.projectId, opts.date),
    prefix: agencyGuardianSessionPrefix(opts.projectId),
    date: opts.date,
    agent: AGENT,
    prompt: buildDailyPrompt(opts.projectPath, opts.date),
    role: "guardian",
    mode: "daily",
    conversationId: guardianConversationId(opts.projectId, opts.date),
    projectId: opts.projectId,
    projectPath: opts.projectPath,
    repoUrl: opts.repoUrl,
    defaultBranch: opts.defaultBranch,
    env: opts.env,
    pipeline: opts.pipeline,
    retrySleep: opts.retrySleep,
  });
}

/**
 * One project's daily guardian run, from an env that names the project the
 * way a CI job does (`CI_PROJECT_*`). The pipeline passes its own env; the
 * relay scheduler passes a connection's env with the project filled in.
 */
export async function runGuardianDaily(env: NodeJS.ProcessEnv): Promise<string> {
  const client = roleRuntimeClient("guardian", env);
  const result = await dispatchGuardianDaily({
    client: client as unknown as GuardianRuntimeClient,
    ...ciRunFromEnv(env, { repoUrl: env.KIT_GUARDIAN_REPO_URL }),
    env: guardianCreateEnv(env),
  });
  return dispatchLine(result);
}

async function main(): Promise<void> {
  console.log(await runGuardianDaily(process.env));
}

if (import.meta.main) {
  main().catch((err) => {
    reportDispatchError(err);
    process.exit(dispatchExitCode(err));
  });
}
