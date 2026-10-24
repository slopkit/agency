#!/usr/bin/env node
/**
 * Report merge requests that are approved and still nobody merges.
 *
 *   node --experimental-strip-types scripts/report-stalled-merges.ts \
 *     [--min-age-hours 24] [--project slopkit/agency] [--no-issue]
 *
 * The report is not the failure signal any more: the scheduled job stays green
 * and the stalls become a GitLab issue instead. One open issue per project,
 * created on the first bad run (mentioning every active project member once),
 * commented on when the set of stalls changes, and closed by the first run that
 * finds nothing. A job that goes red every night is a job people mute; an issue
 * in the inbox is not.
 *
 * It never touches merge requests: no merge, no MR comment, no relabel. The
 * only writes are the issue it owns. The job exits non-zero only when the
 * report itself could not run, which is a broken check rather than a finding.
 *
 * `--min-age-hours 0` reports every stall including one approved a minute ago.
 * `--no-issue` prints only, for a local run that should not speak in GitLab.
 *
 * `approvedAt` is the latest `add` of the approval label from the MR's label
 * events, and `latestPipelineStatus` the newest pipeline — one extra call each
 * per candidate, and only for candidates, because the label filter runs first.
 * A failed event read logs and leaves `approvedAt` null, which the report
 * counts at age 0 rather than dropping: an approved MR whose history cannot be
 * read is still an approved MR nobody merged.
 */
import {
  GitLabClient,
  type GitLabMr,
  type GitLabPipeline,
} from "../src/gitlab/client.ts";
import {
  APPROVAL_LABELS,
  type ApprovedMr,
  reportStalledMerges,
  stalledApprovedMerges,
  WORK_LABELS,
} from "../src/integration/approved-merge-latency.ts";
import {
  syncStallIssue,
  type StallIssueApi,
} from "../src/integration/stall-issue.ts";

const HOST = process.env.GITLAB_HOST || "gitlab.techtailors.net";
const API = `https://${HOST}/api/v4`;
const TOKEN = process.env.GITLAB_TOKEN ||
  process.env.GITLAB_GROUP_ACCESS_TOKEN || "";



function flag(name: string): string | undefined {
  const prefix = `--${name}`;
  const index = process.argv.indexOf(prefix);
  if (index >= 0) return process.argv[index + 1];
  return process.argv.find((a) => a.startsWith(`${prefix}=`))?.slice(
    prefix.length + 1,
  );
}

const minAgeHours = Number(flag("min-age-hours") ?? 24);
const fileIssue = !process.argv.includes("--no-issue");
const mentionMembers = !process.argv.includes("--no-mentions") &&
  process.env.GITLAB_MENTIONS !== "false";
const project = flag("project") || process.env.GITLAB_PROJECT ||
  process.env.CI_PROJECT_PATH ||
  "";

/** Latest `add` of the approval label, as the ISO string GitLab sent. */
async function approvedAt(
  client: GitLabClient,
  mr: GitLabMr,
  statusLabel: string,
): Promise<string | null> {
  try {
    const events = await client.fetchMrLabelEvents(mr.iid);
    const adds = events
      .filter((e) => e.action === "add" && e.label === statusLabel)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return adds.at(-1)?.createdAt ?? null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`!${mr.iid}: label events unreadable (${message.slice(0, 160)})`);
    return null;
  }
}

/**
 * The MR's newest pipeline status, or null when it has none.
 *
 * One extra call per candidate, and only past the label filter. A read failure
 * logs and returns null: the report then falls back to GitLab's own
 * `detailedMergeStatus`, which is what it printed before this existed.
 */
async function latestPipeline(
  client: GitLabClient,
  mr: GitLabMr,
): Promise<string | null> {
  try {
    const pipelines: GitLabPipeline[] = await client.listMergeRequestPipelines(
      mr.iid,
    );
    // Newest first from GitLab; do not trust the order anyway.
    const newest = pipelines.reduce<GitLabPipeline | null>(
      (best, p) => (best === null || p.id > best.id ? p : best),
      null,
    );
    return newest?.status ?? null;
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`!${mr.iid}: pipelines unreadable (${message.slice(0, 160)})`);
    return null;
  }
}

