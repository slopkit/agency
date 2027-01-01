import { describe, expect, it } from "vitest";
import {
  countErrors,
  formatAge,
  MAX_TRACE_BYTES,
  main,
  renderLine,
} from "./report-default-branch.ts";

const HEAD_SHA = "fcb952f43a2d93582586245c8d517fc3cd3f3844";
const RED_SHA = "3bd7a6241111111111111111111111111111111";
const PRODUCTION_SHA = "262627dd5517224228c4b4bd7b9a97ac5a808d45";

function json(body: unknown, status = 200, headers: Record<string, string> = {}) {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

/**
 * The nine errors `test-node` printed on `17411`, colours, runner prefixes and
 * all — three parse errors and six `TS2451` on the block `shared.ts` declared
 * twice.
 */
const TRACE = [
  "\u001b[38;2;225;80;80;1m×\u001b[0m typescript(TS2451): Cannot redeclare block-scoped variable 'castMarker'.",
  "\u001b[38;2;225;80;80;1m×\u001b[0m typescript(TS2451): Cannot redeclare block-scoped variable 'readContext'.",
  "\u001b[38;2;225;80;80;1m×\u001b[0m typescript(TS2451): Cannot redeclare block-scoped variable 'turnContext'.",
  "\u001b[38;2;225;80;80;1m×\u001b[0m typescript(TS2451): Cannot redeclare block-scoped variable 'castMarker'.",
  "Found 0 warnings and 9 errors.",
].join("\n")
  .split("\n")
  .map((line, index) => `2026-11-12T21:22:36.06${index}Z 01O ${line}`)
  .join("\n");

type Stub = {
  fetchImpl: typeof fetch;
  urls: string[];
  writes: string[];
  requests: Array<{
    url: string;
    method: string;
    headers: Record<string, string>;
  }>;
};

type StubOptions = {
  branchStatus?: number;
  headPipelines?: unknown[];
  failedPipelines?: unknown[];
  /** Failed pipelines split across pages, with `x-next-page` between them. */
  failedPages?: unknown[][];
  jobs?: unknown[];
  /** Per-pipeline job lists; takes precedence over `jobs`. */
  jobsByPipeline?: Record<number, unknown[]>;
  /** Per-pipeline job read status; a non-200 fails the whole job read. */
  jobsStatusByPipeline?: Record<number, number>;
  /** A pipeline whose first job page announces a next page that then fails. */
  jobsLaterPageStatus?: Record<number, number>;
  /** The trace body, or one of the ways it cannot be counted. */
  trace?: string;
  traceUnreadable?: "expired" | "oversized" | "partial";
  deployments?: unknown[];
  /**
   * Registry `latest` answers by role. A number is that HTTP status; `"throw"`
   * makes the read throw; an absent role answers 200.
   */
  registry?: Record<string, number | "throw">;
};

/** The four reads the report makes, answered from one options object. */
function stubFetch(options: StubOptions = {}): Stub {
  const urls: string[] = [];
  const writes: string[] = [];
  const requests: Stub["requests"] = [];
  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const method = (init?.method ?? "GET").toUpperCase();
    const headers = (init?.headers ?? {}) as Record<string, string>;
    urls.push(url);
    requests.push({ url, method, headers });
    if (url.includes("/agents/") && url.endsWith("/tags/latest")) {
      const role = /\/agency-([a-z-]+)\/tags\/latest$/.exec(url)?.[1] ?? "";
      const answer = options.registry?.[role] ?? 200;
      if (answer === "throw") throw new Error("registry unreachable");
      return new Response(null, { status: answer });
    }
    if (method !== "GET") {
      writes.push(`${method} ${url}`);
      return json({}, 201);
    }
    if (url.includes("/repository/branches/")) {
      const status = options.branchStatus ?? 200;
      return status === 200 ? json({ commit: { id: HEAD_SHA } }) : json({}, status);
    }
    if (url.includes("status=failed")) {
      if (options.failedPages) {
        const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? "1");
        const batch = options.failedPages[page - 1] ?? [];
        return json(batch, 200, {
          "x-per-page": String(batch.length || 1),
          ...(page < options.failedPages.length
            ? { "x-next-page": String(page + 1) }
            : {}),
        });
      }
      return json(options.failedPipelines ?? []);
    }
    if (url.includes("/pipelines?ref=")) {
      return json(options.headPipelines ?? []);
    }
    const jobRead = /\/pipelines\/(\d+)\/jobs\?/.exec(url);
    if (jobRead) {
      const pipelineId = Number(jobRead[1]);
      const page = Number(/[?&]page=(\d+)/.exec(url)?.[1] ?? "1");
      const status = options.jobsStatusByPipeline?.[pipelineId];
      if (status && status !== 200) return json({ message: "boom" }, status);
      const later = options.jobsLaterPageStatus?.[pipelineId];
      if (later && page > 1) return json({ message: "boom" }, later);
      const jobs = options.jobsByPipeline?.[pipelineId] ??
        options.jobs ?? [];
      return json(
        jobs,
        200,
        later
          ? {
            "x-per-page": String(jobs.length || 1),
            "x-next-page": String(page + 1),
          }
          : {},
      );
    }
    if (url.includes("/trace")) {
      if (options.traceUnreadable === "expired") {
        return new Response("not found", { status: 404 });
      }
      if (options.traceUnreadable === "oversized") {
        return new Response("", {
          status: 206,
          headers: {
            "content-range": `bytes 0-${MAX_TRACE_BYTES - 1}/9999999`,
          },
        });
      }
      if (options.traceUnreadable === "partial") {
        // A 206 that states no total is a view this cannot vouch for.
        return new Response(TRACE, {
          status: 206,
          headers: { "content-range": "bytes 0-512/*" },
        });
      }
      return new Response(options.trace ?? TRACE, { status: 200 });
    }
    if (url.includes("/deployments")) {
      return json(options.deployments ?? []);
    }
    return json([]);
  };
  return { fetchImpl: fetchImpl as typeof fetch, urls, writes, requests };
}

