import { describe, expect, it } from "vitest";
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