/**
 * The one label the next run uses to find the issue it maintains.
 *
 * Deliberately **not** in `LABEL_CATALOG` / `roleFromLabels`: those describe the
 * work vocabulary (`kit::task`, `kit::docs`, …) that dispatches agents, and this
 * marks a report issue rather than a work item. It is created here on first use
 * instead of shipped to every enrolled project.
 *
 * This job must keep running as the group token and never as a `kit-*`
 * identity: relay maps issue events to sync only, so a `kit-*` note on this
 * issue would come back through the sync path instead of being ignored.
 */
const STALL_LABEL = "kit::stalled-merges";

/**
 * Ensure the label exists before the issue that carries it.
 *
 * GitLab silently drops labels it does not know, so an uncreated label would
 * make every run "discover" that no issue is open and create another one. One
 * request, idempotent by design (409/400 already-exists is fine).
 */
async function ensureStallLabel(client: GitLabClient): Promise<void> {
  try {
    await client.ensureLabel(STALL_LABEL, "#B60205", "Approved MRs nobody merges");
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`label ${STALL_LABEL}: ${message.slice(0, 160)}`);
  }
}

/**
 * Active project members, or none.
 *
 * A member listing can be refused by a token that can still read merge
 * requests. That must not turn a found stall into a red job, so the report
 * files its issue without mentions and says so in the trace.
 */
async function membersOrNone(client: GitLabClient): Promise<string[]> {
  try {
    return await client.listProjectMemberUsernames();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.log(`members unreadable, issue will mention nobody (${message.slice(0, 160)})`);
    return [];
  }
}

/** The client, narrowed to what the issue sink needs. */function issueApi(client: GitLabClient): StallIssueApi {
  return {
    listOpenIssues: () => client.listOpenIssuesByLabels([STALL_LABEL]),
    createIssue: (input) => client.createIssue(input),
    createIssueNote: (iid, body) => client.createIssueNote(iid, body),
    updateIssue: (iid, body) => client.updateIssue(iid, body),
  };
}

async function main(): Promise<number> {
  if (!TOKEN) {
    console.error("ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set");
    return 1;
  }
  if (!project) {
    console.error(
      "ERROR: pass --project <path> or set GITLAB_PROJECT (CI sets CI_PROJECT_PATH)",
    );
    return 1;
  }
  if (!Number.isFinite(minAgeHours) || minAgeHours < 0) {
    console.error("ERROR: --min-age-hours must be a number >= 0");
    return 1;
  }

  const client = new GitLabClient({
    apiUrl: API,
    projectId: project,
    token: TOKEN,
  });

  const open = await client.listOpenMergeRequests();
  const candidates = open.filter((mr) =>
    mr.labels.some((l) => APPROVAL_LABELS.includes(l)) &&
    mr.labels.some((l) => WORK_LABELS.includes(l))
  );
  console.log(
    `report-stalled-merges: ${open.length} open, ${candidates.length} approved`,
  );

  const approved: ApprovedMr[] = [];
  for (const mr of candidates) {
    const statusLabel = APPROVAL_LABELS.find((l) => mr.labels.includes(l)) ?? "";
    approved.push({
      iid: mr.iid,
      labels: mr.labels,
      detailedMergeStatus: mr.detailed_merge_status ?? null,
      hasConflicts: mr.has_conflicts === true,
      latestPipelineStatus: await latestPipeline(client, mr),
      approvedAt: await approvedAt(client, mr, statusLabel),
    });
  }

  const stalled = stalledApprovedMerges(approved, new Date(), minAgeHours);
  reportStalledMerges(stalled, (line) => console.log(line));
  if (!fileIssue) return 0;

  await ensureStallLabel(client);
  // Mentioned once, when the issue is created. A reader who joins later is not
  // pinged by a thread that already exists, and re-mentioning every night would
  // be the noise this replaces. A failed member read files the issue with no
  // mention rather than failing the run — the finding matters more than the ping.
  const mentions = mentionMembers ? await membersOrNone(client) : [];
  const result = await syncStallIssue(issueApi(client), {
    projectPath: project,
    now: new Date().toISOString(),
    mentions,
    labels: [STALL_LABEL],
  }, stalled);
  console.log(`issue: ${result.action}${result.issueIid ? ` #${result.issueIid}` : ""}`);
  return 0;
}

main().then(
  (code) => process.exit(code),
  (error) => {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  },
);
