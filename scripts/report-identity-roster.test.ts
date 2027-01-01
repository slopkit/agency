import { describe, expect, it } from "vitest";
import { AGENT_IDENTITIES } from "../src/agents/identities.ts";
import { accessForRole } from "./ensure-agent-identities.ts";
import {
  main,
  ROSTER_ISSUE_TITLE,
  ROSTER_LABEL,
  type RunOptions,
} from "./report-identity-roster.ts";

const NOW = new Date("2026-12-19T03:00:00Z");
const SECRET_VALUE = "super-secret-token-value";

const DECLARED_ORDER = AGENT_IDENTITIES.map((identity) => identity.username);

function idFor(username: string): number {
  const index = AGENT_IDENTITIES.findIndex((i) => i.username === username);
  return index < 0 ? 999 : 1000 + index;
}

function json(
  body: unknown,
  status = 200,
  headers: Record<string, string> = {},
): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json", ...headers },
  });
}

type StoredIssue = {
  iid: number;
  description: string | null;
  labels: string[];
  state: "opened" | "closed";
};

type StubOptions = {
  /** Usernames whose exact lookup answers with no user. */
  absent?: string[];
  /** Custom lookup answer for one username; undefined falls back to the default. */
  lookup?: (username: string) => unknown[] | undefined;
  /** Highest group level per username; defaults to the declared ladder. */
  groupLevels?: Record<string, number>;
  /** Direct project level keyed `${username}:${project}`; defaults to declared. */
  projectLevels?: Record<string, number>;
  /** Replaces the single default member page with explicit pages. */
  memberPages?: unknown[][];
  /** Answer the group member read with this status instead of members. */
  memberStatus?: number;
  /** Answer user lookups with this status. */
  userStatus?: number;
  /** Status per token variable key; any key absent answers 200 with a value. */
  variableStatus?: Record<string, number>;
  existingIssues?: Array<{
    iid: number;
    description: string | null;
    labels?: string[];
    state?: "opened" | "closed";
  }>;
};

