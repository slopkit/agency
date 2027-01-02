#!/usr/bin/env node
/**
 * Report the merge requests nobody is moving.
 *
 *   node --experimental-strip-types scripts/report-stalled-merges.ts \
 *     [--min-age-hours 24] [--lane-min-age-hours 12] \
 *     [--project slopkit/agency | --all-enrolled] [--no-issue]
 *
 * `--all-enrolled` reports on every project the token can see with
 * `.slopkit/config.ts` on its default branch (the relay's own enrolment rule,
 * `listEnrolledGitLabProjects`), one project after another, each with its own
 * tracker issue, ledger and re-drive cap. One project that cannot be read is
 * named and the rest still run; the job then exits non-zero with
 * `projects=… failed=…`.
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
 * Whether a clean run may close that issue is decided by a set, not by project
 * counts: the approval-labelled merge requests the last scan read, each
 * accounted for when it is in tonight's read, named by a merge or close event
 * inside the window, or still open without an approval label. The two event
 * reads keep the merge requests they counted, so the tally in the issue names
 * the ones behind it — a record-edit count (`updated_at`) both lied about a
 * quiet week and claimed an exit no merge supports. The project-wide counts
 * stay in the description and the trace as context.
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
import { createReportReadRetry } from "../src/gitlab/report-read.ts";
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
  accountingLine,
  countedText,
  namedEvents,
  recordedScan,
  syncStallIssue,
  type CountedEvent,
  type CountedEvents,
  type OpenMergeRequest,
  type StallIssueApi,
} from "../src/integration/stall-issue.ts";
import {
  isLaneCandidate,
  newestAddOf,
  reportUnstartedLanes,
  statusClock,
  unstartedLanes,
  type LaneCandidate,
  type LaneLabelEvent,
} from "../src/integration/unstarted-lanes.ts";
import { isStatusLabel } from "../src/gitlab/labels.ts";
import { flagValue } from "../src/util/cli-args.ts";
import {
  listEnrolledGitLabProjects,
  type EnrolledProject,
} from "../src/scheduler/gitlab-projects.ts";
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
  /** Injectable wait and jitter for the read retry, for tests. */
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

/** One merge request's label events, or null after logging why it could not be read. */
async function readLabelEvents(
  client: GitLabClient,
  mrIid: number,
  log: (...args: unknown[]) => void,
): Promise<LaneLabelEvent[] | null> {
  try {
    return await client.fetchMrLabelEvents(mrIid);
  } catch (error) {
    const message = errorMessage(error);
    log(`!${mrIid}: label events unreadable (${message.slice(0, 160)})`);
    return null;
  }
}

/** Latest `add` of the approval label, as the ISO string GitLab sent. */
async function approvedAt(
  client: GitLabClient,
  mr: GitLabMr,
  statusLabel: string,
  log: (...args: unknown[]) => void,
): Promise<string | null> {
  const events = await readLabelEvents(client, mr.iid, log);
  return events ? newestAddOf(events, statusLabel) : null;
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
  const events = await readLabelEvents(client, mr.iid, log);
  return events ? statusClock(mr.labels, events) : null;
}

/**
 * The open listing and the lane question's candidates read from it.
 *
 * One plain open listing, kept whole: the approval-labelled read the report
 * already does asks about two labels that everything in this question is
 * earlier than, so it cannot answer it, and the close decision needs every
 * open merge request's labels to tell one that lost its approval label from one
 * that disappeared.
 */
