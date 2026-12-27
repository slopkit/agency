import { describe, expect, it } from "vitest";
import { gitHubForge } from "../../forge/github.ts";
import { gitLabForge } from "../../forge/gitlab.ts";
import { createGitLabClient } from "../../gitlab/client.ts";
import { isStartNote } from "../../gitlab/start-note.ts";
import { noStep } from "../step.ts";
import type { ToolContext } from "../types.ts";
import { restartJob } from "./restart-job.ts";

type Job = {
  id: number;
  name: string;
  status: string;
  pipeline: number;
  environment?: string;
  retried?: boolean;
  /** GitLab hands a manual job's retry back unstarted. */
  manual?: boolean;
};

/**
 * A GitLab of one project: merge request !3 with its pipelines, jobs and
 * notes, behind the real client. `finish` ends the newest attempt of a job.
 */
function fakeGitLab() {
  const state = {
    mr: { id: 9, iid: 3, title: "t", state: "opened", labels: [], web_url: "https://gl/3" },
    pipelines: [{ id: 50, sha: "aaa", status: "failed", source: "merge_request_event" }],
    jobs: [
      { id: 100, name: "test-node", status: "failed", pipeline: 50 },
      { id: 101, name: "lint", status: "success", pipeline: 50 },
      { id: 102, name: "stop_review", status: "manual", pipeline: 50 },
    ] as Job[],
    environments: [
      { name: "production", tier: "production" },
      { name: "cloud", tier: "other" },
      { name: "review/x", tier: "development" },
    ],
    notes: [] as Array<{ id: number; body: string; system: boolean; created_at: string }>,
    retries: [] as number[],
    plays: [] as number[],
    /** Status the next retry answers instead of running. */
    retryStatus: 0,
  };
  const json = (body: unknown, status = 200) =>
    Promise.resolve(new Response(JSON.stringify(body), { status }));
  const view = (j: Job) => ({
    id: j.id,
    name: j.name,
    status: j.status,
    web_url: `https://gl/jobs/${j.id}`,
  });
  const fetchFn = ((input: string, init: RequestInit = {}) => {
    const url = new URL(input);
    const path = url.pathname.replace("/api/v4/projects/1", "");
    const method = init.method ?? "GET";
    const body = init.body ? JSON.parse(init.body as string) : {};
    if (url.pathname === "/api/graphql") {
      const id = Number(String(body.variables.job).split("/").pop());
      const job = state.jobs.find((j) => j.id === id);
      return json({
        data: { project: { job: job ? { expandedEnvironmentName: job.environment ?? null } : null } },
      });
    }
    if (path === "") return json({ id: 1, path_with_namespace: "g/p", web_url: "https://gl" });
    if (path === "/merge_requests/3") return json(state.mr);
    if (path === "/merge_requests/3/pipelines") return json(state.pipelines);
    if (path === "/environments") {
      return json(state.environments.filter((e) => e.name === url.searchParams.get("name")));
    }
    if (path === "/merge_requests/3/notes") {
      if (method === "GET") return json(state.notes);
      const note = {
        id: state.notes.length + 1,
        body: String(body.body),
        system: false,
        created_at: `2026-12-27T00:00:0${state.notes.length}Z`,
      };
      state.notes.push(note);
      return json(note, 201);
    }
    const jobs = /^\/pipelines\/(\d+)\/jobs$/.exec(path);
    if (jobs) {
      return json(
        state.jobs.filter((j) => j.pipeline === Number(jobs[1]) && !j.retried).map(view),
      );
    }
    const act = /^\/jobs\/(\d+)\/(retry|play)$/.exec(path);
    if (act && method === "POST") {
      const job = state.jobs.find((j) => j.id === Number(act[1]))!;
      if (act[2] === "play") {
        state.plays.push(job.id);
        job.status = "pending";
        return json(view(job));
      }
      if (state.retryStatus) return json({ message: "Job is not retryable" }, state.retryStatus);
      if (job.retried) return json({ message: "Job is not retryable" }, 403);
      state.retries.push(job.id);
      job.retried = true;
      const next = {
        ...job,
        id: Math.max(...state.jobs.map((j) => j.id)) + 1,
        retried: false,
        status: job.manual ? "manual" : "pending",
      };
      state.jobs.push(next);
      return json(view(next), 201);
    }
    return json({ message: `no route ${method} ${path}` }, 404);
  }) as unknown as typeof fetch;
  const finish = (name: string, status: string) => {
    state.jobs.filter((j) => j.name === name).at(-1)!.status = status;
  };
  /** A fresh context, as a new wake or a new session builds one. */
  const session = (overrides: Partial<ToolContext> = {}): ToolContext => ({
    role: "developer",
    projectId: "1",
    mrIid: 3,
    forge: gitLabForge(createGitLabClient({
      apiUrl: "https://gl/api/v4",
      projectId: "1",
      token: "t",
      fetchFn,
    })),
    getCurrentLabels: () => Promise.resolve([]),
    getLabelEvents: () => Promise.resolve([]),
    applyStatusChange: () => Promise.resolve(),
    ...overrides,
  });
  return { state, finish, session };
}