function capture() {
  const lines: string[] = [];
  return {
    log: (...args: unknown[]) => {
      lines.push(args.join(" "));
    },
    logError: (...args: unknown[]) => {
      lines.push(args.join(" "));
    },
    lines,
    whole: () => lines.join("\n"),
  };
}

const ENV = { GITLAB_TOKEN: "t", GITLAB_PROJECT_ID: "102", CI_DEFAULT_BRANCH: "main" };

/** The head pipeline and one red, both as GitLab lists them. */
const HEAD = [{ id: 17412, sha: HEAD_SHA, status: "success", source: "push" }];
const RED = [{
  id: 17411,
  sha: RED_SHA,
  status: "failed",
  source: "push",
  updated_at: "2026-11-12T21:22:36.000Z",
}];
/** The maintenance cron this job itself runs inside, and its red job. */
const SCHEDULE = [{
  id: 17440,
  sha: HEAD_SHA,
  status: "failed",
  source: "schedule",
  updated_at: "2026-11-13T07:28:16.000Z",
}];
const TEST_NODE_FAILED = [{ id: 85146, name: "test-node", status: "failed" }];

async function run(options: StubOptions = {}, now = new Date("2026-11-13T02:03:00Z")) {
  const stub = stubFetch(options);
  const { log, logError, lines, whole } = capture();
  const code = await main({
    env: ENV,
    fetchImpl: stub.fetchImpl,
    registryFetchImpl: stub.fetchImpl,
    now,
    log,
    logError,
    sleep: async () => {},
    random: () => 0,
  });
  const printed = lines.filter((line) => line.startsWith("default-branch:"));
  return { code, lines, whole: whole(), printed, stub };
}

