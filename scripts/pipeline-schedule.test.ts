import { describe, expect, it } from "vitest";
import { attributeSchedules, type DailyLane } from "./daily-lanes.ts";
import {
  ensureSchedule,
  scheduleApi,
  schedulePayload,
  scheduleDryRun,
  type ScheduleFetch,
} from "./pipeline-schedule.ts";

/**
 * One `scheduleApi` case covers every schedule job: each
 * `ensure-*-schedule.ts` takes its endpoint from here.
 */
describe("scheduleApi", () => {
  it("aims at the pipeline instance when the two variables disagree", () => {
    expect(
      scheduleApi({
        CI_API_V4_URL: "https://pipeline.example/api/v4",
        GITLAB_HOST: "session.example",
      }).api,
    ).toBe("https://pipeline.example/api/v4");
  });

  it("falls back to GITLAB_HOST when the job has no CI_API_V4_URL", () => {
    expect(scheduleApi({ GITLAB_HOST: "other.example" }).api)
      .toBe("https://other.example/api/v4");
  });

  it("keeps the current default instance when neither variable is set", () => {
    expect(scheduleApi({}).api).toBe(
      "https://gitlab.techtailors.net/api/v4",
    );
  });
});

describe("scheduleDryRun", () => {
  it("takes the flag locally and the variable the job can carry", () => {
    // A CI job passes no arguments, so the preview has to be reachable from a
    // variable too; without one, playing the job is the real pass.
    expect(scheduleDryRun(["node", "script", "--dry-run"], {})).toBe(true);
    expect(scheduleDryRun(["node", "script"], { KIT_SCHEDULE_DRY_RUN: "1" }))
      .toBe(true);
    expect(scheduleDryRun(["node", "script"], {})).toBe(false);
    expect(scheduleDryRun([], { KIT_SCHEDULE_DRY_RUN: "0" })).toBe(false);
  });
});

/**
 * A lane in the shape the janitor's had while it ran on a schedule: its rows
 * are the ones `slopkit/agency` carried, which is what these cases replay.
 */
const janitorLane: DailyLane = {
  label: "janitor",
  description: "Daily janitor review (kit:janitor-review)",
  cron: "0 7 * * *",
  gate: { key: "KIT_RUN_JANITOR", value: "1" },
  jobs: ["kit:janitor-review", "kit:janitor-survey"],
};

/** What the reconcile asked the API to do, in order. */
type Call = { method: string; url: string; body?: unknown };

const SURVEY = { id: 18, description: "Daily janitor survey (kit:janitor-survey)" };
const REVIEW = { id: 20, description: "Daily janitor review (kit:janitor-review)" };

/**
 * The list endpoint's shape, plus the one detail read a deletion needs. The
 * fixture is the endpoint, so a change to what production reads shows up here.
 */
function fakeApi(
  schedules: Array<{ id: number; description?: string | null }>,
  variables: Record<number, Array<{ key: string; value: string }>> = {},
  status = 200,
) {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL, init?: RequestInit) => {
    const url = String(input);
    const method = init?.method ?? "GET";
    calls.push({
      method,
      url,
      ...(init?.body ? { body: JSON.parse(String(init.body)) } : {}),
    });
    const detail = /\/pipeline_schedules\/(\d+)$/.exec(url);
    if (method === "GET" && detail) {
      return json(200, { id: Number(detail[1]), variables: variables[Number(detail[1])] ?? [] });
    }
    if (method === "GET") return json(status, schedules);
    if (method === "POST" && url.endsWith("/pipeline_schedules")) {
      return json(201, { id: 99, description: janitorLane.description });
    }
    if (method === "POST") return json(201, { key: janitorLane.gate.key });
    if (method === "DELETE") return json(204, null);
    return json(500, "unexpected");
  }) as unknown as ScheduleFetch;
  return { calls, fetchFn };
}

function json(status: number, body: unknown) {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
    text: async () => JSON.stringify(body),
  } as unknown as Response;
}

