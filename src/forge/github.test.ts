import { generateKeyPairSync, createVerify } from "node:crypto";
import { describe, expect, it } from "vitest";
import { appJwt, installationTokenSource } from "../github/app-auth.ts";
import { githubPages, nextLink } from "../github/http.ts";
import { fromGitHubLabel, gitHubLabelsInText, toGitHubLabel } from "./github-labels.ts";
import {
  changeFromGitHub,
  ciStatus,
  combineRuns,
  GitHubForge,
  type GitHubPull,
} from "./github.ts";

type Call = { method: string; url: string; body?: unknown; headers: Record<string, string> };

/** A fetch that answers by `METHOD path` (query included) and records calls. */
type Answer = { status?: number; body?: unknown; link?: string };

function fakeFetch(routes: Record<string, unknown>) {
  const calls: Call[] = [];
  const fn = ((input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const call: Call = {
      method: init.method ?? "GET",
      url: url.pathname + url.search,
      ...(init.body ? { body: JSON.parse(init.body as string) } : {}),
      headers: init.headers as Record<string, string>,
    };
    calls.push(call);
    const key = `${call.method} ${call.url}`;
    const route = routes[key];
    if (route === undefined) {
      return Promise.resolve(new Response(`no route ${key}`, { status: 404 }));
    }
    const answer = typeof route === "function"
      ? (route as (c: Call) => Answer)(call)
      : { body: route };
    return Promise.resolve(
      new Response(
        typeof answer.body === "string" ? answer.body : JSON.stringify(answer.body ?? null),
        {
          status: answer.status ?? 200,
          headers: answer.link ? { link: answer.link } : {},
        },
      ),
    );
  }) as unknown as typeof fetch;
  return { fn, calls };
}

const PR: GitHubPull = {
  number: 7,
  id: 700,
  node_id: "PR_7",
  title: "Add thing",
  body: "desc",
  state: "open",
  merged_at: null,
  draft: true,
  html_url: "https://github.com/acme/app/pull/7",
  user: { id: 1, login: "alice" },
  labels: [{ name: "status:draft" }, { name: "kit:task" }, { name: "bug" }],
  head: { ref: "feature", sha: "abc123" },
  base: { ref: "main" },
  mergeable: true,
  mergeable_state: "clean",
};

function forge(routes: Parameters<typeof fakeFetch>[0]) {
  const fake = fakeFetch(routes);
  return {
    forge: new GitHubForge({ repo: "acme/app", token: "t", fetchFn: fake.fn }),
    calls: fake.calls,
  };
}

describe("github labels", () => {
  it("writes scopes with one colon and reads them back with two", () => {
    expect(toGitHubLabel("status::draft")).toBe("status:draft");
    expect(toGitHubLabel("bug")).toBe("bug");
    expect(fromGitHubLabel("status:draft")).toBe("status::draft");
    expect(fromGitHubLabel("bug")).toBe("bug");
    expect(fromGitHubLabel("a::b")).toBe("a::b");
    expect(fromGitHubLabel(toGitHubLabel("human::question"))).toBe(
      "human::question",
    );
  });

  it("spells agency's labels as GitHub shows them in prose", () => {
    expect(gitHubLabelsInText("Setting `status::deploy-approved` on a kit::task."))
      .toBe("Setting `status:deploy-approved` on a kit:task.");
    expect(gitHubLabelsInText("human::question is open; std::vector stays")).toBe(
      "human:question is open; std::vector stays",
    );
  });
});

describe("changeFromGitHub", () => {
  it("maps a pull request to a change", () => {
    expect(changeFromGitHub(PR)).toEqual({
      number: 7,
      id: 700,
      title: "Add thing",
      description: "desc",
      state: "open",
      author: { id: 1, username: "alice" },
      labels: ["status::draft", "kit::task", "bug"],
      draft: true,
      url: "https://github.com/acme/app/pull/7",
      sourceBranch: "feature",
      targetBranch: "main",
      headSha: "abc123",
      hasConflicts: false,
      mergedAt: null,
      mergeStatus: "mergeable",
    });
  });

  it("reads a closed pull request with merged_at as merged", () => {
    const change = changeFromGitHub({
      ...PR,
      state: "closed",
      merged_at: "2026-12-19T10:00:00Z",
      mergeable_state: "dirty",
    });
    expect(change.state).toBe("merged");
    expect(change.hasConflicts).toBe(true);
    expect(change.mergeStatus).toBe("conflict");
  });
});

