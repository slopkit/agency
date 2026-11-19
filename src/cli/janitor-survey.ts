#!/usr/bin/env node
import { RuntimeClient } from "@slopkit/runtime-client";
import { janitorConversationId } from "../agent-ci/conversation-id.ts";
import {
  agencyJanitorSessionName,
  agencyJanitorSessionPrefix,
} from "../runtime/session.ts";
import { janitorCreateEnv } from "../runtime/janitor-env.ts";
import {
  dispatchDailySession,
  dispatchExitCode,
  dispatchLine,
  reportDispatchError,
  type DailySessionClient,
  type DailySessionResult,
} from "../runtime/daily-session.ts";
import { janitorSurveyBriefing } from "../runtime/daily-briefings.ts";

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
  /** Extra framing for this run, e.g. the merge that started it. */
  note?: string,
): string {
  const text = [
    `Code-quality survey for ${projectPath} on ${date}.`,
    janitorSurveyBriefing(focus),
  ].join(" ");
  const extra = (note ?? "").trim();
  return extra ? `${text} ${extra}` : text;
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
  if (!(env.KIT_TOKEN_JANITOR || "").trim()) {
    throw new Error(
      "KIT_TOKEN_JANITOR is not set; run kit:ensure-identities on the default branch first",
    );
  }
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
  /** Extra framing appended after the briefing (e.g. the merge that woke it). */
  promptNote?: string;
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
    prompt: buildSurveyPrompt(
      opts.projectPath,
      opts.date,
      focus,
      opts.promptNote,
    ),
    context: {
      conversationId: janitorConversationId(opts.projectId, opts.date),
      projectId: opts.projectId,
      projectPath: opts.projectPath,
      role: "janitor",
      date: opts.date,
      mode: "survey",
      ...(focus ? { focus } : {}),
    },
    repoUrl: opts.repoUrl,
    defaultBranch: opts.defaultBranch,
    // Full history, not a shallow snapshot: the survey reads blame, deleted
    // code, and how an abstraction evolved, and rig treats `depth: 0` as the
    // full clone. The relay sends the same depth for janitor MR sessions.
    workdirDepth: 0,
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.pipeline ? { pipeline: opts.pipeline } : {}),
    ...(opts.retrySleep ? { retrySleep: opts.retrySleep } : {}),
  });
}

async function main(): Promise<void> {
  assertJanitorConfigured();
  const date = new Date().toISOString().slice(0, 10);
  const client = RuntimeClient.fromEnv(process.env);
  const projectUrl = process.env.CI_PROJECT_URL || "";
  const result = await dispatchJanitorSurvey({
    client: client as unknown as JanitorRuntimeClient,
    date,
    repoUrl: process.env.KIT_JANITOR_REPO_URL ||
      (projectUrl ? `${projectUrl}.git` : ""),
    defaultBranch: process.env.CI_DEFAULT_BRANCH || "main",
    projectId: process.env.CI_PROJECT_ID || "",
    projectPath: process.env.CI_PROJECT_PATH || "",
    focus: process.env.KIT_JANITOR_FOCUS,
    env: janitorCreateEnv(process.env),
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