function stubFetch(opts: StubOptions) {
  const urls: string[] = [];
  const writes: Array<{ method: string; path: string; body: unknown }> = [];
  const notes: Array<{ iid: number; body: string }> = [];
  const knownLabels = new Set<string>();
  const issues: StoredIssue[] = (opts.existingIssues ?? []).map((issue) => ({
    iid: issue.iid,
    description: issue.description,
    labels: issue.labels ?? [],
    state: issue.state ?? "opened",
  }));
  let nextIid = issues.reduce((max, issue) => Math.max(max, issue.iid), 0) + 1;

  const memberRows = () =>
    AGENT_IDENTITIES.map((identity) => ({
      id: idFor(identity.username),
      access_level: opts.groupLevels?.[identity.username] ??
        accessForRole(identity.role).group,
    }));

  const fetchImpl = async (input: string | URL | Request, init?: RequestInit) => {
    const url = new URL(String(input));
    const method = (init?.method ?? "GET").toUpperCase();
    const path = url.pathname + url.search;
    urls.push(`${method} ${path}`);

    if (url.pathname.endsWith("/users")) {
      if (opts.userStatus) return new Response("boom", { status: opts.userStatus });
      const username = url.searchParams.get("username") ?? "";
      const custom = opts.lookup?.(username);
      if (custom !== undefined) return json(custom);
      if (
        opts.absent?.includes(username) ||
        !DECLARED_ORDER.includes(username)
      ) {
        return json([]);
      }
      return json([{ id: idFor(username), username }]);
    }

    if (url.pathname.endsWith("/groups/slopkit/members/all")) {
      if (opts.memberStatus) {
        return new Response("boom", { status: opts.memberStatus });
      }
      if (opts.memberPages) {
        const page = Number(url.searchParams.get("page") ?? "1");
        const rows = opts.memberPages[page - 1] ?? [];
        const next = page < opts.memberPages.length ? String(page + 1) : "";
        return json(
          rows,
          200,
          next ? { "x-next-page": next, "x-per-page": "100" } : {},
        );
      }
      return json(memberRows());
    }

    if (url.pathname.includes("/groups/slopkit/variables/")) {
      const key = decodeURIComponent(url.pathname.split("/").at(-1) ?? "");
      const status = opts.variableStatus?.[key] ?? 200;
      if (status !== 200) return new Response("{}", { status });
      return json({ key, value: SECRET_VALUE });
    }

    if (url.pathname.includes("/projects/") && url.pathname.includes("/members/all/")) {
      const match = /\/projects\/([^/]+)\/members\/all\/(\d+)$/.exec(url.pathname);
      const project = decodeURIComponent(match?.[1] ?? "");
      const userId = Number(match?.[2]);
      const username = AGENT_IDENTITIES.find((i) => idFor(i.username) === userId)
        ?.username;
      if (!username) return new Response("{}", { status: 404 });
      const override = opts.projectLevels?.[`${username}:${project}`];
      const role = AGENT_IDENTITIES.find((i) => i.username === username)!.role;
      const declared = accessForRole(role).projects[project];
      if (override === undefined && declared === undefined) {
        return new Response("{}", { status: 404 });
      }
      return json({ access_level: override ?? declared });
    }

    if (url.pathname.endsWith("/issues") && method === "GET") {
      const labelFilter = url.searchParams.get("labels") ?? "";
      const wanted = labelFilter ? labelFilter.split(",") : [];
      const open = issues
        .filter((issue) => issue.state === "opened")
        .filter((issue) => wanted.every((label) => issue.labels.includes(label)))
        .sort((a, b) => b.iid - a.iid)
        .map((issue) => ({ iid: issue.iid, description: issue.description }));
      return json(open);
    }

    if (url.pathname.endsWith("/labels") && method === "POST") {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      knownLabels.add(body.name);
      writes.push({ method, path, body });
      return json({ name: body.name }, 201);
    }

    if (url.pathname.includes("/labels/") && method === "GET") {
      const name = decodeURIComponent(url.pathname.split("/labels/")[1] ?? "");
      if (!knownLabels.has(name)) return new Response("{}", { status: 404 });
      return json({ name });
    }

    if (url.pathname.endsWith("/issues") && method === "POST") {
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      // GitLab drops labels it has not been told about; only labels created
      // through POST /labels survive on the issue.
      const labels = String(body.labels ?? "")
        .split(",")
        .filter((label) => label !== "" && knownLabels.has(label));
      const issue: StoredIssue = {
        iid: nextIid++,
        description: body.description ?? null,
        labels,
        state: "opened",
      };
      issues.push(issue);
      writes.push({ method, path, body });
      return json({ iid: issue.iid }, 201);
    }

    const noteMatch = /\/issues\/(\d+)\/notes$/.exec(url.pathname);
    if (noteMatch && method === "POST") {
      const iid = Number(noteMatch[1]);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      notes.push({ iid, body: body.body });
      writes.push({ method, path, body });
      return json({ id: notes.length }, 201);
    }

    const issueMatch = /\/issues\/(\d+)$/.exec(url.pathname);
    if (issueMatch && method === "PUT") {
      const iid = Number(issueMatch[1]);
      const body = init?.body ? JSON.parse(String(init.body)) : {};
      const issue = issues.find((candidate) => candidate.iid === iid)!;
      if (body.description !== undefined) issue.description = body.description;
      if (body.state_event === "close") issue.state = "closed";
      writes.push({ method, path, body });
      return json({ iid }, 200);
    }

    throw new Error(`unexpected request ${method} ${path}`);
  };

  return {
    fetchImpl: fetchImpl as typeof fetch,
    urls,
    writes,
    notes,
    issues,
  };
}

type Stub = ReturnType<typeof stubFetch>;

