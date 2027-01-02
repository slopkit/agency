import { describe, expect, it } from "vitest";
import {
  attemptsMarker,
  type RedriveAttempt,
} from "../src/integration/stall-redrive.ts";
import { EVENT_PAGE_BUDGET, main } from "./report-stalled-merges.ts";

const PROJECT = "slopkit/agency";
const ENV = { GITLAB_TOKEN: "t", GITLAB_PROJECT: PROJECT };

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/**
 * The two records the defect was found on: merged, still carrying a status.
 *
 * `!133` merged on 11-04 with `status::deploy-approved`; `!137` merged on
 * 11-05 with `status::blocked` beside its `human::approved`. Neither is open,
 * so nothing that lists open MRs can see them.
 */
const ESCAPED = [
  { iid: 137, labels: ["human::approved", "kit::task", "status::blocked"] },
  { iid: 133, labels: ["kit::task", "status::deploy-approved"] },
];

/**
 * The tracker as the last run left it: a clean scan of no MRs (nothing stalls,
 * nothing is approved in this fixture), the same merged list, and the
 * timestamp the reads are asked about.
 */
const TRACKER = `<!-- stalls: -->\n<!-- merged-with-status: -->\n` +
  `<!-- scanned:0 at:2026-11-04T02:03:39Z -->\nold body`;

type Stub = {
  fetchImpl: typeof fetch;
  /** Requested URLs, so a case can assert what was and was not asked. */
  urls: string[];
  /** Issue writes, so a case can assert the issue was not touched. */
  issueWrites: Array<{ method: string; path: string; body: unknown }>;
};

/**
 * Rows for one event walk: one array per page.
 *
 * The shared walk ends on a short batch, so a fixture that wants a second page
 * has to answer a full first one — `fullPage` fills the hundred rows the
 * listing asks for, and the last page may stay short.
 */
type Pages = unknown[][] | "fail";

function fullPage(row: (i: number) => unknown): unknown[] {
  return Array.from({ length: 100 }, (_, i) => row(i));
}

function stubFetch(opts: {
  openIssues?: Array<{ iid: number; description: string | null }>;
  /**
   * The merged-with-status listing: merged MRs whose record changed since the
   * marker and that still carry a status label.
   */
  merged?: unknown[] | "fail";
  /** What the merge count reads (`state=merged&merged_after=`). */
  mergeEvents?: Pages;
  /** What the closure-candidate read returns (`state=closed&updated_after=`). */
  closeCandidates?: Pages;
  /** The approval-labelled listing this run calls its own scan. */
  approved?: unknown[];
  /** Tonight's plain open listing, with each merge request's labels. */
  open?: unknown[] | "fail";
}): Stub {
  const urls: string[] = [];
  const issueWrites: Stub["issueWrites"] = [];
  const serve = (answer: Pages | undefined, url: string) => {
    if (answer === "fail") return new Response("Forbidden", { status: 403 });
    const pages = answer ?? [];
    const index = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? "1");
    return json(
      pages[index - 1] ?? [],
      200,
      index < pages.length ? { "x-next-page": String(index + 1) } : {},
    );
  };
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    urls.push(`${method} ${url}`);
    // The issue listing also carries `labels=` and `state=opened`, so it is
    // matched before any merge-request listing.
    if (url.includes("/issues?")) return json(opts.openIssues ?? []);
    // Both merge reads are `state=merged`: the merge-date filter is the count,
    // the change filter is the merged-with-status list that rides beside it.
    if (url.includes("state=merged&merged_after=")) {
      return serve(opts.mergeEvents, url);
    }
    if (url.includes("state=closed&updated_after=")) {
      return serve(opts.closeCandidates, url);
    }
    if (url.includes("/merge_requests?state=merged")) {
      if (opts.merged === "fail") {
        return new Response("Forbidden", { status: 403 });
      }
      return json(opts.merged ?? []);
    }
    if (url.includes("labels=") && url.includes("state=opened")) {
      return json(opts.approved ?? []);
    }
    if (url.includes("/merge_requests?state=opened")) {
      if (opts.open === "fail") return new Response("Forbidden", { status: 403 });
      return json(opts.open ?? []);
    }
    if (method === "GET") return json([]);
    issueWrites.push({
      method,
      path: url,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    return json({ iid: 7 });
  };
  return { fetchImpl: fetchImpl as typeof fetch, urls, issueWrites };
}

function capture() {
  const lines: string[] = [];
  const log = (...args: unknown[]) => {
    lines.push(args.join(" "));
  };
  return {
    log,
    lines,
    text: () => lines.join("\n"),
  };
}

