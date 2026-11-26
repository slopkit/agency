#!/usr/bin/env node
/**
 * The daily documentation sweep: find the merges that never ran the
 * documentation step, then dispatch **one** documenter session for the whole
 * window.
 *
 * The point of the detection half is that a clean window costs nothing. The
 * documenter used to be woken after every merge; this job is what replaced
 * that, so it must be silent when the flow worked.
 *
 * A merge counts as documented when it carries `kit::documented`, the marker the
 * documenter applies before it is merged and the merge strip leaves alone. The
 * label-event history is the fallback: a merge whose marker was applied after
 * the strip still shows `status::documented` in its timeline.
 *
 * Env: GITLAB_TOKEN (or KIT_TOKEN_DOCUMENTER), CI_PROJECT_ID, CI_PROJECT_PATH,
 * CI_PROJECT_URL, CI_DEFAULT_BRANCH, GITLAB_HOST.
 */
import { RuntimeClient } from "@slopkit/runtime-client";
import { documenterSweepConversationId } from "../agent-ci/conversation-id.ts";
import { createGitLabClient } from "../gitlab/client.ts";
import { gitlabEnvConfig } from "../gitlab/env.ts";
import { KIT, STATUS } from "../gitlab/labels.ts";
import type { LabelEvent } from "../gitlab/mr-history.ts";
import { documenterCreateEnv } from "../runtime/documenter-env.ts";
import {
  agencyDocumenterSweepSessionName,
  agencyDocumenterSweepSessionPrefix,
} from "../runtime/session.ts";
import {
  dispatchDailySession,
  dispatchExitCode,
  dispatchLine,
  reportDispatchError,
  type DailySessionClient,
  type DailySessionResult,
} from "../runtime/daily-session.ts";

const AGENT = "repo.slopkit.dev/agency-documenter:latest";

/** The window the sweep reads, in hours. One day: nothing older is recoverable. */
export const SWEEP_WINDOW_HOURS = 24;

export type SweepRuntimeClient = DailySessionClient;

/**
 * One change that landed without the documentation step. Two shapes, because a
 * commit pushed straight to the default branch never had a merge request to
 * carry a marker.
 */
export type SweepGap =
  | { kind: "mr"; iid: number; title: string; mergedAt: string; webUrl: string }
  | { kind: "commit"; sha: string; title: string; committedAt: string };

export type SweepMr = {
  iid: number;
  title: string;
  merged_at?: string | null;
  labels: string[];
  web_url?: string;
};

/**
 * The gaps in a window, from merged MRs plus a label-event reader.
 *
 * Pure apart from the injected reader, so the detection rule is testable
 * without a forge: a merge before `since` is out of scope, a merge carrying the
 * marker is documented, and a merge whose history shows `status::documented`
 * was documented even if the marker is missing.
 */
export async function findUndocumentedMerges(opts: {
  mrs: readonly SweepMr[];
  labelEvents: (mrIid: number) => Promise<LabelEvent[]>;
  since: Date;
}): Promise<SweepGap[]> {
  const gaps: SweepGap[] = [];
  for (const mr of opts.mrs) {
    const mergedAt = mr.merged_at ?? "";
    if (!mergedAt || new Date(mergedAt) < opts.since) continue;
    if (mr.labels.includes(KIT.documented)) continue;
    const events = await opts.labelEvents(mr.iid).catch(() => []);
    const documented = events.some((event) =>
      event.action === "add" && event.label === STATUS.documented
    );
    if (documented) continue;
    gaps.push({
      kind: "mr",
      iid: mr.iid,
      title: mr.title,
      mergedAt,
      webUrl: mr.web_url ?? "",
    });
  }
  return gaps;
}

/**
 * The same question for a commit that never had a merge request.
 *
 * A merge commit is skipped: it carries the change rather than being one, and a
 * squashed merge links its single commit back to the MR. What remains is a
 * push to the default branch, which no MR marker can describe.
 */
export async function findUndocumentedCommits(opts: {
  commits: ReadonlyArray<{ id: string; title: string; parent_ids: string[] }>;
  mergeRequestsFor: (sha: string) => Promise<unknown[]>;
  since: Date;
}): Promise<SweepGap[]> {
  const gaps: SweepGap[] = [];
  for (const commit of opts.commits) {
    if (commit.parent_ids.length > 1) continue;
    const mrs = await opts.mergeRequestsFor(commit.id).catch(() => []);
    if (mrs.length > 0) continue;
    gaps.push({
      kind: "commit",
      sha: commit.id,
      title: commit.title,
      committedAt: opts.since.toISOString(),
    });
  }
  return gaps;
}

/**
 * The one turn the sweep dispatches.
 *
 * It names the gap merges, because the session starts on the default branch with
 * no MR context and the merges are the whole input. The rules are the ordinary
 * documentation rules: the sweep has no budget of its own to spend, so it uses
 * the size of the changes it is documenting.
 */