async function runOn(
  stub: Stub,
  override: Partial<RunOptions> = {},
  env: Record<string, string | undefined> = {},
) {
  const lines: string[] = [];
  const errors: string[] = [];
  const code = await main({
    args: [],
    env: {
      GITLAB_TOKEN: "t",
      GITLAB_PROJECT: "slopkit/agency",
      ...env,
    },
    fetchImpl: stub.fetchImpl,
    now: NOW,
    log: (line) => lines.push(String(line)),
    logError: (line) => errors.push(String(line)),
    sleep: async () => {},
    random: () => 0,
    ...override,
  });
  return { code, lines, errors };
}

async function run(opts: StubOptions = {}) {
  const stub = stubFetch(opts);
  const result = await runOn(stub);
  return { ...result, stub };
}

function rosterLines(lines: string[]) {
  return lines.filter((line) => line.startsWith("roster "));
}

const STEWARD_MATCHED =
  "roster bot-steward: user=present group=20/20" +
  " projects=slopkit/agency:40/40,slopkit/kit-memory:40/40," +
  "slopkit/kit-memory-flat-wiki:40/40,slopkit/kit-memory-tiered:40/40" +
  " token=present";

describe("report-identity-roster — one line per declared role", () => {
  it("prints a line for every declared role and opens no issue when all match", async () => {
    const { code, lines, errors, stub } = await run();
    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(rosterLines(lines)).toHaveLength(AGENT_IDENTITIES.length);
    expect(lines).toContain(STEWARD_MATCHED);
    expect(lines).toContain(
      `identity-roster: group=slopkit roles=${AGENT_IDENTITIES.length} findings=0`,
    );
    expect(lines).toContain("issue: none");
    expect(stub.issues).toEqual([]);
    expect(stub.writes).toEqual([]);
  });

  it("notes a live level above declared and never files it", async () => {
    const { code, lines, stub } = await run({
      groupLevels: { "bot-developer": 50 },
      projectLevels: { "bot-steward:slopkit/agency": 50 },
    });
    expect(code).toBe(0);
    expect(lines).toContain(
      "roster bot-developer: user=present group=50/40 token=present notes=group:50>40",
    );
    expect(lines).toContain(
      "roster bot-steward: user=present group=20/20" +
        " projects=slopkit/agency:50/40,slopkit/kit-memory:40/40," +
        "slopkit/kit-memory-flat-wiki:40/40,slopkit/kit-memory-tiered:40/40" +
        " token=present notes=project:slopkit/agency:50>40",
    );
    expect(lines).toContain(
      `identity-roster: group=slopkit roles=${AGENT_IDENTITIES.length} findings=0`,
    );
    expect(lines).toContain("issue: none");
    expect(stub.issues).toEqual([]);
  });

  it("reports a role below its declared group and project levels as findings", async () => {
    const { code, lines, stub } = await run({
      groupLevels: { "bot-developer": 30 },
      projectLevels: { "bot-steward:slopkit/kit-memory": 30 },
    });
    expect(code).toBe(0);
    expect(lines).toContain(
      "roster bot-developer: user=present group=30/40 token=present findings=group:30<40",
    );
    expect(stub.issues).toHaveLength(1);
    const issue = stub.issues[0];
    expect(issue.labels).toEqual([ROSTER_LABEL]);
    expect(issue.description).toContain(
      "`bot-developer` group level 30 is below declared 40",
    );
    expect(issue.description).toContain(
      "`bot-steward` slopkit/kit-memory level 30 is below declared 40",
    );
    expect(issue.description).toContain(
      "<!-- roster:bot-developer:group:30<40 |" +
        " bot-steward:project:slopkit/kit-memory:30<40 -->",
    );
  });
});