describe("report-stalled-merges — the instance it reads", () => {
  // `main` talks to the pipeline's instance, not the runner's host: a job on a
  // mirror with its own `CI_API_V4_URL` must read the project it runs in.
  it("calls the pipeline instance when CI_API_V4_URL and GITLAB_HOST disagree", async () => {
    const { log } = capture();
    const stub = stubFetch({
      merged: ESCAPED,
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const code = await main({
      args: ["--no-issue"],
      env: {
        ...ENV,
        GITLAB_HOST: "session.example",
        CI_API_V4_URL: "https://pipeline.example/api/v4",
      },
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    const first = stub.urls[0].split(" ")[1];
    expect(new URL(first).origin).toBe("https://pipeline.example");
  });

  it("reaches a foreign instance when the job sets only CI_API_V4_URL", async () => {
    const { log } = capture();
    const stub = stubFetch({
      merged: ESCAPED,
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const code = await main({
      args: ["--no-issue"],
      env: { ...ENV, CI_API_V4_URL: "https://child.example/api/v4/" },
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    const first = stub.urls[0].split(" ")[1];
    expect(new URL(first).origin).toBe("https://child.example");
  });
});

describe("report-stalled-merges — merged MRs that kept a status", () => {
  it("names the escaped records with their labels", async () => {
    const { log, text } = capture();
    const stub = stubFetch({
      merged: ESCAPED,
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const code = await main({
      args: ["--no-issue"],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain(
      "merged-with-status 137 human::approved,kit::task,status::blocked",
    );
    expect(text()).toContain(
      "merged-with-status 133 kit::task,status::deploy-approved",
    );
    // The read is "since the last scan", so it asks with that timestamp.
    expect(stub.urls.some((u) => u.includes("updated_after=2026-11-04T02%3A03%3A39Z")))
      .toBe(true);
  });

  it("skips the merged read entirely when no scan marker exists", async () => {
    // "Since the last scan" with no scan is an unbounded read this guard
    // forbids, so a first run does not attempt it.
    const { log, text } = capture();
    const stub = stubFetch({
      merged: ESCAPED,
      openIssues: [{ iid: 5, description: "no markers yet" }],
    });
    const code = await main({
      args: ["--no-issue"],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(stub.urls.some((u) => u.includes("state=merged&updated_after"))).toBe(
      false,
    );
    expect(text()).not.toContain("merged-with-status");
  });

  it("updates the tracker description and opens no comment", async () => {
    const { log, text } = capture();
    const stub = stubFetch({
      merged: ESCAPED,
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("issue: closed #5");
    // Nothing stalled, so the tracker closes; the description still records
    // the merged list, so it is not lost for the next rewrite.
    expect(stub.issueWrites).toHaveLength(1);
    const [update] = stub.issueWrites;
    expect(update?.method).toBe("PUT");
    expect(update?.path).toContain("/issues/5");
    expect(JSON.stringify(update?.body)).toContain("merged-with-status:133,137");

    expect(JSON.stringify(update?.body)).toContain("state_event");
    expect(stub.urls.some((u) => u.includes("/notes"))).toBe(false);
  });

  it("exits 0 when the merged read is refused, treating it as none", async () => {
    const { log, text } = capture();
    const stub = stubFetch({
      merged: "fail",
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const code = await main({
      args: ["--no-issue"],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("merged-with-status unreadable");
    expect(text()).toContain("treating as none");
  });

  it("exits non-zero without a token, before reading anything", async () => {
    const { log } = capture();
    const stub = stubFetch({ merged: ESCAPED });
    const code = await main({
      args: [],
      env: { GITLAB_PROJECT: PROJECT },
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(1);
    expect(stub.urls).toEqual([]);
  });
});

describe("report-stalled-merges — the counts are events, not records", () => {
  /**
   * The tracker as the 2026-12-09 02:03 run found it: one approval-labelled MR
   * read, and the marker of the run before.
   */
  const SCANNED_ONE = `<!-- stalls: -->\n<!-- merged-with-status: -->\n` +
    `<!-- scanned:1 at:2026-12-08T02:04:08.246Z -->\nold body`;

  /** The one open merge request this run reads, approved and mergeable. */
  const APPROVED_ONE = [
    {
      iid: 272,
      labels: ["kit::task", "status::deploy-approved"],
      detailed_merge_status: "mergeable",
    },
  ];

  it("counts no merge for records whose descriptions changed inside the window", async () => {
    // Tonight, replayed: !265, !248, !245 and !168 merged in November and had
    // their descriptions rewritten on 12-08, which is what the old
    // `updated_after` count read as four merges.
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: SCANNED_ONE }],
      approved: APPROVED_ONE,
      mergeEvents: [[
        { iid: 265, state: "merged", merged_at: "2026-11-28T13:50:18Z" },
        { iid: 248, state: "merged", merged_at: "2026-11-23T22:13:16Z" },
        { iid: 245, state: "merged", merged_at: "2026-11-22T17:17:52Z" },
        { iid: 168, state: "merged", merged_at: "2026-11-10T11:42:15Z" },
      ]],
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("merged-since=0");
    expect(text()).not.toContain("merge-event");
    // The tracker no longer tells a story no merge supports, and a scan of one
    // still covers the scan of one before it, so it closes.
    expect(text()).toContain("issue: closed #6");
    const body = JSON.stringify(stub.issueWrites[0]?.body);
    expect(body).toContain("merged:0 closed:0");
    expect(body).toContain("Since the last scan: 0 merged, 0 closed.");
    expect(body).not.toContain("merged:4");
    // The four one-row reads and the state subtraction are gone, not unused.
    expect(stub.urls.some((u) => u.includes("per_page=1&page=1"))).toBe(false);
    expect(stub.urls.some((u) => u.includes("state=all"))).toBe(false);
    expect(stub.urls.some((u) => u.includes("state=locked"))).toBe(false);
  });

  it("counts and names a merge that happened inside the window", async () => {
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: SCANNED_ONE }],
      mergeEvents: [[
        { iid: 290, state: "merged", merged_at: "2026-12-09T01:12:44.311Z" },
      ]],
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("merged-since=1");
    expect(text()).toContain("merge-event !290 2026-12-09T01:12:44.311Z");
    // One merge against a scan of one closes nothing it cannot account for, and
    // the description carries both the tally and the merge request behind it.
    expect(text()).toContain("issue: closed #6");
    const body = JSON.stringify(stub.issueWrites[0]?.body);
    expect(body).toContain("merged:1 closed:0");
    expect(body).toContain(
      "<!-- counted:merged:290@2026-12-09T01:12:44.311Z -->",
    );
    expect(body).toContain(
      "Merged inside the window: !290 at 2026-12-09T01:12:44.311Z.",
    );
  });

  it("counts an event exactly at the marker and not one a millisecond before", async () => {
    // GitLab answers `…08.246Z` while a marker may be `…08Z`, and `…08.246Z`
    // sorts *before* `…08Z` as a string. A string compare would drop the merge
    // that happened exactly on the boundary.
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: SCANNED_ONE }],
      mergeEvents: [[
        { iid: 300, state: "merged", merged_at: "2026-12-08T02:04:08.246Z" },
        { iid: 301, state: "merged", merged_at: "2026-12-08T02:04:08.245Z" },
      ]],
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("merged-since=1");
    expect(text()).toContain("merge-event !300 2026-12-08T02:04:08.246Z");
    expect(text()).not.toContain("!301");
  });

  /** A tracker whose description records the approval-labelled set it read. */
  function SET_TRACKER(iids: readonly number[]): string {
    return `<!-- stalls: -->\n<!-- lanes: -->\n<!-- attempts: -->\n` +
      `<!-- merged-with-status: -->\n<!-- counted: -->\n` +
      `<!-- scanned-set:${iids.join(",")} -->\n` +
      `<!-- scanned:${iids.length} at:2026-12-12T02:03:52.361Z -->\nold body`;
  }

  it("keeps the tracker open and names an unexplained recorded iid in the trace", async () => {
    // Recorded {272, 283}; tonight's read is empty and only 272 has a merge
    // event. 283 is unaccounted for, so the tracker stays open and the trace
    // names the exits and the unexplained iid without opening the issue.
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: SET_TRACKER([272, 283]) }],
      mergeEvents: [[
        { iid: 272, state: "merged", merged_at: "2026-12-12T06:51:44Z" },
      ]],
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("issue: kept-open #6");
    expect(text()).toContain("!283");
    expect(text()).toContain(
      "close-accounting: recorded=272,283 exits=272:merged unexplained=283",
    );
    expect(stub.issueWrites).toHaveLength(0);
  });

  it("records the approval-labelled read including a merge request with no work label", async () => {
    // The set is the population `scanned` counts, before the work-label
    // filter: an approval-labelled MR without a `kit::*` label is still in the
    // record even though it can never be a stall candidate.
    const { log, text } = capture();
    const legacy = `<!-- stalls: -->\n<!-- lanes: -->\n<!-- attempts: -->\n` +
      `<!-- merged-with-status: -->\n<!-- counted: -->\n` +
      `<!-- scanned:0 at:2026-12-12T02:03:52.361Z -->\nold body`;
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: legacy }],
      approved: [{ iid: 272, labels: ["status::approved"] }],
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("read=1 approved=0");
    expect(text()).toContain("issue: closed #6");
    expect(JSON.stringify(stub.issueWrites[0]?.body)).toContain(
      "<!-- scanned-set:272 -->",
    );
    expect(stub.issueWrites[0]?.body).toMatchObject({ state_event: "close" });
  });

  it("fails the report without an issue write when the open listing cannot be read", async () => {
    // The open listing is an input to the close decision now: a failed read
    // must fail the run before anything is written, leaving the marker where
    // it was.
    const { log } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: SET_TRACKER([272]) }],
      open: "fail",
    });
    await expect(
      main({ args: [], env: ENV, fetchImpl: stub.fetchImpl, log }),
    ).rejects.toThrow(/403/);
    expect(stub.issueWrites).toHaveLength(0);
  });

  it("keeps the tracker open when a recorded iid is touched only by an unreadable merge read", async () => {
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: SET_TRACKER([272]) }],
      mergeEvents: "fail",
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("merged-since=?");
    expect(text()).toContain("issue: kept-open #6");
    expect(text()).toContain("unexplained=272");
    expect(stub.issueWrites).toHaveLength(0);
  });

  it("closes on an open merge request whose approval label was removed", async () => {
    // 272 left the approval read because a reviewer stripped its approval
    // label, but the open listing still holds the same work: that is the third
    // exit, and it costs no extra read.
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: SET_TRACKER([272]) }],
      open: [{ iid: 272, labels: ["status::changes-requested"] }],
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain(
      "close-accounting: recorded=272 exits=272:open-unlabelled unexplained=-",
    );
    expect(text()).toContain("issue: closed #6");
    expect(stub.issueWrites).toHaveLength(1);
    expect(stub.issueWrites[0]?.body).toMatchObject({ state_event: "close" });
  });

  it("counts a closure by its close time and names it", async () => {
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: SCANNED_ONE }],
      closeCandidates: [[
        { iid: 410, state: "closed", closed_at: "2026-12-09T09:00:00Z" },
      ]],
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("closed-since=1");
    expect(text()).toContain("close-event !410 2026-12-09T09:00:00Z");
    const body = JSON.stringify(stub.issueWrites[0]?.body);
    expect(body).toContain("<!-- counted:closed:410@2026-12-09T09:00:00Z -->");
    expect(body).toContain(
      "Closed inside the window: !410 at 2026-12-09T09:00:00Z.",
    );
  });

  it("counts no closure for an old record that changed, or a merge a host also closes", async () => {
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: SCANNED_ONE }],
      closeCandidates: [[
        // A closed record whose description changed inside the window: the old
        // arithmetic counted this as a fresh closure.
        { iid: 400, state: "closed", closed_at: "2026-11-20T10:00:00Z" },
        // A host whose `closed` state also answers merges must not let one
        // merge be subtracted twice.
        {
          iid: 401,
          state: "merged",
          closed_at: "2026-12-09T03:00:00Z",
          merged_at: "2026-12-09T03:00:00Z",
        },
        // A closed record with no close time is not an event this run counts.
        { iid: 402, state: "closed", closed_at: null },
      ]],
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("closed-since=0");
    expect(text()).not.toContain("close-event");
    expect(text()).not.toContain("!400");
    expect(text()).not.toContain("!401");
    expect(text()).not.toContain("!402");
  });

  it("calls a count read that stopped at its page budget a lower bound", async () => {
    // The host has an eleventh page waiting when the walk's tenth ends: the
    // bound stopped it with rows behind it, so the number is a floor, not a
    // tally.
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: SCANNED_ONE }],
      mergeEvents: Array.from({ length: EVENT_PAGE_BUDGET + 1 }, (_, page) =>
        fullPage((i) => ({
          iid: (page + 1) * 1000 + i,
          state: "merged",
          merged_at: "2026-12-09T01:00:00Z",
        }))
      ),
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("merged-since=1000+");
    expect(text()).toContain(
      `merge-event read stopped at its ${EVENT_PAGE_BUDGET}-page budget`,
    );
    // A thousand names would bury the trace; the count is printed beside them.
    expect(text()).toContain("!1019");
    expect(text()).not.toContain("!1020");
    expect(text()).toContain("merge-event and 980 more not named");
    // A lower bound can only raise the floor and keep the tracker open.
    expect(text()).toContain("kept-open #6");
    expect(stub.issueWrites).toHaveLength(0);
  });

  it("subtracts nothing from a read it could not make, and says so", async () => {
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 6, description: SCANNED_ONE }],
      mergeEvents: "fail",
      closeCandidates: "fail",
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("merged-since unreadable");
    expect(text()).toContain("closed-since unreadable");
    expect(text()).toContain("accounting for none");
    // The summary says "could not tell", not "none merged": the zero this
    // subtracts would otherwise read as a quiet night.
    expect(text()).toContain("merged-since=?");
    expect(text()).toContain("closed-since=?");
  });
});

