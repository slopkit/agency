#!/usr/bin/env node
import { RuntimeClient } from "@slopkit/runtime-client";
import { guardianConversationId } from "../agent-ci/conversation-id.ts";
import {
  agencyGuardianSessionName,
  agencyGuardianSessionPrefix,
} from "../runtime/session.ts";
import { guardianCreateEnv } from "../runtime/guardian-env.ts";
import {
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
    context: {
      conversationId: guardianConversationId(opts.projectId, opts.date),
      projectId: opts.projectId,
      projectPath: opts.projectPath,
      role: "guardian",
      date: opts.date,
      mode: "daily",
    },
    repoUrl: opts.repoUrl,
    defaultBranch: opts.defaultBranch,
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.pipeline ? { pipeline: opts.pipeline } : {}),
    ...(opts.retrySleep ? { retrySleep: opts.retrySleep } : {}),
  });
}

async function main(): Promise<void> {
  const date = new Date().toISOString().slice(0, 10);
  const client = RuntimeClient.fromEnv(process.env);
  const projectUrl = process.env.CI_PROJECT_URL || "";
  const result = await dispatchGuardianDaily({
    client: client as unknown as GuardianRuntimeClient,
    date,
    repoUrl: process.env.KIT_GUARDIAN_REPO_URL ||
      (projectUrl ? `${projectUrl}.git` : ""),
    defaultBranch: process.env.CI_DEFAULT_BRANCH || "main",
    projectId: process.env.CI_PROJECT_ID || "",
    projectPath: process.env.CI_PROJECT_PATH || "",
    env: guardianCreateEnv(process.env),
    ...(process.env.CI_PIPELINE_ID
      ? { pipeline: process.env.CI_PIPELINE_ID }
      : {}),
  });
  console.log(dispatchLine(result));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    reportDispatchError(err);
    process.exit(dispatchExitCode(err));
  });
}