describe("report-identity-roster — absence and the ledger issue", () => {
  it("marks an absent role, keeps the job green, and opens one ledger issue", async () => {
    const { code, lines, stub } = await run({ absent: ["bot-indexer"] });
    expect(code).toBe(0);
    expect(lines).toContain(
      "roster bot-indexer: user=absent group=0/40 token=present findings=user=absent",
    );
    expect(lines).toContain("issue: created #1");
    expect(stub.issues).toHaveLength(1);
    const issue = stub.issues[0];
    expect(issue.labels).toEqual([ROSTER_LABEL]);
    expect(issue.description).toContain("`bot-indexer` is declared and absent");
    expect(issue.description).toContain("<!-- roster:bot-indexer:absent -->");
    // The label must be created before the issue that carries it, or GitLab
    // drops it and the next run opens a second issue.
    const labelCreate = stub.writes.findIndex((w) =>
      w.method === "POST" && w.path.endsWith("/labels")
    );
    const issueCreate = stub.writes.findIndex((w) =>
      w.method === "POST" && w.path.endsWith("/issues")
    );
    expect(labelCreate).toBeGreaterThanOrEqual(0);
    expect(issueCreate).toBeGreaterThan(labelCreate);
    expect(stub.writes[issueCreate].body).toMatchObject({
      title: ROSTER_ISSUE_TITLE,
      labels: ROSTER_LABEL,
    });
    const everything = JSON.stringify({ lines, writes: stub.writes });
    expect(everything).not.toContain(SECRET_VALUE);
  });

  it("treats a lookup that returns only a different username as absent", async () => {
    const { code, lines, stub } = await run({
      lookup: (username) =>
        username === "bot-indexer"
          ? [{ id: 900, username: "bot-indexer-legacy" }]
          : undefined,
    });
    expect(code).toBe(0);
    expect(lines).toContain(
      "roster bot-indexer: user=absent group=0/40 token=present findings=user=absent",
    );
    expect(stub.issues[0].description).toContain("`bot-indexer`");
  });

  it("finds every declared role when the member list spans more than one page", async () => {
    const filler = Array.from({ length: 100 }, (_, i) => ({
      id: i + 1,
      access_level: 20,
    }));
    const declared = AGENT_IDENTITIES.map((identity) => ({
      id: idFor(identity.username),
      access_level: accessForRole(identity.role).group,
    }));
    const { code, lines, stub } = await run({
      memberPages: [filler, declared],
    });
    expect(code).toBe(0);
    expect(rosterLines(lines)).toHaveLength(AGENT_IDENTITIES.length);
    expect(lines).toContain(STEWARD_MATCHED);
    expect(lines).toContain(
      `identity-roster: group=slopkit roles=${AGENT_IDENTITIES.length} findings=0`,
    );
    expect(
      stub.urls.some((url) =>
        url.includes("members/all") && url.includes("page=2")
      ),
    ).toBe(true);
    expect(stub.issues).toEqual([]);
  });

  it("re-runs with an unchanged finding set without commenting or opening a second issue", async () => {
    const options: StubOptions = { absent: ["bot-indexer"] };
    const stub = stubFetch(options);
    const first = await runOn(stub);
    expect(first.code).toBe(0);
    expect(stub.issues).toHaveLength(1);

    const second = await runOn(stub);
    expect(second.code).toBe(0);
    expect(second.lines).toContain("issue: unchanged #1");
    expect(stub.issues).toHaveLength(1);
    expect(stub.notes).toEqual([]);
    expect(stub.writes.filter((w) => w.path.endsWith("/labels"))).toHaveLength(1);
  });

  it("comments and rewrites the issue when the finding set changes", async () => {
    const options: StubOptions = { absent: ["bot-indexer"] };
    const stub = stubFetch(options);
    await runOn(stub);
    expect(stub.issues).toHaveLength(1);

    options.absent = [];
    options.groupLevels = { "bot-developer": 30 };
    const changed = await runOn(stub);
    expect(changed.code).toBe(0);
    expect(changed.lines).toContain("issue: commented #1");
    expect(stub.issues).toHaveLength(1);
    expect(stub.notes).toHaveLength(1);
    expect(stub.notes[0].body).toContain("`bot-developer` group level 30");
    expect(stub.issues[0].description).toContain(
      "<!-- roster:bot-developer:group:30<40 -->",
    );
    expect(stub.issues[0].description).not.toContain("bot-indexer");
  });

  it("closes the open issue on the first clean run and opens nothing", async () => {
    const options: StubOptions = { absent: ["bot-indexer"] };
    const stub = stubFetch(options);
    const bad = await runOn(stub);
    expect(bad.lines).toContain("issue: created #1");

    options.absent = [];
    const clean = await runOn(stub);
    expect(clean.code).toBe(0);
    expect(clean.lines).toContain("issue: closed #1");
    expect(stub.issues).toHaveLength(1);
    expect(stub.issues[0].state).toBe("closed");
    expect(
      stub.writes.some((w) =>
        w.method === "PUT" &&
        JSON.stringify(w.body).includes('"state_event":"close"')
      ),
    ).toBe(true);

    const quiet = await runOn(stub);
    expect(quiet.code).toBe(0);
    expect(quiet.lines).toContain("issue: none");
    expect(stub.issues).toHaveLength(1);
  });
});