/** An ISO time `hours` ago, so a fixture's age does not depend on the run date. */
function hoursAgo(hours: number): string {
  return new Date(Date.now() - hours * 3_600_000).toISOString();
}

type LaneStubOpts = {
  /** The plain open listing the lane question reads. */
  open?: Array<{ iid: number; labels: string[] }>;
  /** Label events per MR; `"fail"` refuses the read. */
  events?: Record<number, unknown[] | "fail">;
  /** Notes per MR, one array per page answered; `"fail"` refuses the read. */
  notes?: Record<number, unknown[][] | "fail">;
  /**
   * Pipelines per MR, in the order the host answers them.
   *
   * A list the host did not sort must still yield the newest, so a case can put
   * an older failure after a newer success.
   */
  pipelines?: Record<number, Array<{ id?: number; status: string }>>;
  /** The approval-labelled listing, when a case needs both questions. */
  approved?: Array<{
    iid: number;
    labels: string[];
    detailed_merge_status?: string;
    has_conflicts?: boolean;
  }>;
  openIssues?: Array<{ iid: number; description: string | null }>;
  /**
   * What the relay answers to a re-drive request. Omitted means it accepted
   * one; `"throw"` is a relay that never answered.
   */
  relay?: { status: number; body: unknown } | "throw";
  /** The description write fails, after the relay already accepted a wake. */
  issueWriteFails?: boolean;
};

/**
 * A GitLab that answers the lane question's three reads: the open listing, the
 * label events, and one page-at-a-time note thread.
 */
