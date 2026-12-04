#!/usr/bin/env node
/**
 * Report the merge requests nobody is moving.
 *
 *   node --experimental-strip-types scripts/report-stalled-merges.ts \
 *     [--min-age-hours 24] [--lane-min-age-hours 12] \
 *     [--project slopkit/agency] [--no-issue]
 *
 * Two questions, one ledger. The first is the stranded-merge lane: approved,
 * and no step left that would merge it. The second is the lane that never
 * started: an open work merge request sitting on a status label whose role was
 * never asked to run (`!229`, ready for review for 18 h while every attempt to
 * wake the developer answered 503). Its horizon is its own flag because the two
 * questions age differently: a day is right for an approved merge and too slow
 * for a lane that never began.
 *
 * The report is not the failure signal any more: the scheduled job stays green
 * and the stalls become a GitLab issue instead. One open issue per project,
 * created on the first bad run (mentioning every active project member once),
 * commented on when the set of stalls changes, and closed by the first run that
 * finds nothing. A job that goes red every night is a job people mute; an issue
 * in the inbox is not.
 *
 * It never touches merge requests: no merge, no MR comment, no relabel. Its
 * writes are the issue it owns and, when the relay's URL and token are
 * configured, one request per waiting period to the relay's re-drive route. Both
 * questions feed one finding list — an approved stall is keyed the same way a
 * lane is, and a waiting period both questions found is one key — so the cap is
 * spent on the oldest waits and a finding driven once is not driven again: the
 * ledger names the merge request for a person instead. The job exits non-zero
 * only when the report itself could not run, which is a broken check rather than
 * a finding.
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
import { errorMessage } from "../src/errors.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import { GitLabClient, type GitLabMr } from "../src/gitlab/client.ts";
import {
  APPROVAL_LABELS,
  type ApprovedMr,
  newestPipelineStatus,
  reportStalledMerges,
  stalledApprovedMerges,
  stalledDrives,
  WORK_LABELS,
} from "../src/integration/approved-merge-latency.ts";
import {
  recordedScan,
  syncStallIssue,
  type StallIssueApi,
} from "../src/integration/stall-issue.ts";
import {
  isLaneCandidate,
  reportUnstartedLanes,
  statusClock,
  unstartedLanes,
  type LaneCandidate,
  type LaneLabelEvent,
} from "../src/integration/unstarted-lanes.ts";
import { isStatusLabel } from "../src/gitlab/labels.ts";
import { utcDay } from "../src/util/day.ts";
import {
  nextAttempts,
  planRedrive,
  readAttempts,
  redriveCounts,
  redriveEndpoint,
  redriveSummaryLine,
  reportRedrivePlan,
  requestRedrive,
  type RedriveResult,
} from "../src/integration/stall-redrive.ts";

export type RunOptions = {
  args: string[];
  env: Record<string, string | undefined>;
  /** `fetch` in production; tests stub the GitLab API. */
  fetchImpl?: typeof fetch;
  log?: (...args: unknown[]) => void;
  logError?: (...args: unknown[]) => void;
};

/** `--name value` or `--name=value` from an argument list. */
function flag(args: string[], name: string): string | undefined {
  const prefix = `--${name}`;
  const index = args.indexOf(prefix);
  if (index >= 0) return args[index + 1];
  return args.find((a) => a.startsWith(`${prefix}=`))?.slice(
    prefix.length + 1,
  );
}

/** Latest `add` of the approval label, as the ISO string GitLab sent. */
async function approvedAt(
  client: GitLabClient,
  mr: GitLabMr,
  statusLabel: string,
  log: (...args: unknown[]) => void,
): Promise<string | null> {
  try {
    const events = await client.fetchMrLabelEvents(mr.iid);
    const adds = events
      .filter((e) => e.action === "add" && e.label === statusLabel)
      .sort((a, b) => a.createdAt.localeCompare(b.createdAt));
    return adds.at(-1)?.createdAt ?? null;
  } catch (error) {
    const message = errorMessage(error);
    log(`!${mr.iid}: label events unreadable (${message.slice(0, 160)})`);
    return null;
  }
}