describe("report-identity-roster — token presence", () => {
  it("prints present, missing and unreadable presence, never a value and never a finding", async () => {
    const { code, lines, stub } = await run({
      variableStatus: { KIT_TOKEN_INDEXER: 403, KIT_TOKEN_GUARDIAN: 404 },
    });
    expect(code).toBe(0);
    expect(lines).toContain(
      "roster bot-indexer: user=present group=40/40 token=unknown",
    );
    expect(lines).toContain(
      "roster bot-guardian: user=present group=40/40 token=missing",
    );
    expect(lines).toContain(
      "roster bot-scaffolder: user=present group=40/40 token=present",
    );
    expect(lines).toContain(
      `identity-roster: group=slopkit roles=${AGENT_IDENTITIES.length} findings=0`,
    );
    expect(stub.issues).toEqual([]);
    const everything = JSON.stringify({
      lines,
      writes: stub.writes,
      notes: stub.notes,
    });
    expect(everything).not.toContain(SECRET_VALUE);
  });
});

describe("report-identity-roster — the roster cannot be read", () => {
  it("exits non-zero and leaves the ledger untouched when the member read fails", async () => {
    const existing = {
      iid: 4,
      description: "<!-- roster:bot-indexer:absent -->\nold body",
      labels: [ROSTER_LABEL],
    };
    const { code, lines, errors, stub } = await run({
      memberStatus: 500,
      existingIssues: [existing],
    });
    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("identity roster unreadable");
    expect(errors.join("\n")).toContain("list group members slopkit: 500");
    expect(rosterLines(lines)).toEqual([]);
    expect(stub.writes).toEqual([]);
    expect(stub.issues[0]).toMatchObject({
      iid: 4,
      description: existing.description,
      state: "opened",
    });
  });

  it("exits non-zero and leaves the ledger untouched when a user lookup fails", async () => {
    const existing = {
      iid: 4,
      description: "<!-- roster:bot-indexer:absent -->\nold body",
      labels: [ROSTER_LABEL],
    };
    const { code, lines, errors, stub } = await run({
      userStatus: 503,
      existingIssues: [existing],
    });
    expect(code).toBe(1);
    expect(errors.join("\n")).toContain("identity roster unreadable");
    expect(errors.join("\n")).toContain("list users bot-");
    expect(rosterLines(lines)).toEqual([]);
    expect(stub.writes).toEqual([]);
    expect(stub.issues[0].state).toBe("opened");
  });

  it("exits non-zero without a token, before reading anything", async () => {
    const stub = stubFetch({});
    const lines: string[] = [];
    const errors: string[] = [];
    const code = await main({
      args: [],
      env: {
        GITLAB_TOKEN: "",
        GITLAB_GROUP_ACCESS_TOKEN: "",
        GITLAB_PROJECT: "slopkit/agency",
      },
      fetchImpl: stub.fetchImpl,
      log: (line) => lines.push(String(line)),
      logError: (line) => errors.push(String(line)),
    });
    expect(code).toBe(1);
    expect(stub.urls).toEqual([]);
    expect(errors.join("\n")).toContain("GITLAB_TOKEN");
  });
});