const why = "Gitaly answered 503 during the clone";
const restart = (ctx: ToolContext, job = "test-node") =>
  restartJob(ctx, { job, reason: why }, noStep);

describe("mr_restart_job", () => {
  it("restarts a failed job and says so on the merge request", async () => {
    const gl = fakeGitLab();
    expect(await restart(gl.session())).toEqual({
      restarted: true,
      mrIid: 3,
      job: "test-node",
      jobId: 103,
      restart: 1,
      restartsLeft: 1,
      webUrl: "https://gl/jobs/103",
      next: expect.stringContaining("watch this job until it ends"),
    });
    expect(gl.state.retries).toEqual([100]);
    const [note] = gl.state.notes;
    expect(note?.body).toContain("[`test-node`](https://gl/jobs/100), restart 1 of 2");
    expect(note?.body).toContain(why);
    // Preflight must not read it as the role's report.
    expect(isStartNote(note!.body)).toBe(true);
  });

  it("refuses the third restart in a new session of another role, and names mr_ask_human", async () => {
    const gl = fakeGitLab();
    for (const role of ["developer", "reviewer"] as const) {
      expect(await restart(gl.session({ role }))).toMatchObject({ restarted: true });
      gl.finish("test-node", "failed");
    }
    const third = await restart(gl.session({ role: "tester" }));
    expect(third).toEqual({
      restarted: false,
      reason: "restart_limit",
      restarts: 2,
      detail:
        "test-node was already restarted 2 times on this commit and failed again. " +
        "Do not restart it again: call `mr_ask_human` with what keeps failing.",
    });
    expect(gl.state.retries).toHaveLength(2);
    expect(gl.state.notes).toHaveLength(2);
  });

  it("keeps the count when a second pipeline runs on the same commit", async () => {
    const gl = fakeGitLab();
    for (let i = 0; i < 2; i++) {
      await restart(gl.session());
      gl.finish("test-node", "failed");
    }
    gl.state.pipelines.unshift({ ...gl.state.pipelines[0]!, id: 51 });
    gl.state.jobs.push({ id: 200, name: "test-node", status: "failed", pipeline: 51 });
    expect(await restart(gl.session())).toMatchObject({ reason: "restart_limit" });
  });

  it("starts a new count for a new commit and for another job", async () => {
    const gl = fakeGitLab();
    for (let i = 0; i < 2; i++) {
      await restart(gl.session());
      gl.finish("test-node", "failed");
    }
    gl.finish("lint", "failed");
    expect(await restart(gl.session(), "lint")).toMatchObject({ restarted: true, restart: 1 });
    gl.state.pipelines.unshift({ ...gl.state.pipelines[0]!, id: 51, sha: "bbb" });
    gl.state.jobs.push({ id: 200, name: "test-node", status: "failed", pipeline: 51 });
    expect(await restart(gl.session())).toMatchObject({ restarted: true, restart: 1 });
  });

  it("does not count GitLab's own automatic retries", async () => {
    const gl = fakeGitLab();
    gl.state.jobs[0]!.retried = true;
    gl.state.jobs.push(
      { id: 110, name: "test-node", status: "failed", pipeline: 50, retried: true },
      { id: 111, name: "test-node", status: "failed", pipeline: 50 },
    );
    expect(await restart(gl.session())).toMatchObject({ restarted: true, restart: 1 });
  });

  it("does not count a restart GitLab never made, nor announce it twice", async () => {
    const gl = fakeGitLab();
    gl.state.retryStatus = 503;
    await expect(restart(gl.session())).rejects.toThrow("503");
    gl.state.retryStatus = 0;
    expect(await restart(gl.session())).toMatchObject({ restarted: true, restart: 1 });
    expect(gl.state.notes).toHaveLength(1);
  });

  it("refuses jobs that did not fail, including a manual job nobody started", async () => {
    const gl = fakeGitLab();
    expect(await restart(gl.session(), "lint")).toMatchObject({
      restarted: false,
      reason: "job_not_failed",
      status: "success",
    });
    expect(await restart(gl.session(), "stop_review")).toMatchObject({
      reason: "job_not_failed",
      status: "manual",
    });
    expect(gl.state.retries).toEqual([]);
    expect(gl.state.plays).toEqual([]);
  });

  it("starts a manual job again when it had run and failed", async () => {
    const gl = fakeGitLab();
    gl.state.jobs.push({ id: 120, name: "smoke", status: "failed", pipeline: 50, manual: true });
    expect(await restart(gl.session(), "smoke")).toMatchObject({ restarted: true });
    expect(gl.state.plays).toEqual([121]);
  });

  it("refuses a job of another merge request, an older pipeline or main", async () => {
    const gl = fakeGitLab();
    gl.state.jobs.push({ id: 900, name: "deploy", status: "failed", pipeline: 77 });
    for (const job of ["900", "deploy"]) {
      expect(await restart(gl.session(), job)).toMatchObject({
        reason: "job_not_found",
        detail: expect.stringContaining("Its failed jobs: test-node."),
      });
    }
    expect(gl.state.retries).toEqual([]);
  });

  it("reads past the commit-status pipelines GitLab lists beside the real one", async () => {
    const gl = fakeGitLab();
    gl.state.pipelines.unshift({ id: 60, sha: "aaa", status: "pending", source: "external" });
    expect(await restart(gl.session())).toMatchObject({ restarted: true });
  });

  it("refuses a session with no merge request, and one whose merge request is merged", async () => {
    const gl = fakeGitLab();
    const none = await restart(gl.session({ mrIid: 0 }));
    expect(none).toMatchObject({ restarted: false, reason: "no_merge_request" });
    expect(none.detail).toContain("`mr_ask_human`");
    // The steward's iid is its last mention's, not its own.
    expect(await restart(gl.session({ role: "steward" }))).toMatchObject({
      reason: "no_merge_request",
    });
    gl.state.mr.state = "merged";
    expect(await restart(gl.session())).toMatchObject({ reason: "merge_request_not_open" });
    expect(gl.state.retries).toEqual([]);
  });

  it("refuses a production deploy and restarts a review one", async () => {
    const gl = fakeGitLab();
    gl.state.jobs.push(
      { id: 130, name: "deploy", status: "failed", pipeline: 50, environment: "production" },
      { id: 131, name: "deploy-cloud", status: "failed", pipeline: 50, environment: "cloud" },
      { id: 132, name: "deploy-new", status: "failed", pipeline: 50, environment: "unknown" },
      { id: 133, name: "deploy_review", status: "failed", pipeline: 50, environment: "review/x" },
    );
    for (const job of ["deploy", "deploy-cloud", "deploy-new"]) {
      expect(await restart(gl.session(), job), job).toMatchObject({ reason: "production_deploy" });
    }
    expect(gl.state.notes).toEqual([]);
    expect(await restart(gl.session(), "deploy_review")).toMatchObject({ restarted: true });
    expect(gl.state.retries).toEqual([133]);
  });

  it("turns a 403 into a refusal that says to ask", async () => {
    const gl = fakeGitLab();
    gl.state.retryStatus = 403;
    const out = await restart(gl.session());
    expect(out).toMatchObject({ restarted: false, reason: "restart_refused" });
    expect(out.detail).toContain("`mr_ask_human`");
  });

  it("is not for the indexer, and needs a reason", async () => {
    const gl = fakeGitLab();
    await expect(restart(gl.session({ role: "indexer" }))).rejects.toThrow("not allowed");
    await expect(restartJob(gl.session(), { job: "test-node", reason: " " }, noStep))
      .rejects.toThrow("the reason");
  });

  it("answers in GitHub's words that the host has no restart", async () => {
    const gl = fakeGitLab();
    const out = await restart(gl.session({ forge: gitHubForge({ repo: "acme/app", token: "t" }) }));
    expect(out).toMatchObject({ restarted: false, reason: "not_supported" });
    expect(out.detail).toContain("`pr_ask_human`");
  });
});