export function buildSweepPrompt(
  projectPath: string,
  date: string,
  gaps: readonly SweepGap[],
): string {
  const list = gaps
    .map((gap) =>
      gap.kind === "mr"
        ? `- !${gap.iid} ${gap.title}`
        : `- commit ${gap.sha.slice(0, 12)} ${gap.title}`
    )
    .join("\n");
  return [
    `Documentation sweep for ${projectPath} on ${date}.`,
    `These changes landed in the last ${SWEEP_WINDOW_HOURS} hours without the documentation step:`,
    list,
    "Read each one's diff and open ONE `kit::docs` MR that fills the gaps and prunes documentation that no longer matches the code.",
    "Budget the documentation at `max(5, added + removed lines across these merges)`, capped at 200 lines.",
    "Skip a merge whose change a reader cannot see: say so in the MR body, do not invent a page.",
    "Prefer deleting a stale page or shortening a paragraph to writing a new one, and never restate what the code already says; architecture is the only page that describes structure.",
    "If nothing needs documenting or pruning, open nothing and stop.",
  ].join("\n");
}

/** The sweep needs the documenter's own PAT to open and merge a docs MR. */
export function assertDocumenterConfigured(
  env: NodeJS.ProcessEnv = process.env,
): void {
  if (!(env.KIT_TOKEN_DOCUMENTER || "").trim()) {
    throw new Error(
      "KIT_TOKEN_DOCUMENTER is not set; run kit:ensure-identities on the default branch first",
    );
  }
}

export async function dispatchDocumenterSweep(opts: {
  client: SweepRuntimeClient;
  date: string;
  repoUrl: string;
  defaultBranch: string;
  projectId: string;
  projectPath: string;
  gaps: readonly SweepGap[];
  env?: Record<string, string>;
  pipeline?: string;
  retrySleep?: (ms: number) => Promise<void>;
}): Promise<DailySessionResult> {
  return dispatchDailySession({
    client: opts.client,
    label: "documenter-sweep",
    name: agencyDocumenterSweepSessionName(opts.projectId, opts.date),
    prefix: agencyDocumenterSweepSessionPrefix(opts.projectId),
    date: opts.date,
    agent: AGENT,
    prompt: buildSweepPrompt(opts.projectPath, opts.date, opts.gaps),
    context: {
      conversationId: documenterSweepConversationId(opts.projectId, opts.date),
      projectId: opts.projectId,
      projectPath: opts.projectPath,
      role: "documenter",
      date: opts.date,
      mode: "sweep",
    },
    repoUrl: opts.repoUrl,
    defaultBranch: opts.defaultBranch,
    ...(opts.env ? { env: opts.env } : {}),
    ...(opts.pipeline ? { pipeline: opts.pipeline } : {}),
    ...(opts.retrySleep ? { retrySleep: opts.retrySleep } : {}),
  });
}

async function main(): Promise<void> {
  assertDocumenterConfigured();
  const date = new Date().toISOString().slice(0, 10);
  const since = new Date(
    Date.now() - SWEEP_WINDOW_HOURS * 60 * 60 * 1000,
  );
  const projectId = process.env.CI_PROJECT_ID || "";
  const projectPath = process.env.CI_PROJECT_PATH || "";
  const { apiUrl, token } = gitlabEnvConfig();
  const gitlab = createGitLabClient({ apiUrl, projectId, token });
  const mrs = await gitlab.listMergedMergeRequests({
    updatedAfter: since.toISOString(),
  });
  const mrGaps = await findUndocumentedMerges({
    mrs,
    labelEvents: (mrIid) => gitlab.fetchMrLabelEvents(mrIid),
    since,
  });
  const commitGaps = await findUndocumentedCommits({
    commits: await gitlab.listCommitsSince({
      ref: process.env.CI_DEFAULT_BRANCH || "main",
      since: since.toISOString(),
    }).catch(() => []),
    mergeRequestsFor: (sha) => gitlab.mergeRequestsForCommit(sha),
    since,
  });
  const gaps = [...mrGaps, ...commitGaps];
  if (gaps.length === 0) {
    console.log(
      `documenter-sweep: nothing missing since ${since.toISOString()}`,
    );
    return;
  }
  console.log(
    `documenter-sweep: ${gaps.length} change(s) without documentation: ${
      gaps.map((gap) =>
        gap.kind === "mr" ? `!${gap.iid}` : gap.sha.slice(0, 12)
      ).join(",")
    }`,
  );
  const client = RuntimeClient.fromEnv(process.env);
  const projectUrl = process.env.CI_PROJECT_URL || "";
  const result = await dispatchDocumenterSweep({
    client: client as unknown as SweepRuntimeClient,
    date,
    repoUrl: process.env.KIT_DOCUMENTER_REPO_URL ||
      (projectUrl ? `${projectUrl}.git` : ""),
    defaultBranch: process.env.CI_DEFAULT_BRANCH || "main",
    projectId,
    projectPath,
    gaps,
    env: documenterCreateEnv(process.env),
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