describe("report-identity-roster — a transient GitLab read", () => {
  it("attempts a token-column 503 three times before reading unknown", async () => {
    const stub = stubFetch({ variableStatus: { KIT_TOKEN_INDEXER: 503 } });
    const { code, lines, errors } = await runOn(stub, {
      sleep: async () => {},
      random: () => 0.5,
    });
    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(lines).toContain(
      "roster bot-indexer: user=present group=40/40 token=unknown",
    );
    const calls = stub.urls.filter((u) =>
      u.includes("/groups/slopkit/variables/KIT_TOKEN_INDEXER")
    );
    expect(calls).toHaveLength(3);
    const traces = lines.filter((l) => l.startsWith("gitlab read retry:"));
    expect(traces.length).toBeGreaterThanOrEqual(2);
    expect(traces[0]).toContain(
      "GET /groups/slopkit/variables/KIT_TOKEN_INDEXER",
    );
    expect(traces[0]).toContain("attempt 1/3");
    expect(traces[0]).toContain("503");
    expect(traces[0]).toContain("waiting 2500ms");
  });

  it("lets a user lookup recovered on retry finish the roster with one trace line", async () => {
    const stub = stubFetch({});
    let failedOnce = false;
    const flaky = (async (
      input: string | URL | Request,
      init?: RequestInit,
    ) => {
      const url = new URL(String(input));
      if (
        !failedOnce && url.pathname.endsWith("/users") &&
        url.searchParams.get("username") === "bot-indexer"
      ) {
        failedOnce = true;
        return new Response("boom", { status: 503 });
      }
      return stub.fetchImpl(input, init);
    }) as typeof fetch;
    const lines: string[] = [];
    const errors: string[] = [];
    const waits: number[] = [];
    const code = await main({
      args: [],
      env: { GITLAB_TOKEN: "t", GITLAB_PROJECT: "slopkit/agency" },
      fetchImpl: flaky,
      now: NOW,
      log: (line) => lines.push(String(line)),
      logError: (line) => errors.push(String(line)),
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0.5,
    });
    expect(code).toBe(0);
    expect(errors).toEqual([]);
    expect(lines).toContain(
      "roster bot-indexer: user=present group=40/40 token=present",
    );
    const traces = lines.filter((l) => l.startsWith("gitlab read retry:"));
    expect(traces).toHaveLength(1);
    expect(traces[0]).toContain("GET /users?username=bot-indexer");
    expect(traces[0]).toContain("attempt 1/3");
    expect(traces[0]).toContain("waiting 2500ms");
    expect(waits).toEqual([2_500]);
  });

  it("names the call, attempts and last answer when a roster read exhausts retries", async () => {
    const waits: number[] = [];
    const stub = stubFetch({ memberStatus: 503 });
    const { code, lines, errors } = await runOn(stub, {
      sleep: async (ms) => {
        waits.push(ms);
      },
      random: () => 0.5,
    });
    expect(code).toBe(1);
    const text = errors.join("\n");
    expect(text).toContain("identity roster unreadable");
    expect(text).toContain("list group members slopkit: 503 boom");
    expect(text).toContain("(after 3 attempts)");
    expect(rosterLines(lines)).toEqual([]);
    expect(waits).toEqual([2_500, 8_500]);
    expect(
      stub.urls.filter((u) => u.includes("/groups/slopkit/members/all")),
    ).toHaveLength(3);
  });
});