/** The default horizon for the lane question, in hours. */
const LANE_MIN_AGE_HOURS = 12;

/**
 * The newest `add` of a status label the MR still carries, or null.
 *
 * A failed read is null, and the judgement counts that merge request as
 * unjudged: the age is the finding's own evidence here, so a clock nobody could
 * read must not become "0 h old".
 */
async function clockFor(
  client: GitLabClient,
  mr: { iid: number; labels: string[] },
  log: (...args: unknown[]) => void,
): Promise<{ label: string; at: string } | null> {
  let events: LaneLabelEvent[];
  try {
    events = await client.fetchMrLabelEvents(mr.iid);
  } catch (error) {
    const message = errorMessage(error);
    log(`!${mr.iid}: label events unreadable (${message.slice(0, 160)})`);
    return null;
  }
  return statusClock(mr.labels, events);
}

/**
 * Every open merge request that carries a work kind and a status.
 *
 * One plain open listing, filtered here: the approval-labelled read the report
 * already does asks about two labels that everything in this question is
 * earlier than, so it cannot answer it.
 */
async function laneCandidates(
  client: GitLabClient,
  log: (...args: unknown[]) => void,
): Promise<LaneCandidate[]> {
  const open = await client.listOpenMergeRequests("opened");
  const candidates: LaneCandidate[] = [];
  for (const mr of open) {
    if (!isLaneCandidate(mr.labels)) continue;
    const clock = await clockFor(client, mr, log);
    let notes: LaneCandidate["notes"] = null;
    if (clock !== null) {
      try {
        notes = await client.listMrNotesSince(mr.iid, clock.at);
      } catch (error) {
        const message = errorMessage(error);
        log(`!${mr.iid}: notes unreadable (${message.slice(0, 160)})`);
      }
    }
    candidates.push({ iid: mr.iid, labels: mr.labels, clock, notes });
  }
  return candidates;
}

/**
 * The MR's newest pipeline status, or null when it has none or none can be placed.
 *
 * One extra call per candidate, and only past the label filter. The newest is
 * picked by `newestPipelineStatus`, the rule the relay's wake uses too, because
 * the host does not promise an order and an older failure must not outrank a
 * green head. A read failure logs and returns null: the report then falls back
 * to GitLab's own `detailedMergeStatus`, which is what it printed before this
 * existed.
 */
