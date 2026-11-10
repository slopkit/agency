#!/usr/bin/env node
import { RuntimeClient } from "@slopkit/runtime-client";
import { stewardConversationId } from "../agent-ci/conversation-id.ts";
import {
  agencyStewardSessionName,
  agencyStewardSessionPrefix,
} from "../runtime/session.ts";
import { stewardCreateEnv } from "../runtime/steward-env.ts";
import {
  dispatchDailySession,
  type DailySessionClient,
} from "../runtime/daily-session.ts";

const AGENT = "repo.slopkit.dev/agency-steward:latest";

export type StewardRuntimeClient = DailySessionClient;

/** The pipeline that dispatched this run, when the job that called knows it. */
export type DailyRun = {
  pipelineId?: string;
  scheduledAt?: string;
};

/**
 * The run's own name, as a sentence the session can act on.
 *
 * Two maintenance pipelines a day means "last night's pipeline" is ambiguous; a
 * review that names the run it is reviewing can be checked against that run's
 * logs. Omitted entirely when the caller has no id, rather than printed as
 * `pipeline=undefined`.
 */
function runSentence(run: DailyRun): string {
  const when = run.scheduledAt ? ` (scheduled ${run.scheduledAt})` : "";
  return `This review belongs to pipeline ${run.pipelineId}${when}: read that run's stalled-merges and cleanup jobs first.`;
}

export function buildDailyPrompt(date: string, run: DailyRun = {}): string {
  const parts = [`Daily steward review for ${date}.`];
  if (run.pipelineId) parts.push(runSentence(run));
  parts.push(
    "Read yesterday's wiki entry, gather evidence for the last 7 days plus open kit::* MRs, research best practices, and open at most one draft kit::spec MR if there is an evidence-backed improvement. Finish with a daily wiki entry.",
  );
  return parts.join(" ");
}

export async function dispatchStewardDaily(opts: {
  client: StewardRuntimeClient;
  date: string;
  agencyRepoUrl: string;
  defaultBranch: string;
  projectId: string;
  projectPath: string;
  /** Extra create-time env (see `stewardCreateEnv`). */
  env?: Record<string, string>;
  /** CI pipeline id and creation time, named in the prompt when present. */
  pipelineId?: string;
  scheduledAt?: string;
  /** The wait between retries; a test injects a no-op (production: 10 s, 30 s). */
  retrySleep?: (ms: number) => Promise<void>;
}): Promise<{ action: "create" | "prompt"; id: string; pruned: number }> {
  return dispatchDailySession({
    client: opts.client,
    label: "steward-daily",
    name: agencyStewardSessionName(opts.date),
    prefix: agencyStewardSessionPrefix(),
    date: opts.date,
    agent: AGENT,
    prompt: buildDailyPrompt(opts.date, {
      pipelineId: opts.pipelineId,
      scheduledAt: opts.scheduledAt,
    }),
    context: {
      conversationId: stewardConversationId(opts.date),
      projectId: opts.projectId,
      projectPath: opts.projectPath,
      role: "steward",
      date: opts.date,
      mode: "daily",
    },
    repoUrl: opts.agencyRepoUrl,
    defaultBranch: opts.defaultBranch,
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.retrySleep ? { retrySleep: opts.retrySleep } : {}),
  });
}

async function main(): Promise<void> {
  const date = new Date().toISOString().slice(0, 10);
  const client = RuntimeClient.fromEnv(process.env);
  const result = await dispatchStewardDaily({
    client: client as unknown as StewardRuntimeClient,
    date,
    agencyRepoUrl: process.env.KIT_AGENCY_REPO_URL ||
      "https://gitlab.techtailors.net/slopkit/agency.git",
    defaultBranch: process.env.CI_DEFAULT_BRANCH || "main",
    projectId: process.env.CI_PROJECT_ID || "",
    projectPath: process.env.CI_PROJECT_PATH || "slopkit/agency",
    env: stewardCreateEnv(process.env),
    ...(process.env.CI_PIPELINE_ID
      ? { pipelineId: process.env.CI_PIPELINE_ID }
      : {}),
    ...(process.env.CI_PIPELINE_CREATED_AT
      ? { scheduledAt: process.env.CI_PIPELINE_CREATED_AT }
      : {}),
  });
  console.log(
    `steward-daily ${result.action} id=${result.id} pruned=${result.pruned}`,
  );
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