describe("report-default-branch — the head and the last red", () => {
  it("names the head, the last red, its failing job, count and age", async () => {
    const { code, printed, whole, stub } = await run({
      headPipelines: HEAD,
      failedPipelines: RED,
      jobs: TEST_NODE_FAILED,
    });
    expect(code).toBe(0);
    expect(printed).toEqual([
      "default-branch: sha=fcb952f4 head=17412 success" +
      " | last-red=17411 test-node (9 x TS2451) 4h40m ago | fleet=16/16",
    ]);
    expect(whole).not.toContain("ERROR");
    // Reads only: a report that writes can wake an agent or move a label.
    expect(stub.writes).toEqual([]);
  });

  it("is about pushes: a schedule is neither the head nor the last red", async () => {
    const { code, printed, stub } = await run({
      headPipelines: [...SCHEDULE, ...HEAD],
      failedPipelines: [...SCHEDULE, ...RED],
      jobs: TEST_NODE_FAILED,
    });
    expect(code).toBe(0);
    // 17440 is the maintenance run itself; 17437 was the push on that sha.
    expect(printed).toEqual([
      "default-branch: sha=fcb952f4 head=17412 success" +
      " | last-red=17411 test-node (9 x TS2451) 4h40m ago | fleet=16/16",
    ]);
    // Both reads are narrowed at the server too, so the page is not a coin flip
    // between a push and whatever the cron ran last.
    const pipelineReads = stub.urls.filter((url) => url.includes("/pipelines?ref="));
    expect(pipelineReads).toHaveLength(2);
    for (const url of pipelineReads) expect(url).toContain("source=push");
  });

  it("says none when the branch's pipelines are all schedules", async () => {
    const { code, printed } = await run({
      headPipelines: SCHEDULE,
      failedPipelines: SCHEDULE,
    });
    expect(code).toBe(0);
    expect(printed).toEqual([
      "default-branch: sha=fcb952f4 head=none | last-red=none | fleet=16/16",
    ]);
  });

  it("says the age is unknown rather than inventing one", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: [{ id: 17411, sha: RED_SHA, status: "failed", source: "push" }],
      jobs: TEST_NODE_FAILED,
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("last-red=17411 test-node (9 x TS2451) age unknown");
    expect(printed[0].endsWith("| fleet=16/16")).toBe(true);
  });

  it("says none when the branch has no red and no pipeline", async () => {
    const { code, printed } = await run({ headPipelines: [], failedPipelines: [] });
    expect(code).toBe(0);
    expect(printed).toEqual([
      "default-branch: sha=fcb952f4 head=none | last-red=none | fleet=16/16",
    ]);
  });

  it("names the pipeline's sha when the newest pipeline is not the head", async () => {
    const { code, printed } = await run({
      headPipelines: [{ id: 17399, sha: RED_SHA, status: "running", source: "push" }],
      failedPipelines: [],
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("head=17399 running (at 3bd7a624)");
  });

  it("is green when the head itself is the red", async () => {
    const { code, printed } = await run({
      headPipelines: [{ id: 17411, sha: RED_SHA, status: "failed", source: "push" }],
      failedPipelines: RED,
      jobs: TEST_NODE_FAILED,
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("head=17411 failed");
    expect(printed[0]).toContain("last-red=17411 test-node (9 x TS2451)");
  });
});

describe("report-default-branch — a red that is not a break", () => {
  const superseded = [
    { id: 84875, name: "deploy", status: "failed", failure_reason: "failed_outdated_deployment_job" },
  ];
  const deployments = [
    {
      id: 16287,
      sha: PRODUCTION_SHA,
      status: "success",
      environment: { name: "production" },
      deployable: { id: 84861 },
    },
    {
      id: 16286,
      sha: "848cd838f0757194a7da6903bb003ad27139ed71",
      status: "failed",
      environment: { name: "production" },
      deployable: { id: 84875 },
    },
  ];

  it("reports a superseded deploy as superseded, with the sha production runs", async () => {
    const { code, printed, stub } = await run({
      headPipelines: [{ id: 17376, sha: HEAD_SHA, status: "success", source: "push" }],
      failedPipelines: [{
        id: 17375,
        sha: "848cd838f0757194a7da6903bb003ad27139ed71",
        status: "failed",
        source: "push",
        updated_at: "2026-11-12T19:38:27.000Z",
      }],
      jobs: superseded,
      deployments,
    });
    expect(code).toBe(0);
    expect(printed).toEqual([
      "default-branch: sha=fcb952f4 head=17376 success" +
      " | last-red=17375 deploy (superseded, production=262627dd) 6h24m ago | fleet=16/16",
    ]);
    // No trace read: the job never started, so its log holds nothing to count.
    expect(stub.urls.filter((url) => url.includes("/trace"))).toEqual([]);
  });

  it("still names the deploy when the deployments cannot be read", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: RED,
      jobs: superseded,
      deployments: [],
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("last-red=17411 deploy (superseded)");
  });
});

describe("report-default-branch — a count it cannot pay for", () => {
  it("names the job with no count when its trace is expired", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: RED,
      jobs: TEST_NODE_FAILED,
      traceUnreadable: "expired",
    });
    expect(code).toBe(0);
    expect(printed).toEqual([
      "default-branch: sha=fcb952f4 head=17412 success" +
      " | last-red=17411 test-node (no count: trace 404) 4h40m ago | fleet=16/16",
    ]);
  });

  it("names the job with no count when its trace is over the budget", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: RED,
      jobs: TEST_NODE_FAILED,
      traceUnreadable: "oversized",
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain(
      `last-red=17411 test-node (no count: trace larger than ${MAX_TRACE_BYTES} bytes)`,
    );
  });

  it("names the job with no count when the trace is a partial read", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: RED,
      jobs: TEST_NODE_FAILED,
      traceUnreadable: "partial",
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain(
      "last-red=17411 test-node (no count: trace is a partial read of unknown length)",
    );
  });

  it("names the job with no count when the trace holds no error summary", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: RED,
      jobs: TEST_NODE_FAILED,
      trace: "1 test failed\n  expected 2 to be 3",
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain(
      "last-red=17411 test-node (no count: no error summary in the trace)",
    );
  });

  it("still names the red when the job list cannot be read", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: RED,
      jobsStatusByPipeline: { 17411: 500 },
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("last-red=17411 unknown (no count:");
    expect(printed[0]).toContain("list jobs of pipeline 17411: 500");
  });
});

