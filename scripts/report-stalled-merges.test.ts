import { describe, expect, it } from "vitest";
import {
  attemptsMarker,
  type RedriveAttempt,
} from "../src/integration/stall-redrive.ts";
import { main } from "./report-stalled-merges.ts";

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

function stubFetch(opts: {
  openIssues?: Array<{ iid: number; description: string | null }>;
  merged?: unknown[] | "fail";
  /**
   * `x-total` per state for the since-the-last-scan count reads. `merged`
   * defaults to 2, the two records this fixture carries; omit a state to
   * simulate a host that does not answer that read.
   */
  totals?: Record<string, string>;
}): Stub {
  const urls: string[] = [];
  const issueWrites: Stub["issueWrites"] = [];
  const totals: Record<string, string> = { merged: "2", ...opts.totals };
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    urls.push(`${method} ${url}`);
    // The count and the list read differ only by `per_page`, so the count is
    // matched first — for every state the closure arithmetic asks about.
    const counted = /[?&]state=(\w+)&updated_after=/.exec(url);
    if (counted && url.includes("per_page=1&page=1")) {
      const total = totals[counted[1] ?? ""];
      return json([], 200, total === undefined ? {} : { "x-total": total });
    }
    if (url.includes("/merge_requests?state=merged")) {
      if (opts.merged === "fail") {
        return new Response("Forbidden", { status: 403 });
      }
      return json(opts.merged ?? []);
    }
    if (url.includes("/merge_requests?state=opened")) return json([]);
    if (url.includes("/issues?")) return json(opts.openIssues ?? []);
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

describe("report-stalled-merges — a backlog people closed", () => {
  /** The tracker as issue #5 was left: a clean read of fifteen, nothing stalled. */
  const CLEARED = `<!-- stalls: -->\n<!-- merged-with-status: -->\n` +
    `<!-- scanned:15 at:2026-11-10T02:03:39Z -->\nold body`;

  it("closes the tracker when closures explain the drop merges leave", async () => {
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 5, description: CLEARED }],
      // Fifteen recorded, nine merged and twenty-three closed since, none open.
      totals: { all: "32", opened: "0", merged: "9", locked: "0" },
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("issue: closed #5");
    const body = JSON.stringify(stub.issueWrites[0]?.body);
    expect(body).toContain("merged:9 closed:23");
    expect(body).toContain("Since the last scan: 9 merged, 23 closed.");
  });

  it("keeps it open when merges alone cannot account for the drop", async () => {
    // The 2026-11-11 run: read=0 against fifteen recorded and nine merged.
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 5, description: CLEARED }],
      totals: { all: "9", opened: "0", merged: "9", locked: "0" },
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("kept-open #5");
    expect(text()).toContain("merged 9 - closed 0");
    expect(stub.issueWrites).toHaveLength(0);
  });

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

  it("treats a closed count it could not read as zero", async () => {
    const { log, text } = capture();
    const stub = stubFetch({
      openIssues: [{ iid: 5, description: CLEARED }],
      // `all` unanswered: the arithmetic has no closure count to subtract.
      totals: { merged: "9" },
    });
    const code = await main({
      args: [],
      env: ENV,
      fetchImpl: stub.fetchImpl,
      log,
    });
    expect(code).toBe(0);
    expect(text()).toContain("closed-since unreadable");
    expect(text()).toContain("treating as 0");
    expect(text()).toContain("kept-open #5");
    expect(stub.issueWrites).toHaveLength(0);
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
    const counted = /[?&]state=(\w+)&updated_after=/.exec(url);
    if (counted && url.includes("per_page=1&page=1")) return json([]);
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
    author: { username: "kit-developer" },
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
            user: { username: "kit-planner" },
          },
          {
            action: "add",
            label: { name: "status::ready-for-review" },
            created_at: at,
            user: { username: "kit-developer" },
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
          author: { username: "kit-reviewer" },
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

  it("keeps an open tracker open when a candidate could not be judged", async () => {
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
    expect(stub.issueWrites).toHaveLength(0);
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
            user: { username: "kit-tester" },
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
        author: { username: "kit-developer" },
        body: "still working",
      }));
    const report = {
      id: 9,
      system: false,
      created_at: hoursAgo(17),
      author: { username: "kit-reviewer" },
      body: "Reviewed the diff.",
    };
    const crossed = {
      id: 500,
      system: false,
      created_at: hoursAgo(40),
      author: { username: "kit-developer" },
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
        author: { username: "kit-developer" },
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
            user: { username: "kit-planner" },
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
            user: { username: "kit-planner" },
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
      user: { username: "kit-tester" },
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
              user: { username: "kit-planner" },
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