function laneFetch(opts: LaneStubOpts) {
  const urls: string[] = [];
  const issueWrites: Array<{ method: string; path: string; body: unknown }> = [];
  const redrives: Array<{ url: string; body: unknown }> = [];
  const noteReads: number[] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    urls.push(`${method} ${url}`);
    if (url.includes("/api/redrive")) {
      redrives.push({
        url,
        body: init?.body ? JSON.parse(String(init.body)) : null,
      });
      if (opts.relay === "throw") throw new Error("connect ECONNREFUSED");
      const answer = opts.relay ?? {
        status: 200,
        body: { outcome: "sent", session: "agency-102-244-developer" },
      };
      return json(answer.body, answer.status);
    }
    const events = /\/merge_requests\/(\d+)\/resource_label_events/.exec(url);
    if (events) {
      const answer = opts.events?.[Number(events[1])] ?? [];
      if (answer === "fail") return new Response("Forbidden", { status: 403 });
      return json(answer);
    }
    const pipelines = /\/merge_requests\/(\d+)\/pipelines/.exec(url);
    if (pipelines) {
      return json(opts.pipelines?.[Number(pipelines[1])] ?? []);
    }
    const notes = /\/merge_requests\/(\d+)\/notes\?sort=desc/.exec(url);
    if (notes) {
      noteReads.push(Number(notes[1]));
      const answer = opts.notes?.[Number(notes[1])] ?? [];
      if (answer === "fail") return new Response("Forbidden", { status: 403 });
      const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? "1");
      const items = answer[page - 1] ?? [];
      return json(
        items,
        200,
        page < answer.length ? { "x-next-page": String(page + 1) } : {},
      );
    }
    if (url.includes("/issues?")) return json(opts.openIssues ?? []);
    if (url.includes("labels=") && url.includes("state=opened")) {
      return json(opts.approved ?? []);
    }
    if (url.includes("/merge_requests?state=merged")) return json([]);
    if (url.includes("/merge_requests?state=opened")) return json(opts.open ?? []);
    if (method === "GET") return json([]);
    issueWrites.push({
      method,
      path: url,
      body: init?.body ? JSON.parse(String(init.body)) : null,
    });
    if (opts.issueWriteFails) {
      return new Response("Forbidden", { status: 403 });
    }
    return json({ iid: 7 });
  };
  return {
    fetchImpl: fetchImpl as typeof fetch,
    urls,
    issueWrites,
    redrives,
    noteReads,
  };
}

/** `!229`'s shape: ready for review for eighteen hours, nobody ran. */
const NOTED_229 = [
  {
    id: 2,
    system: false,
    created_at: "",
    author: { username: "bot-developer" },
    body: "Dispatch to developer failed: trigger failed status=503",
  },
];

