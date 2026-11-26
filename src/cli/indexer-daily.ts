#!/usr/bin/env node
/**
 * `kit:indexer-review` — start (or prompt) the indexer session for one project.
 *
 * The map job runs first in the same pipeline and writes the code map; this job
 * hands the session its daily brief. They are separate jobs on purpose: the map
 * is deterministic and cheap, the session is neither, and a failure in one must
 * not silently take the other's place.
 */
import { RuntimeClient } from "@slopkit/runtime-client";
import { indexerConversationId } from "../agent-ci/conversation-id.ts";
import {
  agencyIndexerSessionName,
  agencyIndexerSessionPrefix,
} from "../runtime/session.ts";
import { indexerCreateEnv } from "../runtime/indexer-env.ts";
import {
  dispatchDailySession,
  dispatchExitCode,
  dispatchLine,
  reportDispatchError,
  type DailySessionClient,
  type DailySessionResult,
} from "../runtime/daily-session.ts";
import { indexerDailyBriefing } from "../runtime/daily-briefings.ts";

const AGENT = "repo.slopkit.dev/agency-indexer:latest";

export type IndexerRuntimeClient = DailySessionClient;

/** The run's framing, then the same job text the session's brief carries. */
export function buildIndexerPrompt(
  projectPath: string,
  date: string,
  mapLine?: string,
): string {
  const parts = [`Knowledge-base run for ${projectPath} on ${date}.`];
  const map = (mapLine ?? "").trim();
  if (map) parts.push(map);
  parts.push(indexerDailyBriefing());
  return parts.join(" ");
}

/**
 * The indexer needs its own PAT to write the memory wiki as itself. A missing
 * one is a configuration error with a name, not a session that silently writes
 * as the bot: `kit:ensure-identities` mints it on the default branch.
 */
export function assertIndexerConfigured(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!(env.KIT_TOKEN_INDEXER || "").trim()) {
    throw new Error(
      "KIT_TOKEN_INDEXER is not set; run kit:ensure-identities on the default branch first",
    );
  }
}

export async function dispatchIndexerDaily(opts: {
  client: IndexerRuntimeClient;
  date: string;
  repoUrl: string;
  defaultBranch: string;
  projectId: string;
  projectPath: string;
  /** The map job's summary line for this run, when it produced one. */
  mapLine?: string;
  env?: Record<string, string>;
  pipeline?: string;
  retrySleep?: (ms: number) => Promise<void>;
}): Promise<DailySessionResult> {
  return dispatchDailySession({
    client: opts.client,
    label: "indexer-review",
    name: agencyIndexerSessionName(opts.projectId, opts.date),
    prefix: agencyIndexerSessionPrefix(opts.projectId),
    date: opts.date,
    agent: AGENT,
    prompt: buildIndexerPrompt(opts.projectPath, opts.date, opts.mapLine),
    context: {
      conversationId: indexerConversationId(opts.projectId, opts.date),
      projectId: opts.projectId,
      projectPath: opts.projectPath,
      role: "indexer",
      date: opts.date,
      mode: "daily",
    },
    repoUrl: opts.repoUrl,
    defaultBranch: opts.defaultBranch,
    // A shallow clone is enough: the page is about the current tree, and the map
    // job already walked the history it needed.
    workdirDepth: 1,
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.pipeline ? { pipeline: opts.pipeline } : {}),
    ...(opts.retrySleep ? { retrySleep: opts.retrySleep } : {}),
  });
}

async function main(): Promise<void> {
  assertIndexerConfigured();
  const date = new Date().toISOString().slice(0, 10);
  const client = RuntimeClient.fromEnv(process.env);
  const projectUrl = process.env.CI_PROJECT_URL || "";
  const result = await dispatchIndexerDaily({
    client: client as unknown as IndexerRuntimeClient,
    date,
    repoUrl: process.env.KIT_INDEXER_REPO_URL ||
      (projectUrl ? `${projectUrl}.git` : ""),
    defaultBranch: process.env.CI_DEFAULT_BRANCH || "main",
    projectId: process.env.CI_PROJECT_ID || "",
    projectPath: process.env.CI_PROJECT_PATH || "",
    ...(process.env.KIT_INDEXER_MAP_LINE
      ? { mapLine: process.env.KIT_INDEXER_MAP_LINE }
      : {}),
    env: indexerCreateEnv(process.env),
    ...(process.env.CI_PIPELINE_ID ? { pipeline: process.env.CI_PIPELINE_ID } : {}),
  });
  console.log(dispatchLine(result));
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    reportDispatchError(err);
    process.exit(dispatchExitCode(err));
  });
}