describe("report-default-branch — a failed pipeline with no failed job", () => {
  function red(id: number, updated = "2026-11-12T21:22:36.000Z") {
    return { id, sha: RED_SHA, status: "failed", source: "push", updated_at: updated };
  }
  const SUCCEEDED = [{ id: 1, name: "test-node", status: "success" }];
  const SKIPPED = [{ id: 1, name: "test-node", status: "skipped" }];

  it("skips a failed pipeline whose every job succeeded for an older red", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: [red(17411), red(17410)],
      jobsByPipeline: { 17411: SUCCEEDED, 17410: TEST_NODE_FAILED },
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain(
      "last-red=17410 test-node (9 x TS2451) 4h40m ago",
    );
  });

  it("skips a failed pipeline that has no jobs", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: [red(17411), red(17410)],
      jobsByPipeline: { 17411: [], 17410: TEST_NODE_FAILED },
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("last-red=17410 test-node");
  });

  it("names the third red after two clean failed pipelines", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: [red(17411), red(17410), red(17409)],
      jobsByPipeline: {
        17411: SUCCEEDED,
        17410: SKIPPED,
        17409: TEST_NODE_FAILED,
      },
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("last-red=17409 test-node");
  });

  it("says none when no failed push pipeline has a failed job", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: [red(17411), red(17410)],
      jobsByPipeline: { 17411: SUCCEEDED, 17410: SKIPPED },
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("last-red=none");
  });

  it("names the sixth red when the newest five are clean", async () => {
    const pages = [
      [red(17411), red(17410), red(17409), red(17408), red(17407)],
      [red(17406)],
    ];
    const jobsByPipeline: Record<number, unknown[]> = { 17406: TEST_NODE_FAILED };
    for (const id of [17411, 17410, 17409, 17408, 17407]) {
      jobsByPipeline[id] = SUCCEEDED;
    }
    const { code, printed, stub } = await run({
      headPipelines: HEAD,
      failedPages: pages,
      jobsByPipeline,
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("last-red=17406 test-node");
    expect(stub.urls.some((url) =>
      url.includes("status=failed") && url.includes("page=2")
    )).toBe(true);
  });

  it("stops at an unreadable job list after skipping clean reds", async () => {
    const { code, printed, stub } = await run({
      headPipelines: HEAD,
      failedPipelines: [red(17411), red(17410), red(17409)],
      jobsByPipeline: { 17411: SUCCEEDED, 17409: TEST_NODE_FAILED },
      jobsStatusByPipeline: { 17410: 500 },
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("last-red=17410 unknown (no count:");
    expect(stub.urls.some((url) => url.includes("/pipelines/17409/jobs?")))
      .toBe(false);
  });

  it("keeps the unknown line when a later job page fails", async () => {
    const { code, printed, stub } = await run({
      headPipelines: HEAD,
      failedPipelines: [red(17411), red(17410)],
      jobsByPipeline: { 17411: SUCCEEDED, 17410: TEST_NODE_FAILED },
      jobsLaterPageStatus: { 17411: 500 },
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("last-red=17411 unknown (no count:");
    expect(stub.urls.some((url) =>
      url.includes("/pipelines/17411/jobs?") && url.includes("page=2")
    )).toBe(true);
    expect(stub.urls.some((url) => url.includes("/pipelines/17410/jobs?")))
      .toBe(false);
  });

  it("keeps the unknown line for a readable job list it cannot settle", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: RED,
      jobsByPipeline: {
        17411: [{ id: 1, name: "test-node", status: "canceled" }],
      },
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain(
      "last-red=17411 unknown (no count: no failed job in the pipeline)",
    );
  });
});

describe("report-default-branch — the one case that is a red job", () => {
  it("exits non-zero and prints no line when the branch cannot be read", async () => {
    const { code, printed, whole } = await run({ branchStatus: 500 });
    expect(code).toBe(1);
    expect(printed).toEqual([]);
    expect(whole).toContain("could not read main");
    expect(whole).toContain("500");
  });

  it("exits non-zero when the pipeline list cannot be read", async () => {
    const stub = stubFetch({ headPipelines: HEAD });
    const { log, logError, lines } = capture();
    const code = await main({
      env: ENV,
      fetchImpl: (async (input: string | URL | Request, init?: RequestInit) => {
        if (String(input).includes("/pipelines?ref=")) {
          return new Response("boom", { status: 503 });
        }
        return stub.fetchImpl(input, init);
      }) as typeof fetch,
      log,
      logError,
      sleep: async () => {},
      random: () => 0,
    });
    expect(code).toBe(1);
    expect(lines.join("\n")).toContain("could not list pipelines for main");
  });

  it("exits non-zero without a token, and asks nothing", async () => {
    const stub = stubFetch();
    const { log, logError, lines } = capture();
    const code = await main({
      env: { GITLAB_PROJECT_ID: "102" },
      fetchImpl: stub.fetchImpl,
      log,
      logError,
    });
    expect(code).toBe(1);
    expect(stub.urls).toEqual([]);
    expect(lines.join("\n")).toContain("cannot read the default branch");
  });
});

describe("countErrors", () => {
  it("counts the summary line and names the dominant code", () => {
    expect(countErrors(TRACE)).toEqual({ errors: 9, code: "TS2451" });
  });

  it("counts the summary that ended the job, not the first one", () => {
    // `test-node` runs `check:types` and then `lint`: a lint-only failure
    // leaves `0 errors` from the first command in front of the real count.
    const trace = [
      "2026-11-13T10:40:00.000000Z 01O > npm run check:types",
      "2026-11-13T10:40:02.000000Z 01O Found 0 warnings and 0 errors.",
      "2026-11-13T10:40:03.000000Z 01O > npm run lint",
      "2026-11-13T10:40:04.000000Z 01O \u001b[38;2;225;80;80;1m×\u001b[0m typescript(TS2451): Cannot redeclare block-scoped variable 'castMarker'.",
      "2026-11-13T10:40:05.000000Z 01O Found 0 warnings and 9 errors.",
    ].join("\n");
    expect(countErrors(trace)).toEqual({ errors: 9, code: "TS2451" });
  });

  it("falls through to the error lines when the last summary is zero", () => {
    const trace = [
      "2026-11-13T10:40:02.000000Z 01O Found 0 warnings and 0 errors.",
      "2026-11-13T10:40:04.000000Z 01O \u001b[38;2;225;80;80;1m×\u001b[0m eslint(no-control-regex): Unexpected control character",
    ].join("\n");
    expect(countErrors(trace)).toEqual({ errors: 1 });
  });

  it("counts error lines when there is no summary", () => {
    expect(countErrors("error TS2304: Cannot find name 'x'.\nmore\n")).toEqual({
      errors: 1,
      code: "TS2304",
    });
  });

  it("counts an unhandled error and skips the runner's closing line", () => {
    const trace = [
      "2026-11-13T07:29:31.540154Z 01E RuntimeHttpError: GET session failed: 503 no available server",
      "2026-11-13T07:29:31.540164Z 01E     at RuntimeClient.getByName (file:///x.js:38:19)",
      "2026-11-13T07:29:31.540169Z 01E }",
      "2026-11-13T07:29:32.000000Z 01O ERROR: Job failed: exit status 1",
    ].join("\n");
    expect(countErrors(trace)).toEqual({ errors: 1 });
  });

  it("counts a bare ERROR: line from a publish trace, not the runner's closer", () => {
    // The shape of job 98688's trace: one publish helper error and GitLab's
    // closing line. The closer is not a second error.
    const trace = [
      "2026-12-06T05:12:44.000000Z 01O ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag",
      "2026-12-06T05:12:45.000000Z 01O ERROR: Job failed: exit status 1",
    ].join("\n");
    expect(countErrors(trace)).toEqual({ errors: 1 });
  });

  it("still reports no count for an epilogue-only trace", () => {
    const trace = [
      "2026-12-06T05:12:45.000000Z 01O ERROR: Job failed: exit status 1",
    ].join("\n");
    expect(countErrors(trace)).toBeNull();
  });

  it("returns null rather than a number it made up", () => {
    expect(countErrors("Found 0 warnings and 0 errors.")).toBeNull();
    expect(countErrors("all good\n")).toBeNull();
  });
});

describe("formatAge", () => {
  it("reads at a glance", () => {
    const cases: Array<[number, string]> = [
      [38_000, "38s"],
      [12 * 60_000, "12m"],
      [4 * 3_600_000 + 40 * 60_000, "4h40m"],
      [2 * 3_600_000, "2h"],
      [2 * 86_400_000 + 3 * 3_600_000, "2d3h"],
      [-5_000, "0s"],
    ];
    for (const [ms, expected] of cases) expect([ms, formatAge(ms)]).toEqual([ms, expected]);
  });
});

describe("renderLine", () => {
  it("keeps the three segments and no trailing detail", () => {
    expect(
      renderLine({
        sha: HEAD_SHA,
        head: { pipeline: 17412, status: "success", sha: HEAD_SHA },
        lastRed: null,
        fleet: "fleet=16/16",
      }),
    ).toBe(
      "default-branch: sha=fcb952f4 head=17412 success | last-red=none | fleet=16/16",
    );
  });

  it("says the age is unknown when there is none", () => {
    expect(
      renderLine({
        sha: HEAD_SHA,
        head: null,
        lastRed: { pipeline: 9, job: "deploy", superseded: {} },
        fleet: "fleet=MISSING:developer",
      }),
    ).toBe(
      "default-branch: sha=fcb952f4 head=none | last-red=9 deploy (superseded) age unknown | fleet=MISSING:developer",
    );
  });

  it("singularises one error", () => {
    expect(
      renderLine({
        sha: HEAD_SHA,
        head: null,
        lastRed: { pipeline: 9, job: "test-node", age: "1m", count: { errors: 1 } },
        fleet: "fleet=UNREADABLE:reviewer",
      }),
    ).toBe(
      "default-branch: sha=fcb952f4 head=none | last-red=9 test-node (1 error) 1m ago | fleet=UNREADABLE:reviewer",
    );
  });
});

describe("report-default-branch — the fleet inventory", () => {
  it("appends fleet=16/16 when every role's latest answers 2xx", async () => {
    const { code, printed, stub } = await run({
      headPipelines: HEAD,
      failedPipelines: [],
    });
    expect(code).toBe(0);
    expect(printed).toEqual([
      "default-branch: sha=fcb952f4 head=17412 success" +
      " | last-red=none | fleet=16/16",
    ]);
    expect(stub.writes).toEqual([]);
    const registryRequests = stub.requests.filter((r) =>
      r.url.endsWith("/tags/latest")
    );
    expect(registryRequests).toHaveLength(16);
    for (const request of registryRequests) {
      expect(request.method).toBe("HEAD");
      expect(request.headers["PRIVATE-TOKEN"]).toBeUndefined();
    }
  });

  it("names missing roles sorted and stays green", async () => {
    const { code, printed, stub } = await run({
      headPipelines: HEAD,
      failedPipelines: [],
      registry: { developer: 404, janitor: 404 },
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("| fleet=MISSING:developer,janitor");
    expect(printed[0]).not.toContain("fleet=16/16");
    expect(stub.writes).toEqual([]);
  });

  it("uses a spelling that is not 16/16 for an unreadable role and stays green", async () => {
    const { code, printed, stub } = await run({
      headPipelines: HEAD,
      failedPipelines: [],
      registry: { reviewer: 503, tester: "throw" },
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain("| fleet=UNREADABLE:reviewer,tester");
    expect(printed[0]).not.toContain("fleet=16/16");
    expect(stub.writes).toEqual([]);
  });

  it("spells missing and unreadable roles together without claiming completeness", async () => {
    const { code, printed } = await run({
      headPipelines: HEAD,
      failedPipelines: [],
      registry: { developer: 404, reviewer: 503 },
    });
    expect(code).toBe(0);
    expect(printed[0]).toContain(
      "| fleet=MISSING:developer;UNREADABLE:reviewer",
    );
    expect(printed[0]).not.toContain("fleet=16/16");
  });

  it("reads the publish host from RIG_IMAGE_HOST", async () => {
    const stub = stubFetch({ headPipelines: HEAD, failedPipelines: [] });
    const code = await main({
      env: { ...ENV, RIG_IMAGE_HOST: "registry.example" },
      fetchImpl: stub.fetchImpl,
      registryFetchImpl: stub.fetchImpl,
      now: new Date("2026-11-13T02:03:00Z"),
      log: () => {},
      logError: () => {},
    });
    expect(code).toBe(0);
    const registryUrls = stub.urls.filter((url) => url.endsWith("/tags/latest"));
    expect(registryUrls).toHaveLength(16);
    for (const url of registryUrls) {
      expect(url.startsWith("https://registry.example/agents/agency-")).toBe(true);
    }
  });
});

describe("the credential the report carries", () => {
  it("resolves it per run through the shared rule, so two runs can differ", async () => {
    const seen: Array<{ url: string; headers: Record<string, string> }> = [];
    const stub = stubFetch({ headPipelines: HEAD });
    const fetchImpl = (async (input: string | URL | Request, init?: RequestInit) => {
      seen.push({
        url: String(input),
        headers: (init?.headers ?? {}) as Record<string, string>,
      });
      return await stub.fetchImpl(input, init);
    }) as typeof fetch;
    const runWith = (token: Record<string, string>) =>
      main({
        env: { GITLAB_PROJECT_ID: "102", CI_DEFAULT_BRANCH: "main", ...token },
        fetchImpl,
        registryFetchImpl: fetchImpl,
        now: new Date("2026-11-13T02:03:00Z"),
        log: () => {},
        logError: () => {},
      });

    // `GITLAB_TOKEN` first, then the group fallback: one rule, two answers.
    await runWith({ GITLAB_TOKEN: "first-token" });
    await runWith({ GITLAB_GROUP_ACCESS_TOKEN: "second-token" });

    const gitlab = seen.filter((r) => !r.url.endsWith("/tags/latest"));
    const registry = seen.filter((r) => r.url.endsWith("/tags/latest"));
    // Three GitLab reads per run (branch, pipelines, reds), each carrying the
    // credential its own run resolved.
    expect(gitlab.map((r) => r.headers["PRIVATE-TOKEN"])).toEqual([
      "first-token",
      "first-token",
      "first-token",
      "second-token",
      "second-token",
      "second-token",
    ]);
    // One registry probe per role and run, carrying no GitLab credential of any kind.
    expect(registry).toHaveLength(32);
    for (const request of registry) {
      expect(request.headers["PRIVATE-TOKEN"]).toBeUndefined();
      expect(request.headers["JOB-TOKEN"]).toBeUndefined();
      expect(request.headers["Authorization"]).toBeUndefined();
    }
  });
});

describe("report-default-branch — a transient GitLab read", () => {
  it("fails after three attempts with the call, attempts and last answer", async () => {
    const { code, whole, stub } = await run({ branchStatus: 503 });
    expect(code).toBe(1);
    expect(whole).toContain("could not read main");
    expect(whole).toContain("GET /projects/102/repository/branches/main");
    expect(whole).toContain("503");
    expect(whole).toContain("(after 3 attempts)");
    expect(stub.urls.filter((u) => u.includes("/repository/branches/")))
      .toHaveLength(3);
  });

  it("lets a branch read recovered on retry print the normal line with one trace line", async () => {
    const stub = stubFetch({
      headPipelines: HEAD,
      failedPipelines: RED,
      jobs: TEST_NODE_FAILED,
    });
    let failedOnce = false;
    const flaky = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = String(input);
      if (!failedOnce && url.includes("/repository/branches/")) {
        failedOnce = true;
        return new Response("busy", {
          status: 503,
          statusText: "Service Unavailable",
        });
      }
      return stub.fetchImpl(input, init);
    }) as typeof fetch;
    const { log, logError, lines } = capture();
    const waits: number[] = [];
    const code = await main({
      env: ENV,
      fetchImpl: flaky,
      registryFetchImpl: stub.fetchImpl,
      now: new Date("2026-11-13T02:03:00Z"),
      log,
      logError,
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0.5,
    });
    expect(code).toBe(0);
    expect(lines).toContain(
      "default-branch: sha=fcb952f4 head=17412 success" +
        " | last-red=17411 test-node (9 x TS2451) 4h40m ago | fleet=16/16",
    );
    const traces = lines.filter((l) => l.startsWith("gitlab read retry:"));
    expect(traces).toEqual([
      "gitlab read retry: GET /projects/102/repository/branches/main" +
      " attempt 1/3 failed with 503 Service Unavailable; waiting 2500ms",
    ]);
    expect(waits).toEqual([2_500]);
  });
});

describe("report-default-branch — a trace body that times out mid-read", () => {
  function erroredTraceBody(): Response {
    const error = new Error("The operation was aborted due to timeout");
    error.name = "TimeoutError";
    return new Response(
      new ReadableStream<Uint8Array>({
        start(controller) {
          controller.error(error);
        },
      }),
      { status: 200 },
    );
  }

  it("retries the trace read and finishes the line with one trace line", async () => {
    const stub = stubFetch({
      headPipelines: HEAD,
      failedPipelines: RED,
      jobs: TEST_NODE_FAILED,
    });
    let traceFailedOnce = false;
    const flaky = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      if (!traceFailedOnce && String(input).includes("/trace")) {
        traceFailedOnce = true;
        return erroredTraceBody();
      }
      return stub.fetchImpl(input, init);
    }) as typeof fetch;
    const { log, logError, lines } = capture();
    const waits: number[] = [];
    const code = await main({
      env: ENV,
      fetchImpl: flaky,
      registryFetchImpl: stub.fetchImpl,
      now: new Date("2026-11-13T02:03:00Z"),
      log,
      logError,
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0.5,
    });
    expect(code).toBe(0);
    expect(lines).toContain(
      "default-branch: sha=fcb952f4 head=17412 success" +
        " | last-red=17411 test-node (9 x TS2451) 4h40m ago | fleet=16/16",
    );
    const traces = lines.filter((l) => l.startsWith("gitlab read retry:"));
    expect(traces).toEqual([
      "gitlab read retry: GET /projects/102/jobs/85146/trace" +
      " attempt 1/3 failed with The operation was aborted due to timeout;" +
      " waiting 2500ms",
    ]);
    expect(waits).toEqual([2_500]);
  });

  it("names the call, attempts and last failure when the trace body always times out", async () => {
    const stub = stubFetch({
      headPipelines: HEAD,
      failedPipelines: RED,
      jobs: TEST_NODE_FAILED,
    });
    const refusing = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      if (String(input).includes("/trace")) return erroredTraceBody();
      return stub.fetchImpl(input, init);
    }) as typeof fetch;
    const { log, logError, lines } = capture();
    const waits: number[] = [];
    const code = await main({
      env: ENV,
      fetchImpl: refusing,
      registryFetchImpl: stub.fetchImpl,
      now: new Date("2026-11-13T02:03:00Z"),
      log,
      logError,
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0.5,
    });
    expect(code).toBe(0);
    expect(lines.join("\n")).toContain(
      "last-red=17411 test-node (no count: GET /projects/102/jobs/85146/trace:" +
        " The operation was aborted due to timeout (after 3 attempts))",
    );
    expect(waits).toEqual([2_500, 8_500]);
    expect(lines.filter((l) => l.startsWith("gitlab read retry:")))
      .toHaveLength(2);
  });
});
