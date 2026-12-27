import { afterEach, describe, expect, it } from "vitest";
import { KIT, STATUS } from "../gitlab/labels.ts";
import { setStatus } from "./core/set-status.ts";
import { toolContextFromEnv } from "./context.ts";

const KEYS = ["GITLAB_TOKEN", "KIT_FORGE", "GITHUB_REPOSITORY", "GITHUB_TOKEN", "GITHUB_API_URL", "CI_PROJECT_ID"];
const saved = Object.fromEntries(KEYS.map((k) => [k, process.env[k]]));
const realFetch = globalThis.fetch;

afterEach(() => {
  globalThis.fetch = realFetch;
  for (const [key, value] of Object.entries(saved)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

describe("toolContextFromEnv session context", () => {
  it("keeps the context project path when the process env has none", () => {
    delete process.env.CI_PROJECT_ID;
    const ctx = toolContextFromEnv("indexer", {
      projectId: "102",
      projectPath: "slopkit/agency",
    });
    expect(ctx.projectId).toBe("102");
    expect(ctx.projectPath).toBe("slopkit/agency");
  });
});

describe("toolContextFromEnv on GitHub", () => {
  it("sets the status label and publishes the reviewer's check", async () => {
    delete process.env.CI_PROJECT_ID;
    process.env.KIT_FORGE = "github";
    process.env.GITHUB_REPOSITORY = "acme/app";
    process.env.GITHUB_TOKEN = "t";
    delete process.env.GITHUB_API_URL;
    const calls: Array<{ method: string; path: string; body?: unknown }> = [];
    globalThis.fetch = ((input: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      const path = new URL(input).pathname;
      calls.push({
        method,
        path,
        ...(init.body ? { body: JSON.parse(init.body as string) } : {}),
      });
      if (method === "GET" && path === "/repos/acme/app/pulls/7") {
        return Promise.resolve(Response.json({
          number: 7,
          id: 700,
          title: "Add thing",
          state: "open",
          html_url: "https://github.com/acme/app/pull/7",
          labels: [{ name: "kit:task" }, { name: "status:ready-for-review" }],
          head: { ref: "feature", sha: "abc123" },
          base: { ref: "main" },
        }));
      }
      return Promise.resolve(Response.json({}, { status: 200 }));
    }) as unknown as typeof fetch;

    const ctx = toolContextFromEnv("reviewer", { mrIid: 7 });
    await ctx.applyStatusChange({
      from: STATUS.readyForReview,
      to: STATUS.approved,
      sideEffects: [],
    });
    const writes = calls.filter((c) => c.method !== "GET");
    expect(writes).toEqual([
      {
        method: "PUT",
        path: "/repos/acme/app/issues/7/labels",
        body: { labels: ["kit:task", "status:approved"] },
      },
      {
        method: "POST",
        path: "/repos/acme/app/statuses/abc123",
        body: {
          state: "success",
          context: "agency/review",
          description: "The reviewer approved",
          target_url: "https://github.com/acme/app/pull/7",
        },
      },
    ]);
  });
});

/**
 * A durable tool step that was cut off before it was recorded runs again when
 * the session comes back, with the `from` status remembered from before.
 */
describe("applyStatusChange on a replayed step", () => {
  function gitLab(labels: string[], events: LabelEventRow[] = []) {
    delete process.env.KIT_FORGE;
    delete process.env.GITHUB_REPOSITORY;
    process.env.CI_PROJECT_ID = "364";
    process.env.GITLAB_TOKEN = "t";
    const mr = { labels };
    const writes: Array<{ method: string; path: string; body: unknown }> = [];
    globalThis.fetch = ((input: string, init: RequestInit = {}) => {
      const method = init.method ?? "GET";
      if (method !== "GET") {
        const body = JSON.parse((init.body as string) || "{}") as { labels?: string };
        writes.push({ method, path: new URL(input).pathname, body });
        if (typeof body.labels === "string") mr.labels = body.labels.split(",");
      }
      if (new URL(input).pathname.endsWith("/resource_label_events")) {
        return Promise.resolve(Response.json(events));
      }
      return Promise.resolve(Response.json({
        iid: 224,
        id: 1,
        title: "ACP transport lives in modules by concern",
        state: "opened",
        sha: "8d1d0934",
        web_url: "https://gitlab.example/slopkit/rig/-/merge_requests/224",
        source_branch: "feature",
        target_branch: "main",
        labels: mr.labels,
      }));
    }) as unknown as typeof fetch;
    return { mr, writes };
  }

  type LabelEventRow = {
    action: "add" | "remove";
    label: { name: string };
    created_at: string;
  };
  const added = (name: string, minute: number): LabelEventRow => ({
    action: "add",
    label: { name },
    created_at: `2026-12-27T09:${String(minute).padStart(2, "0")}:00Z`,
  });

  /** Answers a recorded step from memory, as Flue's journal does. */
  function journal() {
    const recorded = new Map<string, unknown>();
    return {
      forget: (name: string) => recorded.delete(name),
      step: {
        do: async <T>(name: string, fn: () => Promise<T>): Promise<T> => {
          if (!recorded.has(name)) recorded.set(name, await fn());
          return recorded.get(name) as T;
        },
      },
    };
  }

  it("leaves a peer's newer status alone (rig!224)", async () => {
    const { mr, writes } = gitLab([KIT.task, STATUS.documenting]);
    const ctx = toolContextFromEnv("documenter", { mrIid: 224 });
    const { step, forget } = journal();

    await setStatus("documenter", ctx, { to: STATUS.documented }, step);
    expect(mr.labels).toEqual([KIT.task, STATUS.documented, KIT.documented]);

    // The pod went away before the step was recorded; the reviewer approved.
    forget("status");
    mr.labels = [KIT.task, KIT.documented, STATUS.deployApproved];
    writes.length = 0;

    const out = await setStatus("documenter", ctx, { to: STATUS.documented }, step);
    expect(writes).toEqual([]);
    expect(mr.labels).toContain(STATUS.deployApproved);
    expect(out).toMatchObject({
      from: STATUS.documenting,
      to: STATUS.documented,
      sideEffects: [],
      movedOn: { current: STATUS.deployApproved },
    });
  });

  it("keeps a verdict that sent the MR back to the remembered status", async () => {
    // An earlier round already carried ready-for-review once.
    const events = [
      added(STATUS.readyForReview, 1),
      added(STATUS.changesRequested, 2),
    ];
    const { mr, writes } = gitLab([KIT.task, STATUS.changesRequested], events);
    const ctx = toolContextFromEnv("developer", { mrIid: 224 });
    const { step, forget } = journal();

    const first = await setStatus("developer", ctx, { to: STATUS.readyForReview }, step);
    expect(first.movedOn).toBeUndefined();
    expect(mr.labels).toContain(STATUS.readyForReview);

    forget("status");
    events.push(added(STATUS.readyForReview, 3), added(STATUS.changesRequested, 4));
    mr.labels = [KIT.task, STATUS.changesRequested];
    writes.length = 0;

    const out = await setStatus("developer", ctx, { to: STATUS.readyForReview }, step);
    expect(writes).toEqual([]);
    expect(out.movedOn?.current).toBe(STATUS.changesRequested);
  });

  it("writes on a replay whose first attempt never reached the forge", async () => {
    const events = [added(STATUS.documenting, 1)];
    const { mr } = gitLab([KIT.task, STATUS.documenting], events);
    const ctx = toolContextFromEnv("documenter", { mrIid: 224 });
    const { step, forget } = journal();
    await setStatus("documenter", ctx, { to: STATUS.documented }, step);
    forget("status");
    mr.labels = [KIT.task, STATUS.documenting];
    const out = await setStatus("documenter", ctx, { to: STATUS.documented }, step);
    expect(out.movedOn).toBeUndefined();
    expect(mr.labels).toContain(STATUS.documented);
  });

  it("does not put a status back on a merged MR", async () => {
    const { writes } = gitLab([KIT.task, KIT.documented]);
    const ctx = toolContextFromEnv("documenter", { mrIid: 224 });
    const result = await ctx.applyStatusChange({
      from: STATUS.documenting,
      to: STATUS.documented,
      sideEffects: ["mark_documented"],
    });
    expect(writes).toEqual([]);
    expect(result).toEqual({ current: null });
  });

  it("finishes a step whose label write already landed", async () => {
    const { mr, writes } = gitLab([KIT.task, STATUS.readyForReview]);
    const ctx = toolContextFromEnv("developer", { mrIid: 224 });
    const result = await ctx.applyStatusChange({
      from: STATUS.inProgress,
      to: STATUS.readyForReview,
      sideEffects: ["undraft"],
    });
    expect(result).toBeUndefined();
    expect(mr.labels).toEqual([KIT.task, STATUS.readyForReview]);
    expect(writes.length).toBeGreaterThan(1);
  });
});