function reconcile(opts: {
  calls: Call[];
  fetchFn: ScheduleFetch;
  dryRun?: boolean;
}) {
  const lines: string[] = [];
  const run = async () =>
    ensureSchedule({
      api: "https://gitlab.example/api/v4",
      token: "tok",
      project: "102",
      lane: janitorLane,
      payload: {
        description: janitorLane.description,
        ref: "main",
        cron: janitorLane.cron,
        cron_timezone: "UTC",
        active: true,
        variables: [janitorLane.gate],
      },
      dryRun: opts.dryRun,
      fetch: opts.fetchFn,
      log: (line) => lines.push(line),
    });
  return { lines, run };
}

describe("ensureSchedule", () => {
  it("keeps the lane's own row and re-asserts its gate variable", async () => {
    const { calls, fetchFn } = fakeApi([REVIEW]);
    const { lines, run } = reconcile({ calls, fetchFn });
    await run();

    expect(lines).toEqual(["janitor schedule id=20 present (vars ensured)"]);
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(calls[1]?.body).toEqual({ ...janitorLane.gate, variable_type: "env_var" });
  });

  it("deletes the empty-variable survey leftover and names what it removed", async () => {
    const { calls, fetchFn } = fakeApi([SURVEY, REVIEW], { 18: [] });
    const { lines, run } = reconcile({ calls, fetchFn });
    await run();

    expect(lines).toEqual([
      `deleted leftover janitor schedule id=18 description="${
        SURVEY.description
      }" job=kit:janitor-survey gate=none`,
      "janitor schedule id=20 present (vars ensured)",
    ]);
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/18")))
      .toBe(true);
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/20")))
      .toBe(false);
  });

  it("names the gate a leftover does carry", async () => {
    const { calls, fetchFn } = fakeApi([SURVEY], {
      18: [{ key: "KIT_RUN_JANITOR", value: "1" }],
    });
    const { lines, run } = reconcile({ calls, fetchFn });
    await run();
    expect(lines[0]).toContain("gate=KIT_RUN_JANITOR=1");
  });

  it("deletes a duplicate of the lane's own description", async () => {
    const { calls, fetchFn } = fakeApi([REVIEW, { ...REVIEW, id: 21 }]);
    const { lines, run } = reconcile({ calls, fetchFn });
    await run();
    expect(lines).toContain("deleted duplicate janitor schedule id=21");
    expect(calls.some((c) => c.method === "DELETE" && c.url.endsWith("/21")))
      .toBe(true);
  });

  it("creates the row when the lane has none", async () => {
    const { calls, fetchFn } = fakeApi([]);
    const { lines, run } = reconcile({ calls, fetchFn });
    await run();
    expect(lines).toEqual(["created janitor schedule id=99"]);
    expect(calls.map((c) => c.method)).toEqual(["GET", "POST"]);
    expect(calls[1]?.body).toMatchObject({
      description: janitorLane.description,
      cron: janitorLane.cron,
    });
  });

  it("fails on an unowned kit: row before deleting anything, naming its id", async () => {
    const stray = { id: 31, description: "Secrets guard (kit:assert-secrets)" };
    const { calls, fetchFn } = fakeApi([SURVEY, stray]);
    const { run } = reconcile({ calls, fetchFn });
    await expect(run()).rejects.toThrow(/id=31 job=kit:assert-secrets/);
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("leaves another lane's row and a no-job row alone", async () => {
    const refresh = {
      id: 12,
      description: "Daily relay webhook refresh (kit:refresh-webhooks)",
    };
    const maintenance = { id: 1, description: "Daily maintenance (cleanup + steward)" };
    const { calls, fetchFn } = fakeApi([refresh, maintenance, REVIEW]);
    const { lines, run } = reconcile({ calls, fetchFn });
    await run();
    expect(lines).toEqual(["janitor schedule id=20 present (vars ensured)"]);
    expect(calls.some((c) => c.method === "DELETE")).toBe(false);
  });

  it("names the deletion in a dry run and changes nothing", async () => {
    const { calls, fetchFn } = fakeApi([SURVEY, REVIEW], { 18: [] });
    const { lines, run } = reconcile({ calls, fetchFn, dryRun: true });
    await run();
    expect(lines).toContain(
      `would delete leftover janitor schedule id=18 description="${
        SURVEY.description
      }" job=kit:janitor-survey gate=none`,
    );
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("prints the preview before failing on an unowned kit: row", async () => {
    // Nothing is deleted in a dry run, so the pass that exists to explain the
    // project shows it and then fails.
    const stray = { id: 31, description: "Secrets guard (kit:assert-secrets)" };
    const { calls, fetchFn } = fakeApi([SURVEY, stray], { 18: [] });
    const { lines, run } = reconcile({ calls, fetchFn, dryRun: true });
    await expect(run()).rejects.toThrow(/id=31 job=kit:assert-secrets/);
    expect(lines).toContain(
      `would delete leftover janitor schedule id=18 description="${
        SURVEY.description
      }" job=kit:janitor-survey gate=none`,
    );
    expect(calls.filter((c) => c.method !== "GET")).toEqual([]);
  });

  it("refuses to delete a leftover it cannot read back", async () => {
    const fetchFn = (async (input: string | URL, init?: RequestInit) => {
      const url = String(input);
      if ((init?.method ?? "GET") === "DELETE") return json(204, null);
      if (url.endsWith("/pipeline_schedules/18")) return json(403, "nope");
      return json(200, [SURVEY]);
    }) as unknown as ScheduleFetch;
    const { run } = reconcile({ calls: [], fetchFn });
    await expect(run()).rejects.toThrow(/read schedule 18 before deleting it: 403/);
  });
});

describe("janitor attribution against the live rows", () => {
  it("keeps the review, deletes the survey and the retired guardian row, ignores the rest", () => {
    const out = attributeSchedules([
      { id: 1, description: "Daily maintenance (cleanup + steward)" },
      { id: 12, description: "Daily relay webhook refresh (kit:refresh-webhooks)" },
      { id: 13, description: "Daily guardian review (kit:guardian-review)" },
      SURVEY,
      REVIEW,
    ], janitorLane);
    expect(out.own?.id).toBe(20);
    expect(out.leftovers.map((l) => l.schedule.id)).toEqual([13, 18]);
    expect(out.foreign.map((f) => f.schedule.id)).toEqual([12]);
    expect(out.unattributed.map((s) => s.id)).toEqual([1]);
    expect(out.unowned).toEqual([]);
  });
});

describe("the credential a schedule call carries", () => {
  const payload = schedulePayload({
    description: janitorLane.description,
    variable: janitorLane.gate,
  });

  /** The `PRIVATE-TOKEN` every request carried, in order. */
  function tokenSeen(): { seen: string[]; fetchFn: ScheduleFetch } {
    const seen: string[] = [];
    const fetchFn = (async (_url: string, init?: RequestInit) => {
      const headers = init?.headers as Record<string, string>;
      seen.push(headers["PRIVATE-TOKEN"] ?? "");
      return json(200, []);
    }) as unknown as ScheduleFetch;
    return { seen, fetchFn };
  }

  it("follows the shared rule twice over, so two jobs cannot disagree", async () => {
    const { seen, fetchFn } = tokenSeen();
    for (const env of [
      { GITLAB_TOKEN: "first-token" },
      { GITLAB_GROUP_ACCESS_TOKEN: "second-token" },
    ]) {
      const { api, token, project } = scheduleApi(env);
      await ensureSchedule({
        api,
        token,
        project: project || "102",
        lane: janitorLane,
        payload,
        dryRun: true,
        fetch: fetchFn,
      });
    }
    expect(seen).toEqual(["first-token", "second-token"]);
  });
});