describe("ci status", () => {
  it("speaks GitLab's pipeline words", () => {
    expect(ciStatus({ status: "completed", conclusion: "success" })).toBe("success");
    expect(ciStatus({ status: "completed", conclusion: "failure" })).toBe("failed");
    expect(ciStatus({ status: "completed", conclusion: "timed_out" })).toBe("failed");
    expect(ciStatus({ status: "completed", conclusion: "skipped" })).toBe("skipped");
    expect(ciStatus({ status: "in_progress", conclusion: null })).toBe("running");
    expect(ciStatus({ status: "queued", conclusion: null })).toBe("pending");
  });

  it("combines one commit's runs: red wins, then running", () => {
    expect(combineRuns([])).toBeNull();
    expect(combineRuns([
      { id: 1, status: "completed", conclusion: "success" },
      { id: 2, status: "completed", conclusion: "failure", html_url: "u2" },
    ])).toEqual({ id: 2, status: "failed", url: "u2" });
    expect(combineRuns([
      { id: 1, status: "completed", conclusion: "success" },
      { id: 3, status: "in_progress", conclusion: null },
    ])?.status).toBe("running");
    expect(combineRuns([
      { id: 1, status: "completed", conclusion: "success" },
      { id: 4, status: "completed", conclusion: "skipped" },
    ])?.status).toBe("success");
    expect(combineRuns([
      { id: 4, status: "completed", conclusion: "skipped" },
    ])?.status).toBe("skipped");
  });
});

describe("latest default-branch pipeline", () => {
  it("reads the newest workflow run on the default branch", async () => {
    const { forge: gh, calls } = forge({
      "GET /repos/acme/app": {
        full_name: "acme/app",
        default_branch: "main",
        html_url: "https://github.com/acme/app",
      },
      "GET /repos/acme/app/actions/runs?branch=main&per_page=1": {
        workflow_runs: [
          {
            id: 22,
            status: "completed",
            conclusion: "failure",
            html_url: "https://github.com/acme/app/actions/runs/22",
          },
        ],
      },
    });
    expect(await gh.latestDefaultBranchPipeline()).toEqual({
      id: 22,
      status: "failed",
      url: "https://github.com/acme/app/actions/runs/22",
    });
    expect(calls.map((c) => c.url)).toContain(
      "/repos/acme/app/actions/runs?branch=main&per_page=1",
    );
  });
});

describe("http", () => {
  it("follows Link headers", async () => {
    const routes = fakeFetch({
      "GET /repos/acme/app/pulls?per_page=100": () => ({
        body: [1, 2],
        link: '<https://api.github.com/repos/acme/app/pulls?per_page=100&page=2>; rel="next"',
      }),
      "GET /repos/acme/app/pulls?per_page=100&page=2": () => ({ body: [3] }),
    });
    expect(
      await githubPages({ token: "t", fetchFn: routes.fn }, "/repos/acme/app/pulls"),
    ).toEqual([1, 2, 3]);
    expect(routes.calls[0]?.headers.authorization).toBe("Bearer t");
    expect(nextLink(null)).toBeNull();
  });
});

describe("app auth", () => {
  const { privateKey, publicKey } = generateKeyPairSync("rsa", {
    modulusLength: 2048,
    privateKeyEncoding: { type: "pkcs1", format: "pem" },
    publicKeyEncoding: { type: "spki", format: "pem" },
  });

  it("signs an RS256 JWT issued by the App", () => {
    const jwt = appJwt({ appId: "42", privateKey }, 1_000_000_000);
    const [h, p, s] = jwt.split(".");
    const payload = JSON.parse(Buffer.from(p!, "base64url").toString());
    expect(payload).toEqual({ iat: 999_940, exp: 1_000_540, iss: "42" });
    const verify = createVerify("RSA-SHA256");
    verify.update(`${h}.${p}`);
    expect(verify.verify(publicKey, Buffer.from(s!, "base64url"))).toBe(true);
  });

  it("caches the installation token until 40 minutes before it expires", async () => {
    let now = Date.parse("2026-12-19T10:00:00Z");
    let minted = 0;
    const { fn } = fakeFetch({
      "GET /repos/acme/app/installation": { id: 9 },
      "POST /app/installations/9/access_tokens": () => {
        minted++;
        return {
          status: 201,
          body: { token: `tok${minted}`, expires_at: "2026-12-19T11:00:00Z" },
        };
      },
    });
    const source = installationTokenSource(
      { fetchFn: fn },
      { appId: "42", privateKey },
      "acme/app",
      () => now,
    );
    const [a, b] = await Promise.all([source(), source()]);
    expect([a, b]).toEqual(["tok1", "tok1"]);
    now = Date.parse("2026-12-19T10:19:00Z");
    expect(await source()).toBe("tok1");
    now = Date.parse("2026-12-19T10:21:00Z");
    expect(await source()).toBe("tok2");
  });
});