async function walkOpenMergeRequests(
  client: GitLabClient,
  log: (...args: unknown[]) => void,
): Promise<{ open: OpenMergeRequest[]; lanes: LaneCandidate[] }> {
  const rows = await client.listOpenMergeRequests("opened");
  const lanes: LaneCandidate[] = [];
  for (const mr of rows) {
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
    lanes.push({ iid: mr.iid, labels: mr.labels, clock, notes });
  }
  return { open: rows, lanes };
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
 * This job must keep running as the group token and never as a `bot-*`
 * identity: relay maps issue events to sync only, so a `bot-*` note on this
 * issue would come back through the sync path instead of being ignored.
 */
const STALL_LABEL = "kit::stalled-merges";

/**
 * The integration suite's throwaway projects: enrolled for a run, never
 * agentic CI (`AGENTS.md`), so no report of theirs is worth an issue.
 */
const TEST_NAMESPACE = "slopkit/dev-agency";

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

/** How many pages one event walk may read before its count becomes a lower bound. */
export const EVENT_PAGE_BUDGET = 10;

/**
 * True when a record's time names an instant at or after the window's start.
 *
 * Parsed, never string-compared: the host answers `…18.878Z` while a marker may
 * be `…08Z`, and `…08Z` sorts *after* `…08.246Z` lexicographically, so a string
 * compare would drop a merge that happened exactly on the boundary.
 */
function insideWindow(time: string, boundary: number): boolean {
  const ms = Date.parse(time);
  return Number.isFinite(ms) && ms >= boundary;
}

/**
 * The rows whose picked time is inside the window, with that time each was
 * counted at.
 *
 * Keeping the rows is the point: the count and the names a reader checks it
 * against are one fact, so they come from one read. The merge listing asks for
 * these with `merged_after`; the check here is what makes "at or after" a time
 * comparison. The host has no close-date filter, so closures arrive as records
 * that changed since the marker, and the picker drops one a host answers as
 * merged (the same merge must not be accounted for as a merge and again as a
 * closure) and one with no `closed_at` (a description rewrite on an old closed
 * record must not read as a fresh closure).
 */
function eventsInWindow(
  rows: readonly GitLabMr[],
  at: string,
  pick: (mr: GitLabMr) => string | null,
): CountedEvent[] {
  const boundary = Date.parse(at);
  const events: CountedEvent[] = [];
  for (const mr of rows) {
    const time = pick(mr);
    if (!time || !insideWindow(time, boundary)) continue;
    events.push({ iid: mr.iid, at: time });
  }
  return events;
}

/**
 * Name every counted merge request, with the time it was counted at.
 *
 * The number alone is what a person could not check; these lines are the list
 * they check it against, beside the counts in the same trace.
 */
function reportCounted(
  count: CountedEvents,
  kind: "merge" | "close",
  log: (...args: unknown[]) => void,
): void {
  const { named, hidden } = namedEvents(count);
  for (const event of named) {
    log(`${kind}-event !${event.iid} ${event.at}`);
  }
  if (hidden > 0) log(`${kind}-event and ${hidden} more not named`);
  if (count.bounded) {
    log(
      `${kind}-event read stopped at its ${EVENT_PAGE_BUDGET}-page budget; the count is a lower bound`,
    );
  }
}

/**
 * One counted event read: the rows inside the window, named, and whether the
 * read was complete.
 *
 * A recorded merge request is accounted for by a merge or close event that
 * names it, and only a complete read names events. A failed read is empty and
 * marked unreadable: it accounts for nothing, which keeps the tracker open,
 * and the summary prints `?` instead of the zero — the safe direction is the
 * one that keeps the tracker open, and the honest direction is the one that
 * says it could not look.
 */
async function countedSinceRead(opts: {
  label: "merged-since" | "closed-since";
  read: () => Promise<{ items: readonly GitLabMr[]; truncated: boolean }>;
  pick: (mr: GitLabMr) => string | null;
  at: string;
  log: (...args: unknown[]) => void;
}): Promise<CountedEvents> {
  try {
    const window = await opts.read();
    return {
      events: eventsInWindow(window.items, opts.at, opts.pick),
      bounded: window.truncated,
      unreadable: false,
    };
  } catch (error) {
    const message = errorMessage(error);
    opts.log(
      `${opts.label} unreadable (${message.slice(0, 160)}): accounting for none`,
    );
    return { events: [], bounded: false, unreadable: true };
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
  sleep,
  random,
}: RunOptions): Promise<number> {
  // A CI job, so the endpoint is the pipeline's: `CI_API_V4_URL` outranks
  // `GITLAB_HOST`, which is only the fallback.
  const api = gitlabApiUrl(env, "pipeline");
  const token = gitlabToken(env);
  const minAgeHours = Number(flagValue(args, "min-age-hours") ?? 24);
  const laneMinAgeHours = Number(
    flagValue(args, "lane-min-age-hours") ?? LANE_MIN_AGE_HOURS,
  );
  const fileIssue = !args.includes("--no-issue");
  const mentionMembers = !args.includes("--no-mentions") &&
    env.GITLAB_MENTIONS !== "false";
  const allEnrolled = args.includes("--all-enrolled");
  const project = flagValue(args, "project") || env.GITLAB_PROJECT ||
    env.CI_PROJECT_PATH || "";

  if (!token) {
    logError("ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set");
    return 1;
  }
  if (!allEnrolled && !project) {
    logError(
      "ERROR: pass --project <path>, --all-enrolled or set GITLAB_PROJECT (CI sets CI_PROJECT_PATH)",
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
  const run: ProjectRun = {
    api,
    token,
    minAgeHours,
    laneMinAgeHours,
    fileIssue,
    mentionMembers,
    env,
    log,
    ...(fetchImpl ? { fetchImpl } : {}),
    ...(sleep ? { sleep } : {}),
    ...(random ? { random } : {}),
  };
  if (!allEnrolled) {
    // The numeric id, never `--project`: the relay names the session
    // `agency-<projectId>-<iid>-<role>`, so a path here would wake a session no
    // run ever had. A pipeline always has `CI_PROJECT_ID`; a hand run without it
    // says it cannot act instead of guessing.
    return await reportProject(run, project, (env.CI_PROJECT_ID || "").trim());
  }

  // Every project the relay wakes roles in, not only the one the job runs in:
  // a wake lost in another project (rig!282, ui!73) had nothing to find it.
  let projects: EnrolledProject[];
  try {
    projects = (await listEnrolledGitLabProjects({
      apiUrl: api,
      token,
      ...(fetchImpl ? { fetchFn: fetchImpl } : {}),
    })).filter((p) => !p.path.startsWith(`${TEST_NAMESPACE}/`));
  } catch (error) {
    logError(`ERROR: enrolled projects unreadable: ${errorMessage(error)}`);
    return 1;
  }
  const failed: string[] = [];
  for (const enrolled of projects) {
    log(`report-stalled-merges: project ${enrolled.path} (${enrolled.id})`);
    try {
      await reportProject(run, enrolled.path, enrolled.id);
    } catch (error) {
      // One unreadable project costs its own report, not the others'.
      logError(`ERROR: ${enrolled.path}: ${errorMessage(error)}`);
      failed.push(enrolled.path);
    }
  }
  log(`report-stalled-merges: projects=${projects.length} failed=${failed.length}`);
  return failed.length ? 1 : 0;
}

/** What every project's report shares: the flags, the endpoint, the seams. */
type ProjectRun = {
  api: string;
  token: string;
  minAgeHours: number;
  laneMinAgeHours: number;
  fileIssue: boolean;
  mentionMembers: boolean;
  env: Record<string, string | undefined>;
  log: (...args: unknown[]) => void;
  fetchImpl?: typeof fetch;
  sleep?: (ms: number) => Promise<void>;
  random?: () => number;
};

/**
 * One project's report, ledger and re-drive. The cap, the ledger and the
 * tracker issue are the project's own, so a busy project cannot spend
 * another's night.
 */
async function reportProject(
  {
    api,
    token,
    minAgeHours,
    laneMinAgeHours,
    fileIssue,
    mentionMembers,
    env,
    log,
    fetchImpl,
    sleep,
    random,
  }: ProjectRun,
  project: string,
  relayProject: string,
): Promise<number> {
  const retry = createReportReadRetry({
    log: (line) => log(line),
    ...(sleep ? { sleep } : {}),
    ...(random ? { random } : {}),
  });
  const client = new GitLabClient({
    apiUrl: api,
    projectId: project,
    token,
    ...(fetchImpl ? { fetchFn: fetchImpl } : {}),
    retry,
  });

  // Read the tracker first: the counts need the timestamp of the last scan that
  // wrote it, and the sink needs the same list it will compare against.
  const openIssues = await client.listOpenIssuesByLabels([STALL_LABEL]);
  const lastScan = recordedScan(openIssues[0]?.description);
  const merged = lastScan
    ? await countedSinceRead({
      label: "merged-since",
      read: () =>
        client.listMergeRequestsMergedSince({
          since: lastScan.at,
          maxPages: EVENT_PAGE_BUDGET,
        }),
      pick: (mr) => mr.merged_at ?? null,
      at: lastScan.at,
      log,
    })
    : { events: [], bounded: false, unreadable: false };
  const closed = lastScan
    ? await countedSinceRead({
      label: "closed-since",
      read: () =>
        client.listClosedMergeRequestCandidates({
          changedSince: lastScan.at,
          maxPages: EVENT_PAGE_BUDGET,
        }),
      pick: (mr) => (mr.state === "merged" ? null : (mr.closed_at ?? null)),
      at: lastScan.at,
      log,
    })
    : { events: [], bounded: false, unreadable: false };
  reportCounted(merged, "merge", log);
  reportCounted(closed, "close", log);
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
  // never ran is in an earlier state than either approval label. The whole
  // listing is kept too: it supplies the "still open, label removed" exit the
  // close decision reads.
  const { open, lanes } = await walkOpenMergeRequests(client, log);
  const now = new Date();
  const laneReport = unstartedLanes(lanes, now, laneMinAgeHours);
  log(
    `report-stalled-merges: read=${mrs.length} approved=${candidates.length} pages=${pages}` +
      ` merged-since=${countedText(merged)} closed-since=${countedText(closed)}` +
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
    scannedSet: mrs.map((mr) => mr.iid),
    open,
    read: mrs.length,
    pages,
    merged,
    closed,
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
  if (result.accounting) log(accountingLine(result.accounting));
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