describe("report-stalled-merges — the lane that never started", () => {
  function candidate229(notes: unknown[][] = [[]]) {
    const at = hoursAgo(18.5);
    return {
      open: [{ iid: 229, labels: ["kit::refactor", "status::ready-for-review"] }],
      events: {
        // The wire shape GitLab sends: the label is an object, not a name.
        229: [
          {
            action: "add",
            label: { name: "status::ready" },
            created_at: hoursAgo(40),
            user: { username: "bot-planner" },
          },
          {
            action: "add",
            label: { name: "status::ready-for-review" },
            created_at: at,
            user: { username: "bot-developer" },
          },
        ],
      },
      notes: { 229: notes },
    };
  }

  it("names !229 with its label, its role and its age", async () => {
    const { log, text } = capture();
    const stub = laneFetch(candidate229([[{ ...NOTED_229[0], created_at: hoursAgo(17) }]]));
    const code = await main({
      args: ["--no-issue"],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("lanes=1 lane-findings=1 lane-unjudged=0");
    expect(text()).toContain(
      "lane !229 status::ready-for-review reviewer 18h",
    );
    expect(text()).toContain(
      "1 work merge request(s) with a status role that never ran",
    );
  });

  it("files it in the ledger beside the approval question", async () => {
    const { log, text } = capture();
    const stub = laneFetch({
      ...candidate229([[{ ...NOTED_229[0], created_at: hoursAgo(17) }]]),
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const code = await main({ args: [], env: ENV, fetchImpl: stub.fetchImpl, log });
    expect(code).toBe(0);
    expect(text()).toContain("issue: commented #5");
    const note = stub.issueWrites.find((w) => w.method === "POST");
    expect(JSON.stringify(note?.body)).toContain("!229");
    const update = stub.issueWrites.find((w) => w.method === "PUT");
    expect(JSON.stringify(update?.body)).toContain("<!-- lanes:229:");
    expect(JSON.stringify(update?.body)).toContain("Waiting on a role that never ran:");
  });

  it("does not name a role that posted a report note after the clock", async () => {
    const { log, text } = capture();
    const stub = laneFetch(
      candidate229([[
        {
          id: 3,
          system: false,
          created_at: hoursAgo(17),
          author: { username: "bot-reviewer" },
          body: "Reviewed the diff.",
        },
      ]]),
    );
    const code = await main({
      args: ["--no-issue"],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("lanes=1 lane-findings=0 lane-unjudged=0");
    expect(text()).toContain("0 work merge request(s) with a status role that never ran");
  });

  it("counts an unreadable label history as unjudged and exits 0", async () => {
    const { log, text } = capture();
    const stub = laneFetch({
      open: [{ iid: 229, labels: ["kit::refactor", "status::ready-for-review"] }],
      events: { 229: "fail" },
    });
    const code = await main({
      args: ["--no-issue"],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("!229: label events unreadable");
    expect(text()).toContain("lane-findings=0 lane-unjudged=1");
  });

  it("counts an unreadable note thread as unjudged and exits 0", async () => {
    const { log, text } = capture();
    const stub = laneFetch({
      ...candidate229(),
      notes: { 229: "fail" },
    });
    const code = await main({
      args: ["--no-issue"],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("!229: notes unreadable");
    expect(text()).toContain("lane-unjudged=1");
  });

  it("keeps an open tracker open when a candidate could not be judged, and writes the set", async () => {
    const { log, text } = capture();
    const stub = laneFetch({
      open: [{ iid: 229, labels: ["kit::refactor", "status::ready-for-review"] }],
      events: { 229: "fail" },
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const code = await main({ args: [], env: ENV, fetchImpl: stub.fetchImpl, log });
    expect(code).toBe(0);
    expect(text()).toContain("issue: kept-open #5");
    expect(text()).toContain("1 lane candidate(s) unjudged");
    // The accounting completed, so the description advances with tonight's set
    // and no comment: a partial pass is not news for the thread.
    expect(stub.issueWrites).toHaveLength(1);
    const update = stub.issueWrites[0];
    expect(update?.method).toBe("PUT");
    expect(update?.body).not.toHaveProperty("state_event");
    expect(JSON.stringify(update?.body)).toContain("<!-- scanned-set: -->");
  });

  it("leaves a spec waiting on a person, a question and a blocked line alone", async () => {
    // The spec is a candidate — its labels are a work kind and a status — but
    // the label rule names no role for it, so it is judged and not a finding.
    // The question and the blocked line are not candidates at all.
    const { log, text } = capture();
    const stub = laneFetch({
      open: [
        { iid: 100, labels: ["kit::spec", "status::ready"] },
        { iid: 101, labels: ["kit::task", "status::approved", "human::question"] },
        { iid: 102, labels: ["kit::task", "status::blocked"] },
      ],
    });
    const code = await main({
      args: ["--no-issue"],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("lanes=1 lane-findings=0 lane-unjudged=0");
    expect(text()).not.toContain("lane !");
  });

  it("keeps the two horizons apart", async () => {
    const { log, text } = capture();
    // An approved MR eighteen hours old is under the lane flag and over the
    // approval default; the lane flag must not pull it into the approval list,
    // and the approval flag must not suppress the lane.
    const stub = laneFetch({
      ...candidate229([[{ ...NOTED_229[0], created_at: hoursAgo(17) }]]),
      approved: [
        {
          iid: 50,
          labels: ["kit::task", "status::approved"],
          detailed_merge_status: "conflict",
          has_conflicts: false,
        },
      ],
      events: {
        ...candidate229().events,
        50: [
          {
            action: "add",
            label: { name: "status::approved" },
            created_at: hoursAgo(18),
            user: { username: "bot-tester" },
          },
        ],
      },
    });
    const code = await main({
      args: ["--no-issue", "--min-age-hours", "24", "--lane-min-age-hours", "0"],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("lane !229");
    expect(text()).not.toContain("stalled !50");
  });

  it("reads the thread newest first and stops once it reaches the clock", async () => {
    const { log, text } = capture();
    // Three pages of a long thread; the second is the one that crosses the
    // clock, so the third is never asked for — and the reviewer's report note in
    // the first is what answers the question.
    const newer = (from: number, count: number) =>
      Array.from({ length: count }, (_, i) => ({
        id: from + i,
        system: false,
        created_at: hoursAgo(17),
        author: { username: "bot-developer" },
        body: "still working",
      }));
    const report = {
      id: 9,
      system: false,
      created_at: hoursAgo(17),
      author: { username: "bot-reviewer" },
      body: "Reviewed the diff.",
    };
    const crossed = {
      id: 500,
      system: false,
      created_at: hoursAgo(40),
      author: { username: "bot-developer" },
      body: "old",
    };
    const stub = laneFetch(
      candidate229([
        [report, ...newer(10, 99)],
        [...newer(200, 99), crossed],
        newer(400, 100),
      ]),
    );
    const code = await main({
      args: ["--no-issue"],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("lane-findings=0");
    expect(stub.noteReads).toEqual([229, 229]);
  });

  it("walks to the end of a thread whose notes are all newer than the clock", async () => {
    const { log, text } = capture();
    // Every note is after the label, so the answer is "no report note from the
    // reviewer" and the read must actually reach the end of the thread to say
    // so: three pages, three requests.
    const page = (from: number) =>
      Array.from({ length: 100 }, (_, i) => ({
        id: from + i,
        system: false,
        created_at: hoursAgo(17),
        author: { username: "bot-developer" },
        body: "still working",
      }));
    const stub = laneFetch(candidate229([page(1), page(101), page(201)]));
    const code = await main({
      args: ["--no-issue"],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("lane-findings=1");
    expect(stub.noteReads).toEqual([229, 229, 229]);
  });
});

describe("report-stalled-merges — the nightly re-drive", () => {
  /** The group's hook URL, the value the job already carries. */
  const RELAY_ENV = {
    ...ENV,
    KIT_WEBHOOK_URL: "https://relay.example/hooks/gitlab",
    KIT_WEBHOOK_TOKEN: "hook-token",
    CI_PROJECT_ID: "102",
  };

  /** `!244`'s shape: finished branch, status never moved, nobody ran. */
  function candidate244(clockAt: string = hoursAgo(71)) {
    return {
      open: [{ iid: 244, labels: ["kit::task", "status::ready"] }],
      events: {
        244: [
          {
            action: "add",
            label: { name: "status::ready" },
            created_at: clockAt,
            user: { username: "bot-planner" },
          },
        ],
      },
      notes: { 244: [[]] },
    };
  }

  function tonight(): string {
    return new Date().toISOString().slice(0, 10);
  }

  /** The tracker with the same findings and tonight's ledger. */
  function ledger(
    attempts: RedriveAttempt[],
    lanes = "244:status::ready:developer:71",
  ): string {
    return `<!-- stalls: -->\n<!-- lanes:${lanes} -->\n` +
      `${attemptsMarker(attempts)}\n<!-- merged-with-status: -->\nold body`;
  }

  function attempt(
    overrides: Partial<RedriveAttempt> = {},
  ): RedriveAttempt {
    return {
      iid: 244,
      role: "developer",
      statusLabel: "status::ready",
      clockAt: "2026-01-01T00:00:00.000Z",
      night: "2026-01-02",
      outcome: "sent",
      ...overrides,
    };
  }

  it("drives one finding and records the night, the clock and the outcome", async () => {
    const { log, text } = capture();
    const stub = laneFetch({
      ...candidate244(),
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(stub.redrives).toHaveLength(1);
    expect(stub.redrives[0]?.url).toBe("https://relay.example/api/redrive");
    expect(stub.redrives[0]?.body).toEqual({
      // The numeric id, not `--project`: the relay names sessions by it.
      projectId: "102",
      mrIid: 244,
      role: "developer",
    });
    expect(text()).toContain("redrive !244 status::ready developer sent");
    expect(text()).toContain("redrive: driven=1 skipped=0 escalated=0 deferred=0");
    const update = stub.issueWrites.find((w) => w.method === "PUT");
    const body = JSON.stringify(update?.body);
    expect(body).toContain("<!-- attempts:244,developer,status::ready,");
    expect(body).toContain(`,${tonight()},sent`);
  });

  it("names a person instead of driving the same clock a second night", async () => {
    const { log, text } = capture();
    const clockAt = hoursAgo(71);
    const stub = laneFetch({
      ...candidate244(clockAt),
      openIssues: [
        {
          iid: 5,
          description: ledger([attempt({ clockAt, night: "2026-01-02" })]),
        },
      ],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(stub.redrives).toEqual([]);
    expect(text()).toContain(
      "redrive !244 status::ready developer escalated: attempted 2026-01-02, needs a person",
    );
    expect(text()).toContain("escalated=1 deferred=0 refused=0");
    const update = stub.issueWrites.find((w) => w.method === "PUT");
    expect(JSON.stringify(update?.body)).toContain(`,${tonight()},escalated`);
    // An escalation is a ledger line, never a comment on the thread.
    expect(stub.issueWrites.some((w) => w.method === "POST" && w.path.includes("/notes")))
      .toBe(false);
  });

  it("drives nothing on a second run the same night", async () => {
    const { log, text } = capture();
    const clockAt = hoursAgo(71);
    const stub = laneFetch({
      ...candidate244(clockAt),
      openIssues: [
        {
          iid: 5,
          description: ledger([attempt({ clockAt, night: tonight() })]),
        },
      ],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(stub.redrives).toEqual([]);
    expect(text()).toContain("redrive !244 status::ready developer already attempted tonight");
    expect(text()).toContain("driven=0");
  });

  it("drives a new key once the role moved the status clock", async () => {
    const { log, text } = capture();
    const clockAt = hoursAgo(20);
    const stub = laneFetch({
      ...candidate244(clockAt),
      openIssues: [
        {
          iid: 5,
          description: ledger([
            attempt({ clockAt: hoursAgo(60), night: "2026-01-02" }),
          ]),
        },
      ],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(stub.redrives).toHaveLength(1);
    expect(text()).toContain("sent");
    expect(text()).not.toContain("escalated:");
  });

  it("records a refusal and tries again the next night", async () => {
    const { log, text } = capture();
    const clockAt = hoursAgo(71);
    const stub = laneFetch({
      ...candidate244(clockAt),
      openIssues: [{ iid: 5, description: ledger([]) }],
      relay: {
        status: 409,
        body: { outcome: "refused", reason: "a person holds this merge request" },
      },
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain(
      "redrive !244 status::ready developer refused: a person holds this merge request",
    );
    expect(text()).toContain("refused=1");
    const update = stub.issueWrites.find((w) => w.method === "PUT");
    expect(JSON.stringify(update?.body)).toContain(",refused,a person holds this merge request");

    // A refusal burns no escalation: the next night drives it again.
    const next = laneFetch({
      ...candidate244(clockAt),
      openIssues: [
        {
          iid: 5,
          description: ledger([
            attempt({
              clockAt,
              night: "2026-01-02",
              outcome: "refused",
              reason: "a person holds this merge request",
            }),
          ]),
        },
      ],
    });
    const second = capture();
    const code2 = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: next.fetchImpl,
      log: second.log,
    });
    expect(code2).toBe(0);
    expect(next.redrives).toHaveLength(1);
    expect(second.text()).not.toContain("escalated:");
  });

  it("records a live-session skip as no attempt, so tomorrow drives it", async () => {
    const { log, text } = capture();
    const clockAt = hoursAgo(71);
    const stub = laneFetch({
      ...candidate244(clockAt),
      openIssues: [{ iid: 5, description: ledger([]) }],
      relay: {
        status: 200,
        body: { outcome: "skipped", reason: "session running" },
      },
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("redrive !244 status::ready developer skipped: session running");
    expect(text()).toContain("skipped=1");
    const update = stub.issueWrites.find((w) => w.method === "PUT");
    expect(JSON.stringify(update?.body)).toContain(",skipped,session running");

    const next = laneFetch({
      ...candidate244(clockAt),
      openIssues: [
        {
          iid: 5,
          description: ledger([
            attempt({
              clockAt,
              night: "2026-01-02",
              outcome: "skipped",
              reason: "session running",
            }),
          ]),
        },
      ],
    });
    const second = capture();
    await main({ args: [], env: RELAY_ENV, fetchImpl: next.fetchImpl, log: second.log });
    expect(next.redrives).toHaveLength(1);
  });

  it("ends the night on a relay that never answers, and files the ledger", async () => {
    const { log, text } = capture();
    const stub = laneFetch({
      ...candidate244(),
      openIssues: [{ iid: 5, description: ledger([]) }],
      relay: "throw",
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("refused: relay unreachable");
    expect(text()).toContain("refused=1");
    const update = stub.issueWrites.find((w) => w.method === "PUT");
    expect(JSON.stringify(update?.body)).toContain(",refused,relay unreachable");
  });

  it("drives the cap and names the rest as deferred", async () => {
    const { log, text } = capture();
    const at = hoursAgo(50);
    const stub = laneFetch({
      open: [1, 2, 3, 4].map((n) => ({
        iid: 300 + n,
        labels: ["kit::task", "status::ready"],
      })),
      events: Object.fromEntries(
        [1, 2, 3, 4].map((n) => [
          300 + n,
          [{
            action: "add",
            label: { name: "status::ready" },
            created_at: at,
            user: { username: "bot-planner" },
          }],
        ]),
      ),
      notes: Object.fromEntries([1, 2, 3, 4].map((n) => [300 + n, [[]]])),
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(stub.redrives.map((r) => (r.body as { mrIid: number }).mrIid))
      .toEqual([301, 302, 303]);
    expect(text()).toContain("redrive !304 status::ready developer deferred: cap of 3 reached");
    expect(text()).toContain("driven=3");
    expect(text()).toContain("deferred=1");
  });

  it("says it cannot act when the relay URL or token is missing", async () => {
    for (
      const env of [
        // URL, token, hook path, and the numeric project id the session name
        // is built from: each missing one is a night that cannot act.
        { ...ENV, KIT_WEBHOOK_TOKEN: "hook-token", CI_PROJECT_ID: "102" },
        {
          ...ENV,
          KIT_WEBHOOK_URL: "https://relay.example/hooks/gitlab",
          CI_PROJECT_ID: "102",
        },
        {
          ...ENV,
          KIT_WEBHOOK_URL: "https://relay.example",
          KIT_WEBHOOK_TOKEN: "t",
          CI_PROJECT_ID: "102",
        },
        {
          ...ENV,
          KIT_WEBHOOK_URL: "https://relay.example/hooks/gitlab",
          KIT_WEBHOOK_TOKEN: "t",
        },
      ]
    ) {
      const { log, text } = capture();
      const stub = laneFetch({
        ...candidate244(),
        openIssues: [{ iid: 5, description: TRACKER }],
      });
      const code = await main({ args: [], env, fetchImpl: stub.fetchImpl, log });
      expect(code).toBe(0);
      expect(stub.redrives).toEqual([]);
      expect(text()).toContain("redrive: cannot act");
      expect(text()).toContain("driven=0");
      const update = stub.issueWrites.find((w) => w.method === "PUT");
      expect(JSON.stringify(update?.body)).toContain("cannot act");
    }
  });

  it("does not act on a print-only run", async () => {
    const { log, text } = capture();
    const stub = laneFetch(candidate244());
    const code = await main({
      args: ["--no-issue"],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(stub.redrives).toEqual([]);
    expect(text()).toContain("redrive: not run (--no-issue)");
  });

  it("leaves a merge request a person holds alone", async () => {
    const { log, text } = capture();
    const stub = laneFetch({
      open: [{
        iid: 244,
        labels: ["kit::task", "status::ready", "human::question"],
      }],
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(stub.redrives).toEqual([]);
    expect(text()).not.toContain("redrive !244");
  });

  /** `!246`'s shape: docs, approved, conflicted, and a failed head pipeline. */
  function approved246(overrides: {
    labels?: string[];
    detailed?: string;
    conflicts?: boolean;
    draft?: boolean;
  } = {}) {
    return {
      iid: 246,
      labels: overrides.labels ?? ["kit::docs", "status::approved"],
      detailed_merge_status: overrides.detailed ?? "conflict",
      has_conflicts: overrides.conflicts ?? true,
      ...(overrides.draft ? { draft: true } : {}),
    };
  }

  /** The approval clock on the wire, as GitLab sends a label event. */
  function approvalAdd(clockAt: string) {
    return {
      action: "add",
      label: { name: "status::approved" },
      created_at: clockAt,
      user: { username: "bot-tester" },
    };
  }

  it("drives a stalled approval once and records its key", async () => {
    const { log, text } = capture();
    const clockAt = hoursAgo(176);
    const stub = laneFetch({
      open: [],
      approved: [approved246()],
      events: { 246: [approvalAdd(clockAt)] },
      // An older failed pipeline beside the conflict: the line names the
      // refusal a repair of CI would not clear.
      pipelines: { 246: [{ id: 18429, status: "failed" }] },
      openIssues: [{ iid: 6, description: TRACKER }],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("stalled !246 status::approved conflict");
    // The role the labels name is the one the relay re-checks, so it accepts.
    expect(stub.redrives).toHaveLength(1);
    expect(stub.redrives[0]?.body).toEqual({
      projectId: "102",
      mrIid: 246,
      role: "documenter",
    });
    expect(text()).toContain("redrive !246 status::approved documenter sent");
    expect(text()).toContain("redrive: driven=1 skipped=0 escalated=0");
    const update = stub.issueWrites.find((w) => w.method === "PUT");
    const body = JSON.stringify(update?.body);
    expect(body).toContain("<!-- attempts:246,documenter,status::approved,");
    expect(body).toContain(`,${tonight()},sent`);
  });

  it("names a person the next night on the same approval clock", async () => {
    const { log, text } = capture();
    const clockAt = hoursAgo(176);
    const stub = laneFetch({
      open: [],
      approved: [approved246()],
      events: { 246: [approvalAdd(clockAt)] },
      pipelines: { 246: [{ id: 18429, status: "failed" }] },
      openIssues: [{
        iid: 6,
        description: ledger([
          attempt({
            iid: 246,
            role: "documenter",
            statusLabel: "status::approved",
            clockAt,
            night: "2026-01-02",
            outcome: "sent",
          }),
        ]),
      }],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(stub.redrives).toEqual([]);
    expect(text()).toContain(
      "redrive !246 status::approved documenter escalated: attempted 2026-01-02, needs a person",
    );
    const update = stub.issueWrites.find((w) => w.method === "PUT");
    expect(JSON.stringify(update?.body)).toContain(`,${tonight()},escalated`);
  });

  it("drives a new key when the approval clock moved", async () => {
    const { log } = capture();
    const clockAt = hoursAgo(48);
    const stub = laneFetch({
      open: [],
      approved: [approved246()],
      events: { 246: [approvalAdd(clockAt)] },
      openIssues: [{
        iid: 6,
        description: ledger([
          attempt({
            iid: 246,
            role: "documenter",
            statusLabel: "status::approved",
            clockAt: hoursAgo(176),
            night: "2026-01-02",
            outcome: "sent",
          }),
        ]),
      }],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(stub.redrives).toHaveLength(1);
  });

  it("sends one request when both questions find the same waiting period", async () => {
    const { log, text } = capture();
    const clockAt = hoursAgo(176);
    const stub = laneFetch({
      // The lane question sees the same approved MR: `kit::docs` + a status,
      // and the documenter wrote nothing since the clock.
      open: [{ iid: 246, labels: ["kit::docs", "status::approved"] }],
      notes: { 246: [[]] },
      approved: [approved246()],
      events: { 246: [approvalAdd(clockAt)] },
      openIssues: [{ iid: 6, description: TRACKER }],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("lane !246 status::approved documenter");
    expect(stub.redrives).toHaveLength(1);
    expect(text()).toContain("driven=1");
    const update = stub.issueWrites.find((w) => w.method === "PUT");
    const attempts = /<!-- attempts:(.*?) -->/.exec(JSON.stringify(update?.body));
    const entries = (attempts?.[1] ?? "").split(";").filter((e) => e.trim());
    expect(entries).toHaveLength(1);
  });

  it("spends the cap on the oldest waiting periods across both questions", async () => {
    const { log, text } = capture();
    const young = hoursAgo(13);
    const stub = laneFetch({
      open: [1, 2, 3].map((n) => ({
        iid: 300 + n,
        labels: ["kit::task", "status::ready"],
      })),
      events: {
        ...Object.fromEntries(
          [1, 2, 3].map((n) => [
            300 + n,
            [{
              action: "add",
              label: { name: "status::ready" },
              created_at: young,
              user: { username: "bot-planner" },
            }],
          ]),
        ),
        246: [approvalAdd(hoursAgo(176))],
      },
      notes: Object.fromEntries([1, 2, 3].map((n) => [300 + n, [[]]])),
      approved: [approved246()],
      openIssues: [{ iid: 6, description: TRACKER }],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    // The week-old approval is not deferred behind three young lanes.
    expect(stub.redrives.map((r) => (r.body as { mrIid: number }).mrIid))
      .toEqual([246, 301, 302]);
    expect(text()).toContain("redrive !303 status::ready developer deferred");
    expect(text()).toContain("deferred=1");
  });

  it("names a stall it will not drive without a request", async () => {
    const cases: Array<{
      why: string;
      approved: ReturnType<typeof approved246>;
      events?: Record<number, unknown[] | "fail">;
    }> = [
      {
        why: "a person holds it",
        approved: approved246({
          labels: ["kit::docs", "status::approved", "human::question"],
        }),
      },
      {
        why: "it is a draft",
        approved: approved246({ draft: true }),
      },
      {
        why: "the approval history is unreadable",
        approved: approved246(),
        events: { 246: "fail" },
      },
      {
        why: "the approval has no recorded add",
        approved: approved246(),
        events: { 246: [] },
      },
    ];
    for (const c of cases) {
      const { log, text } = capture();
      const stub = laneFetch({
        open: [],
        approved: [c.approved],
        events: c.events ?? { 246: [approvalAdd(hoursAgo(176))] },
        openIssues: [{ iid: 6, description: TRACKER }],
      });
      const code = await main({
        args: [],
        env: RELAY_ENV,
        fetchImpl: stub.fetchImpl,
        log,
      });
      expect(code, c.why).toBe(0);
      expect(stub.redrives, c.why).toEqual([]);
      expect(text(), c.why).toContain("stalled !246 status::approved conflict");
      expect(text(), c.why).toContain("driven=0");
      const update = stub.issueWrites.find((w) => w.method === "PUT");
      expect(JSON.stringify(update?.body), c.why).not.toContain("attempts:246,");
    }
  });

  it("names the pipeline when no conflict signal is present", async () => {
    const { log, text } = capture();
    const stub = laneFetch({
      open: [],
      approved: [approved246({ detailed: "checking", conflicts: false })],
      events: { 246: [approvalAdd(hoursAgo(176))] },
      pipelines: { 246: [{ id: 18429, status: "failed" }] },
      openIssues: [{ iid: 6, description: TRACKER }],
    });
    const code = await main({
      args: [],
      env: RELAY_ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("stalled !246 status::approved pipeline");
    expect(stub.redrives).toHaveLength(1);
  });

  it("leaves no attempt when the ledger write fails after an accepted wake", async () => {
    // The cost of writing the ledger once, at the end: a crash between the
    // accepted request and the write leaves no record, and the next night drives
    // the same key again rather than escalating it.
    const { log } = capture();
    const stub = laneFetch({
      ...candidate244(),
      openIssues: [{ iid: 5, description: TRACKER }],
      issueWriteFails: true,
    });
    await expect(
      main({ args: [], env: RELAY_ENV, fetchImpl: stub.fetchImpl, log }),
    ).rejects.toThrow();
    expect(stub.redrives).toHaveLength(1);

    // TRACKER is the description that survived, so its ledger is still empty.
    const next = laneFetch({
      ...candidate244(),
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const second = capture();
    await main({ args: [], env: RELAY_ENV, fetchImpl: next.fetchImpl, log: second.log });
    expect(next.redrives).toHaveLength(1);
    expect(second.text()).not.toContain("escalated:");
  });
});

describe("report-stalled-merges — a transient GitLab read", () => {
  it("lets a read recovered on retry finish the report with one trace line", async () => {
    const stub = stubFetch({
      merged: ESCAPED,
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    let failedOnce = false;
    const flaky = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input);
      if (!failedOnce && url.includes("/issues?")) {
        failedOnce = true;
        return new Response("busy", {
          status: 503,
          statusText: "Service Unavailable",
        });
      }
      return stub.fetchImpl(input, init);
    }) as typeof fetch;
    const { log, lines } = capture();
    const waits: number[] = [];
    const code = await main({
      args: ["--no-issue"],
      env: ENV,
      fetchImpl: flaky,
      log,
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0.5,
    });
    expect(code).toBe(0);
    const traces = lines.filter((l) => l.startsWith("gitlab read retry:"));
    expect(traces).toEqual([
      "gitlab read retry: list open issues attempt 1/3" +
      " failed with 503 Service Unavailable; waiting 2500ms",
    ]);
    expect(waits).toEqual([2_500]);
    expect(lines.join("\n")).toContain("report-stalled-merges: read=0");
  });

  it("fails the report after three attempts with the call, attempts and last answer", async () => {
    const stub = stubFetch({
      merged: ESCAPED,
      openIssues: [{ iid: 5, description: TRACKER }],
    });
    const waits: number[] = [];
    const refusing = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      if (String(input).includes("/issues?")) {
        return new Response("busy", { status: 503 });
      }
      return stub.fetchImpl(input, init);
    }) as typeof fetch;
    const { log } = capture();
    await expect(
      main({
        args: ["--no-issue"],
        env: ENV,
        fetchImpl: refusing,
        log,
        sleep: async (ms) => {
          waits.push(ms);
        },
        random: () => 0.5,
      }),
    ).rejects.toThrow(
      /list open issues: 503 busy \(after 3 attempts\)/,
    );
    expect(waits).toEqual([2_500, 8_500]);
  });
});

describe("report-stalled-merges — every enrolled project", () => {
  /** The token's projects: two enrolled, one throwaway, one never enrolled. */
  const PROJECTS = [
    { id: 102, path_with_namespace: "slopkit/agency", web_url: "https://g/slopkit/agency", default_branch: "main" },
    { id: 7, path_with_namespace: "slopkit/rig", web_url: "https://g/slopkit/rig", default_branch: "main" },
    { id: 900, path_with_namespace: "slopkit/dev-agency/test-1", web_url: "https://g/t", default_branch: "main" },
    { id: 55, path_with_namespace: "slopkit/notes", web_url: "https://g/slopkit/notes", default_branch: "main" },
  ];

  function enrolledFetch(base: Stub, opts: { unreadable?: string } = {}) {
    const urls: string[] = [];
    const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = (init?.method ?? "GET").toUpperCase();
      urls.push(`${method} ${url}`);
      if (url.includes("/projects?membership=true")) return json(PROJECTS);
      const enrolment = /\/projects\/(\d+)\/repository\/files\//.exec(url);
      if (enrolment) {
        return new Response(null, { status: enrolment[1] === "55" ? 404 : 200 });
      }
      if (/\/projects\/\d+\/repository\/branches\//.test(url)) {
        return json({ commit: { id: "abc" } });
      }
      if (opts.unreadable && url.includes(`/projects/${encodeURIComponent(opts.unreadable)}/issues`)) {
        return new Response("Forbidden", { status: 403 });
      }
      return base.fetchImpl(input, init);
    };
    return { fetchImpl: fetchImpl as typeof fetch, urls };
  }

  const reportedPaths = (urls: string[]) =>
    [...new Set(urls.flatMap((line) => {
      const match = /\/projects\/([^/?]+)\/(issues|merge_requests)/.exec(line);
      return match ? [decodeURIComponent(match[1] as string)] : [];
    }))];

  it("reports on each enrolled project and names how many it read", async () => {
    const { log, text } = capture();
    const stub = enrolledFetch(stubFetch({}));
    const code = await main({
      args: ["--all-enrolled", "--no-issue"],
      env: { GITLAB_TOKEN: "t" },
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(reportedPaths(stub.urls)).toEqual(["slopkit/agency", "slopkit/rig"]);
    expect(text()).toContain("report-stalled-merges: project slopkit/rig (7)");
    expect(text()).toContain("report-stalled-merges: projects=2 failed=0");
  });

  it("keeps going past a project it cannot read and exits non-zero", async () => {
    const { log, text } = capture();
    const errors: string[] = [];
    const stub = enrolledFetch(stubFetch({}), { unreadable: "slopkit/agency" });
    const code = await main({
      args: ["--all-enrolled", "--no-issue"],
      env: { GITLAB_TOKEN: "t" },
      fetchImpl: stub.fetchImpl,
      log,
      logError: (...args) => errors.push(args.join(" ")),
      sleep: async () => {},
    });
    expect(code).toBe(1);
    expect(reportedPaths(stub.urls)).toContain("slopkit/rig");
    expect(errors.join("\n")).toContain("slopkit/agency");
    expect(text()).toContain("report-stalled-merges: projects=2 failed=1");
  });
});