describe("GitHubForge", () => {
  it("writes the whole label list with GitHub's label names", async () => {
    const { forge: f, calls } = forge({
      "PUT /repos/acme/app/issues/7/labels": [],
    });
    await f.updateChange(7, { labels: ["status::ready", "kit::task"] });
    expect(calls).toHaveLength(1);
    expect(calls[0]?.body).toEqual({ labels: ["status:ready", "kit:task"] });
  });

  it("undrafts through GraphQL", async () => {
    const { forge: f, calls } = forge({
      "PATCH /repos/acme/app/pulls/7": PR,
      "GET /repos/acme/app/pulls/7": PR,
      "POST /graphql": { data: { markPullRequestReadyForReview: {} } },
    });
    await f.updateChange(7, { title: "Add thing", draft: false });
    expect(calls.map((c) => `${c.method} ${c.url}`)).toEqual([
      "PATCH /repos/acme/app/pulls/7",
      "GET /repos/acme/app/pulls/7",
      "POST /graphql",
    ]);
    const body = calls[2]?.body as { query: string; variables: unknown };
    expect(body.query).toContain("markPullRequestReadyForReview");
    expect(body.variables).toEqual({ id: "PR_7" });
  });

  it("enables auto-merge at the head it read when the merge is blocked", async () => {
    const { forge: f, calls } = forge({
      "PUT /repos/acme/app/pulls/7/merge": () => ({
        status: 405,
        body: { message: "Required status check is expected" },
      }),
      "GET /repos/acme/app/pulls/7": PR,
      "POST /graphql": { data: { enablePullRequestAutoMerge: {} } },
    });
    await f.mergeChange(7, { whenChecksPass: true, sha: "abc123" });
    expect(calls[0]?.method).toBe("PUT");
    const body = calls[2]?.body as { query: string; variables: unknown };
    expect(body.query).toContain("enablePullRequestAutoMerge");
    expect(body.variables).toEqual({ id: "PR_7", oid: "abc123" });
  });

  it("merges now with a merge commit", async () => {
    const { forge: f, calls } = forge({
      "PUT /repos/acme/app/pulls/7/merge": { merged: true },
      "GET /repos/acme/app/pulls/7": { ...PR, state: "closed", merged_at: "2026-12-19T10:00:00Z" },
    });
    const change = await f.mergeChange(7, { sha: "abc123" });
    expect(calls[0]?.body).toEqual({ merge_method: "merge", sha: "abc123" });
    expect(change.state).toBe("merged");
  });

  it("creates a label, or updates it when it exists", async () => {
    const { forge: f, calls } = forge({
      "PATCH /repos/acme/app/labels/status%3Adraft": () => ({ status: 404, body: {} }),
      "POST /repos/acme/app/labels": () => ({ status: 201, body: {} }),
    });
    expect(
      await f.upsertLabel({ name: "status::draft", color: "#aabbcc", description: "d" }),
    ).toBe("created");
    expect(calls[1]?.body).toEqual({
      name: "status:draft",
      color: "aabbcc",
      description: "d",
    });
  });

  it("maps reactions both ways and reads 200 as a duplicate", async () => {
    const { forge: f, calls } = forge({
      "POST /repos/acme/app/issues/comments/5/reactions": () => ({ status: 200, body: {} }),
      "GET /repos/acme/app/issues/7/reactions?per_page=100": [
        { content: "rocket", user: { login: "bot" } },
      ],
    });
    expect(await f.addReaction({ change: 7, noteId: 5, name: "white_check_mark" }))
      .toEqual({ duplicate: true });
    expect(calls[0]?.body).toEqual({ content: "rocket" });
    expect(await f.listReactions({ change: 7 })).toEqual([
      { name: "white_check_mark", user: { username: "bot" } },
    ]);
  });

  it("lists the pull requests opened since a time, in any state", async () => {
    const { forge: gh } = forge({
      "GET /repos/acme/app/pulls?state=all&sort=created&direction=desc&per_page=100": [
        { ...PR, number: 9, created_at: "2026-12-30T08:00:00Z" },
        { ...PR, number: 8, state: "closed", created_at: "2026-12-30T00:00:00Z" },
        { ...PR, number: 7, created_at: "2026-12-29T23:59:59Z" },
      ],
    });
    const opened = await gh.listChangesCreatedSince("2026-12-30T00:00:00Z");
    expect(opened.map((c) => c.number)).toEqual([9, 8]);
  });

  it("reads a missing file as null", async () => {
    const { forge: f, calls } = forge({
      "GET /repos/acme/app/contents/.slopkit/config.ts?ref=main": "export default {}",
    });
    expect(await f.getFile(".slopkit/config.ts", "main")).toBe("export default {}");
    expect(calls[0]?.headers.accept).toBe("application/vnd.github.raw");
    expect(await f.getFile("nope.ts", "main")).toBeNull();
  });

  it("reads the newest commit's workflow runs as one CI run", async () => {
    const { forge: f } = forge({
      "GET /repos/acme/app/pulls/7": PR,
      "GET /repos/acme/app/actions/runs?head_sha=abc123&per_page=100": {
        workflow_runs: [
          { id: 1, status: "completed", conclusion: "success", html_url: "u1" },
        ],
      },
    });
    expect(await f.listCiRuns(7)).toEqual([{ id: 1, status: "success", url: "u1" }]);
  });

  it("has no job listing, so a failed run keeps its failed reading", () => {
    const { forge: f } = forge({});
    expect("listCiRunJobs" in f).toBe(false);
  });

  it("commits files through the Git data API", async () => {
    const { forge: f, calls } = forge({
      "GET /repos/acme/app/git/ref/heads/feature": { object: { sha: "p1" } },
      "GET /repos/acme/app/git/commits/p1": { tree: { sha: "t1" } },
      "POST /repos/acme/app/git/trees": () => ({ status: 201, body: { sha: "t2" } }),
      "POST /repos/acme/app/git/commits": () => ({ status: 201, body: { sha: "c2" } }),
      "PATCH /repos/acme/app/git/refs/heads/feature": {},
    });
    await f.commitFiles({
      branch: "feature",
      commitMessage: "m",
      actions: [
        { action: "update", filePath: "a.md", content: "x" },
        { action: "delete", filePath: "b.md" },
      ],
    });
    expect(calls[2]?.body).toEqual({
      base_tree: "t1",
      tree: [
        { path: "a.md", mode: "100644", type: "blob", content: "x" },
        { path: "b.md", mode: "100644", type: "blob", sha: null },
      ],
    });
    expect(calls[3]?.body).toEqual({ message: "m", tree: "t2", parents: ["p1"] });
    expect(calls[4]?.body).toEqual({ sha: "c2" });
  });

  it("reads a change's context in agency's words", async () => {
    const { forge: f } = forge({
      "GET /repos/acme/app/pulls/7": PR,
      "GET /repos/acme/app/issues/7/events?per_page=100": [
        {
          event: "labeled",
          created_at: "2026-12-19T09:00:00Z",
          label: { name: "status:draft" },
          actor: { login: "agency-planner[bot]", type: "Bot" },
        },
        { event: "assigned", created_at: "2026-12-19T09:01:00Z" },
      ],
      "GET /repos/acme/app/issues/7/comments?per_page=100": [
        { id: 1, body: "hi", created_at: "2026-12-19T09:02:00Z", user: { login: "alice" } },
      ],
      "GET /repos/acme/app/pulls/7/comments?per_page=100": [
        {
          id: 2,
          body: "nit",
          created_at: "2026-12-19T09:03:00Z",
          user: { login: "bob" },
          path: "src/a.ts",
          line: 4,
        },
      ],
      "GET /repos/acme/app/pulls/7/reviews?per_page=100": [],
      "GET /repos/acme/app/pulls/7/commits?per_page=100": [
        {
          sha: "abcdef1234",
          commit: { message: "first\n\nbody", author: { name: "A", date: "d1" } },
        },
      ],
    });
    const ctx = await f.readChangeContext(7);
    expect(ctx.labelEvents).toEqual([{
      action: "add",
      label: "status::draft",
      createdAt: "2026-12-19T09:00:00Z",
      user: { username: "agency-planner[bot]", bot: true },
    }]);
    expect(ctx.notes.map((n) => [n.id, n.location])).toEqual([
      [2, "src/a.ts:4"],
      [1, undefined],
    ]);
    expect(ctx.mr.labels).toEqual(["status::draft", "kit::task", "bug"]);
    expect(ctx.commits).toEqual([
      { shortId: "abcdef12", title: "first", authoredDate: "d1", authorName: "A" },
    ]);
  });

  it("publishes a verdict as a commit status", async () => {
    const { forge: f, calls } = forge({
      "POST /repos/acme/app/statuses/abc123": () => ({ status: 201, body: {} }),
    });
    await f.setCommitCheck({
      sha: "abc123",
      name: "agency/review",
      state: "failure",
      description: "The reviewer requested changes",
      url: "https://github.com/acme/app/pull/7",
    });
    expect(calls[0]?.body).toEqual({
      state: "failure",
      context: "agency/review",
      description: "The reviewer requested changes",
      target_url: "https://github.com/acme/app/pull/7",
    });
  });
});