async function latestPipeline(
  client: GitLabClient,
  mr: GitLabMr,
  log: (...args: unknown[]) => void,
): Promise<string | null> {
  try {
    return newestPipelineStatus(
      await client.listMergeRequestPipelines(mr.iid),
    );
  } catch (error) {
    const message = errorMessage(error);
    log(`!${mr.iid}: pipelines unreadable (${message.slice(0, 160)})`);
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
async function ensureStallLabel(
  client: GitLabClient,
  log: (...args: unknown[]) => void,
): Promise<void> {
  try {
    await client.ensureLabel(STALL_LABEL, "#B60205", "Approved MRs nobody merges");
  } catch (error) {
    const message = errorMessage(error);
    log(`label ${STALL_LABEL}: ${message.slice(0, 160)}`);
  }
}

/**
 * Active project members, or none.
 *
 * A member listing can be refused by a token that can still read merge
 * requests. That must not turn a found stall into a red job, so the report
 * files its issue without mentions and says so in the trace.
 */
async function membersOrNone(
  client: GitLabClient,
  log: (...args: unknown[]) => void,
): Promise<string[]> {
  try {
    return await client.listProjectMemberUsernames();
  } catch (error) {
    const message = errorMessage(error);
    log(`members unreadable, issue will mention nobody (${message.slice(0, 160)})`);
    return [];
  }
}

/**
 * MRs merged since the last recorded scan, or 0 when that cannot be read.
 *
 * A shrink of the opened listing is only suspicious beyond what legitimate
 * merges explain. A failed read returns 0, which makes the guard stricter —
 * fewer drops allowed — and the safe direction is the one that keeps the
 * tracker open.
 */
async function mergedSinceRead(
  client: GitLabClient,
  at: string,
  log: (...args: unknown[]) => void,
): Promise<number> {
  try {
    const count = await client.countMergeRequestsMergedSince(at);
    if (count === undefined) {
      log("merged-since unreadable (host sent no x-total): treating as 0");
      return 0;
    }
    return count;
  } catch (error) {
    const message = errorMessage(error);
    log(`merged-since unreadable (${message.slice(0, 160)}): treating as 0`);
    return 0;
  }
}

/**
 * MRs closed since the last recorded scan, or 0 when that cannot be read.
 *
 * Closures explain a shrinking opened listing just as merges do, and they are
 * the common case: a person clearing a backlog is not a failed read. Zero on
 * failure, for the same reason as merges — the tracker stays open on a number
 * it could not look at.
 */
async function closedSinceRead(
  client: GitLabClient,
  at: string,
  log: (...args: unknown[]) => void,
): Promise<number> {
  try {
    const count = await client.countMergeRequestsClosedSince(at);
    if (count === undefined) {
      log("closed-since unreadable (host sent no x-total): treating as 0");
      return 0;
    }
    return count;
  } catch (error) {
    const message = errorMessage(error);
    log(`closed-since unreadable (${message.slice(0, 160)}): treating as 0`);
    return 0;
  }
}

/**
 * The client, narrowed to what the issue sink needs.
 *
 * `listOpenIssues` answers from the list read before the scan rather than
 * listing a second time: the sink and `main` must see the same issue, and a
 * create nobody expected would otherwise appear under the sink's feet.
 */
function issueApi(
  client: GitLabClient,
  openIssues: Array<{ iid: number; description: string | null }>,
): StallIssueApi {
  return {
    listOpenIssues: () => Promise.resolve(openIssues),
    createIssue: (input) => client.createIssue(input),
    createIssueNote: (iid, body) => client.createIssueNote(iid, body),
    updateIssue: (iid, body) => client.updateIssue(iid, body),
  };
}

/**
 * Merged MRs that still carry a `status::*` label since the recorded scan.
 *
 * A merged MR leaves the `opened` listing, so nothing that reads open MRs can
 * see the label it kept — which is how `!133` and `!137` merged with one. A
 * read failure logs and yields an empty list: the job reports, it never goes
 * red over something it could not look at. No marker means no pass at all,
 * because "since the last scan" with no last scan is an unbounded read.
 *
 * Known limit: the marker only moves when `syncStallIssue` rewrites the
 * description, which stops once the tracker closes. In a quiet project the
 * window stops advancing and a later escape waits for the next stall run.
 */
async function mergedWithStatus(
  client: GitLabClient,
  at: string,
  log: (...args: unknown[]) => void,
): Promise<number[]> {
  try {
    const mrs = await client.listMergedMergeRequests({ updatedAfter: at });
    const iids: number[] = [];
    for (const mr of mrs) {
      if (!mr.labels.some(isStatusLabel)) continue;
      log(`merged-with-status ${mr.iid} ${mr.labels.join(",")}`);
      iids.push(mr.iid);
    }
    return iids;
  } catch (error) {
    const message = errorMessage(error);
    log(`merged-with-status unreadable (${message.slice(0, 160)}): treating as none`);
    return [];
  }
}

export async function main({
  args,
  env,
  fetchImpl,
  log = console.log,
  logError = console.error,
}: RunOptions): Promise<number> {
  // A CI job, so the endpoint is the pipeline's: `CI_API_V4_URL` outranks
  // `GITLAB_HOST`, which is only the fallback.
  const api = gitlabApiUrl(env, "pipeline");
  const token = gitlabToken(env);
  const minAgeHours = Number(flag(args, "min-age-hours") ?? 24);
  const laneMinAgeHours = Number(
    flag(args, "lane-min-age-hours") ?? LANE_MIN_AGE_HOURS,
  );
  const fileIssue = !args.includes("--no-issue");
  const mentionMembers = !args.includes("--no-mentions") &&
    env.GITLAB_MENTIONS !== "false";
  const project = flag(args, "project") || env.GITLAB_PROJECT ||
    env.CI_PROJECT_PATH ||
    "";

  if (!token) {
    logError("ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set");
    return 1;
  }
  if (!project) {
    logError(
      "ERROR: pass --project <path> or set GITLAB_PROJECT (CI sets CI_PROJECT_PATH)",
    );
    return 1;
  }
  if (!Number.isFinite(minAgeHours) || minAgeHours < 0) {
    logError("ERROR: --min-age-hours must be a number >= 0");
    return 1;
  }
  if (!Number.isFinite(laneMinAgeHours) || laneMinAgeHours < 0) {
    logError("ERROR: --lane-min-age-hours must be a number >= 0");
    return 1;
  }

  const client = new GitLabClient({
    apiUrl: api,
    projectId: project,
    token,
    ...(fetchImpl ? { fetchFn: fetchImpl } : {}),
  });

  // Read the tracker first: merged-since needs the timestamp of the last scan
  // that wrote it, and the sink needs the same list it will compare against.
  const openIssues = await client.listOpenIssuesByLabels([STALL_LABEL]);
  const lastScan = recordedScan(openIssues[0]?.description);
  const mergedSince = lastScan
    ? await mergedSinceRead(client, lastScan.at, log)
    : 0;
  const closedSince = lastScan
    ? await closedSinceRead(client, lastScan.at, log)
    : 0;
  const mergedEscaped = lastScan
    ? await mergedWithStatus(client, lastScan.at, log)
    : [];

  // The approval labels are asked of GitLab, not filtered out of a listing:
  // labels are state at read time, and the question is which MRs carry them now.
  const { mrs, pages } = await client.listMergeRequestsByLabels(APPROVAL_LABELS);
  const candidates = mrs.filter((mr) =>
    mr.labels.some((l) => WORK_LABELS.includes(l))
  );
  // The second question reads its own listing: an open MR whose status role
  // never ran is in an earlier state than either approval label.
  const lanes = await laneCandidates(client, log);
  const now = new Date();
  const laneReport = unstartedLanes(lanes, now, laneMinAgeHours);
  log(
    `report-stalled-merges: read=${mrs.length} approved=${candidates.length} pages=${pages}` +
      ` merged-since=${mergedSince} closed-since=${closedSince}` +
      ` lanes=${lanes.length} lane-findings=${laneReport.findings.length}` +
      ` lane-unjudged=${laneReport.unjudged.length}`,
  );

  const approved: ApprovedMr[] = [];
  for (const mr of candidates) {
    const statusLabel = APPROVAL_LABELS.find((l) => mr.labels.includes(l)) ?? "";
    approved.push({
      iid: mr.iid,
      labels: mr.labels,
      draft: mr.draft === true,
      detailedMergeStatus: mr.detailed_merge_status ?? null,
      hasConflicts: mr.has_conflicts === true,
      latestPipelineStatus: await latestPipeline(client, mr, log),
      approvedAt: await approvedAt(client, mr, statusLabel, log),
    });
  }

  const stalled = stalledApprovedMerges(approved, now, minAgeHours);
  const stalls = stalledDrives(approved, stalled);
  reportStalledMerges(stalled, (line) => log(line));
  reportUnstartedLanes(laneReport.findings, (line) => log(line));
  if (!fileIssue) {
    // Print-only means "do not speak in GitLab", and a wake is the loudest way
    // this job can speak.
    log("redrive: not run (--no-issue)");
    return 0;
  }

  // --- the nightly re-drive -------------------------------------------------
  // One read of the tracker, at the start, and one decision from it: the same
  // description this run read is the one it rewrites below, so the ledger cannot
  // disagree with the plan that produced it. Both questions feed one finding
  // list so an approved stall is a key the drive knows, and the cap and the
  // ledger see the same night either question saw.
  const tonight = utcDay(now);
  const previous = readAttempts(openIssues[0]?.description);
  const findings = [...laneReport.findings, ...stalls];
  const plan = planRedrive({
    findings,
    attempts: previous,
    tonight,
  });
  reportRedrivePlan(plan, (line) => log(line));
  const endpoint = redriveEndpoint(env.KIT_WEBHOOK_URL);
  const relayToken = (env.KIT_WEBHOOK_TOKEN || "").trim();
  // The numeric id, never `--project`: the relay names the session
  // `agency-<projectId>-<iid>-<role>`, so a path here would wake a session no run
  // ever had. A pipeline always has `CI_PROJECT_ID`; a hand run without it says
  // it cannot act instead of guessing.
  const relayProject = (env.CI_PROJECT_ID || "").trim();
  const cannotAct = endpoint === null
    ? "relay URL unset or carries no hook path (KIT_WEBHOOK_URL)"
    : !relayToken
    ? "KIT_WEBHOOK_TOKEN unset"
    : !/^\d+$/.test(relayProject)
    ? "CI_PROJECT_ID unset or not the numeric project id"
    : "";
  const results: RedriveResult[] = [];
  // Only a night that had something to drive can say it could not: on a night
  // whose findings all wait on a person there is nothing an unconfigured relay
  // is stopping.
  const missedWork = cannotAct !== "" && plan.sends.length > 0;
  if (cannotAct !== "") {
    // A report that silently stopped acting would look exactly like a quiet
    // night, so this is said in the trace and filed in the ledger.
    if (missedWork) log(`redrive: cannot act (${cannotAct})`);
  } else if (endpoint !== null) {
    for (const key of plan.sends) {
      const answer = await requestRedrive({
        endpoint,
        token: relayToken,
        projectId: relayProject,
        key,
        ...(fetchImpl ? { fetchImpl } : {}),
      });
      const reason = answer.outcome === "sent" ? "" : answer.reason;
      log(
        `redrive !${key.iid} ${key.statusLabel} ${key.role} ${answer.outcome}` +
          `${reason ? `: ${reason}` : ""}`,
      );
      results.push({
        ...key,
        outcome: answer.outcome,
        ...(reason ? { reason } : {}),
      });
    }
  }
  const attempts = nextAttempts({
    previous,
    findings,
    plan,
    results,
    tonight,
  });
  log(redriveSummaryLine(redriveCounts(plan, results)));

  await ensureStallLabel(client, log);
  // Mentioned once, when the issue is created. A reader who joins later is not
  // pinged by a thread that already exists, and re-mentioning every night would
  // be the noise this replaces. A failed member read files the issue with no
  // mention rather than failing the run — the finding matters more than the ping.
  const mentions = mentionMembers ? await membersOrNone(client, log) : [];
  const result = await syncStallIssue(issueApi(client, openIssues), {
    projectPath: project,
    now: new Date().toISOString(),
    mentions,
    labels: [STALL_LABEL],
    scanned: mrs.length,
    read: mrs.length,
    pages,
    mergedSince,
    closedSince,
    mergedWithStatus: mergedEscaped,
    lanes: laneReport.findings,
    laneUnjudged: laneReport.unjudged.length,
    attempts,
    ...(missedWork ? { redriveCannotAct: cannotAct } : {}),
  }, stalled);
  log(
    `issue: ${result.action}${result.issueIid ? ` #${result.issueIid}` : ""}` +
      `${result.reason ? ` (${result.reason})` : ""}`,
  );
  return 0;
}

if (import.meta.main) {
  try {
    process.exitCode = await main({
      args: process.argv.slice(2),
      env: process.env,
    });
  } catch (error) {
    console.error(errorMessage(error));
    process.exitCode = 1;
  }
}
