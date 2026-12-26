import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { createTenantRegistry } from "../tenants/registry.ts";
import type { SecretStore } from "../tenants/secrets.ts";
import type { TenantStore } from "../tenants/store.ts";
import type { Tenant } from "../tenants/types.ts";
import { createDailyRunClaims, type DailyRunClaims, type DailyRunKey } from "./claims.ts";
import { listEnrolledGitLabProjects } from "./gitlab-projects.ts";
import { playCiJobs } from "./ci-jobs.ts";
import { anyWindowOpen, CI_JOBS, DAILY_JOBS, dueJobs, projectSlot, slotMinutes, slotsFor, slotWindow } from "./jobs.ts";
import { utcDay } from "../util/day.ts";
import { createRelayScheduler, projectRunEnv } from "./scheduler.ts";

const at = (iso: string) => Date.parse(iso);

describe("slots", () => {
  it("parses HH:MM and HH:MM-HH:MM and applies overrides over the defaults", () => {
    expect(slotMinutes("05:30")).toBe(330);
    expect(slotMinutes("24:00")).toBeNull();
    expect(slotWindow("09:15")).toEqual({ start: 555, end: 556 });
    expect(slotWindow("10:00-12:00")).toEqual({ start: 600, end: 720 });
    expect(slotWindow("12:00-10:00")).toBeNull();
    expect(slotsFor(undefined)).toEqual({
      steward: { start: 600, end: 630 },
      indexer: { start: 600, end: 660 },
      guardian: { start: 660, end: 780 },
      janitor: { start: 780, end: 900 },
      "documenter-sweep": { start: 900, end: 1020 },
    });
    expect(slotsFor({ guardian: "09:15", janitor: false })).toMatchObject({ guardian: { start: 555, end: 556 } });
    expect(slotsFor({ janitor: false }).janitor).toBeUndefined();
  });

  it("keeps every default window off DeepSeek's peak hours", () => {
    // Peak: 01:00-04:00 and 06:00-10:00 UTC on weekdays.
    const peak = [[60, 240], [360, 600]];
    for (const window of Object.values(slotsFor(undefined))) {
      for (const [from, to] of peak) {
        expect(window.end <= from || window.start >= to).toBe(true);
      }
    }
  });

  it("gives each project its own minute in the window, the same every day", () => {
    const window = { start: 660, end: 780 };
    const minutes = Array.from({ length: 40 }, (_, i) => projectSlot(window, String(100 + i), "guardian"));
    for (const minute of minutes) {
      expect(minute).toBeGreaterThanOrEqual(660);
      expect(minute).toBeLessThan(780);
    }
    expect(new Set(minutes).size).toBeGreaterThan(20);
    expect(projectSlot(window, "102", "guardian")).toBe(projectSlot(window, "102", "guardian"));
    expect(projectSlot({ start: 555, end: 556 }, "102", "guardian")).toBe(555);
  });

  it("is due once the project's slot has passed, the same UTC day", () => {
    const slots = slotsFor(undefined);
    const guardianAt = projectSlot(slots.guardian!, "7", "guardian");
    const minute = (m: number) => at(`2026-12-19T${String(Math.floor(m / 60)).padStart(2, "0")}:${String(m % 60).padStart(2, "0")}:00Z`);
    expect(dueJobs(at("2026-12-19T09:59:00Z"), slots, "7")).toEqual([]);
    expect(anyWindowOpen(at("2026-12-19T09:59:00Z"), slots)).toBe(false);
    expect(dueJobs(minute(guardianAt - 1), slots, "7")).not.toContain("guardian");
    expect(dueJobs(minute(guardianAt), slots, "7")).toContain("guardian");
    expect(dueJobs(at("2026-12-19T23:00:00Z"), slots, "7")).toHaveLength(5);
    expect(utcDay(at("2026-12-19T23:59:00Z"))).toBe("2026-12-19");
  });
});

describe("playCiJobs", () => {
  function gitlab(jobs: Record<number, Array<{ id: number; name: string; status: string }>>) {
    const calls: string[] = [];
    const fetchFn = ((url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url.replace("https://gl/api/v4", "")}`);
      const json = (body: unknown) => Promise.resolve(new Response(JSON.stringify(body), { status: 200 }));
      if (url.includes("/pipelines?ref=")) {
        return json([{ id: 30, source: "schedule" }, { id: 20, source: "push" }, { id: 10, source: "push" }]);
      }
      const listed = /\/pipelines\/(\d+)\/jobs/.exec(url);
      if (listed) return json(jobs[Number(listed[1])] ?? []);
      const play = /\/jobs\/(\d+)\/play/.exec(url);
      if (play) return json({ id: Number(play[1]), name: "x", status: "pending" });
      const retry = /\/jobs\/(\d+)\/retry/.exec(url);
      if (retry) return json({ id: Number(retry[1]) + 1000, name: "x", status: "manual" });
      return Promise.resolve(new Response("{}", { status: 404 }));
    }) as unknown as typeof fetch;
    return { calls, fetchFn };
  }
  const base = { apiUrl: "https://gl/api/v4", token: "t", projectId: "7", ref: "main" };

  it("plays the job in the newest non-schedule pipeline that has it", async () => {
    const { calls, fetchFn } = gitlab({ 20: [], 10: [{ id: 5, name: "kit:guardian-review", status: "manual" }] });
    const out = await playCiJobs({ ...base, jobs: ["kit:guardian-review"], fetchFn });
    expect(out).toEqual({ started: true, detail: "pipeline=10 kit:guardian-review=5:played" });
    expect(calls).not.toContain("GET /projects/7/pipelines/30/jobs?per_page=100");
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual(["POST /projects/7/jobs/5/play"]);
  });

  it("retries yesterday's run and plays the retry when GitLab hands it back manual", async () => {
    const { calls, fetchFn } = gitlab({
      20: [{ id: 8, name: "steward-review", status: "success" }, { id: 9, name: "steward-page", status: "running" }],
    });
    const out = await playCiJobs({ ...base, jobs: ["steward-review", "steward-page"], fetchFn });
    expect(out.detail).toBe("pipeline=20 steward-review=1008:retried+played steward-page=9:already-running");
    expect(calls.filter((c) => c.startsWith("POST"))).toEqual([
      "POST /projects/7/jobs/8/retry",
      "POST /projects/7/jobs/1008/play",
    ]);
  });

  it("starts nothing when no recent pipeline carries the job", async () => {
    const { calls, fetchFn } = gitlab({ 20: [], 10: [] });
    const out = await playCiJobs({ ...base, jobs: ["kit:janitor-review"], fetchFn });
    expect(out).toEqual({ started: false, detail: "no kit:janitor-review in the last 2 main pipelines" });
    expect(calls.some((c) => c.startsWith("POST"))).toBe(false);
  });
});

describe("createDailyRunClaims", () => {
  it("claims through the primary key and records the outcome", async () => {
    const taken = new Set<string>();
    const sql: string[] = [];
    const claims = createDailyRunClaims({
      query: <R,>(text: string, params?: unknown[]) => {
        sql.push(text);
        if (text.includes("insert into agency_daily_run")) {
          const key = JSON.stringify(params);
          const fresh = !taken.has(key);
          taken.add(key);
          return Promise.resolve({ rows: (fresh ? [{ job: "x" }] : []) as R[] });
        }
        return Promise.resolve({ rows: [] as R[] });
      },
    });
    const key = { connectionId: "c", projectId: "1", job: "guardian", day: "2026-12-19" };
    expect(await claims.claim(key)).toBe(true);
    expect(await claims.claim(key)).toBe(false);
    await claims.finish(key, { ok: true, detail: "dispatched" });
    expect(sql.filter((s) => s.includes("create table"))).toHaveLength(1);
    expect(sql.some((s) => s.includes("update agency_daily_run"))).toBe(true);
  });
});

describe("listEnrolledGitLabProjects", () => {
  it("keeps member projects with a .slopkit config on the default branch", async () => {
    const calls: string[] = [];
    const fetchFn = ((url: string, init: RequestInit) => {
      calls.push(`${init.method} ${url}`);
      const json = (body: unknown, status = 200) =>
        Promise.resolve(new Response(JSON.stringify(body), { status }));
      if (url.includes("/projects?membership=true")) {
        return json([
          { id: 1, path_with_namespace: "acme/app", web_url: "https://gl/acme/app", default_branch: "main" },
          { id: 2, path_with_namespace: "acme/other", web_url: "https://gl/acme/other", default_branch: "main" },
          { id: 3, path_with_namespace: "acme/empty", web_url: "https://gl/acme/empty", default_branch: null },
        ]);
      }
      if (url.includes("/projects/1/repository/files/.slopkit%2Fconfig.ts")) return json({}, 404);
      if (url.includes("/projects/1/repository/files/.slopkit%2Fconfig.mjs")) return json({});
      if (url.includes("/projects/1/repository/branches/main")) return json({ commit: { id: "abc" } });
      return json({}, 404);
    }) as unknown as typeof fetch;
    const projects = await listEnrolledGitLabProjects({ apiUrl: "https://gl/api/v4", token: "t", fetchFn });
    expect(projects).toEqual([{ id: "1", path: "acme/app", webUrl: "https://gl/acme/app", defaultBranch: "main", headSha: "abc" }]);
    expect(calls.some((c) => c.startsWith("HEAD") && c.includes("/projects/2/"))).toBe(true);
    expect(calls.some((c) => c.includes("/projects/3/"))).toBe(false);
  });
});

describe("createRelayScheduler", () => {
  const acme: Tenant = {
    id: "acme",
    name: "Acme",
    connections: [{
      id: "acme-gl",
      tenantId: "acme",
      forge: "gitlab",
      apiUrl: "https://gitlab.acme.test/api/v4",
      webUrl: "https://gitlab.acme.test",
      identityMode: "single",
      shared: { username: "acme-bot", tokenRef: "bao://acme#token" },
      schedule: { janitor: false, indexer: "05:00", guardian: "06:00" },
    }],
    runtimes: [{ name: "default", url: "https://rig.acme.test", tokenRef: "bao://acme#rig" }],
  };
  const secrets: SecretStore = { get: (ref) => Promise.resolve(`secret:${ref}`) };
  const memoryClaims = (): DailyRunClaims & { finished: Array<[DailyRunKey, boolean]> } => {
    const taken = new Set<string>();
    const finished: Array<[DailyRunKey, boolean]> = [];
    return {
      finished,
      claim: (key) => {
        const id = JSON.stringify(key);
        const fresh = !taken.has(id);
        taken.add(id);
        return Promise.resolve(fresh);
      },
      finish: (key, outcome) => {
        finished.push([key, outcome.ok]);
        return Promise.resolve();
      },
    };
  };

  function setup(env: NodeJS.ProcessEnv, clock: { now: number }) {
    const ran: Array<{ job: string; env: NodeJS.ProcessEnv }> = [];
    const played: Array<{ projectId: string; jobs: readonly string[]; token: string }> = [];
    const lines: string[] = [];
    const runner = (job: string) => (runEnv: NodeJS.ProcessEnv) => {
      ran.push({ job, env: runEnv });
      return job === "guardian" ? Promise.reject(new Error("rig down")) : Promise.resolve(`${job} ok`);
    };
    const claims = memoryClaims();
    const listed: string[] = [];
    const scheduler = createRelayScheduler({
      env,
      registry: createTenantRegistry({
        env,
        store: { list: () => Promise.resolve([acme]) } as unknown as TenantStore,
      }),
      secrets,
      claims,
      runners: {
        indexer: runner("indexer"),
        guardian: runner("guardian"),
        janitor: runner("janitor"),
        "documenter-sweep": runner("documenter-sweep"),
      },
      playJobs: (opts) => {
        played.push({ projectId: opts.projectId, jobs: opts.jobs, token: opts.token });
        return Promise.resolve({ started: true, detail: `pipeline=1 ${opts.jobs.join(",")}=played` });
      },
      listProjects: ({ apiUrl, token }) => {
        listed.push(`${apiUrl} ${token}`);
        return Promise.resolve([{ id: "7", path: "acme/app", webUrl: "https://gitlab.acme.test/acme/app", defaultBranch: "trunk", headSha: "sha7" }]);
      },
      now: () => clock.now,
      log: (line) => lines.push(line),
    });
    return { scheduler, ran, played, lines, claims, listed };
  }

  it("runs a stored connection's due jobs once a day, with its env and the project", async () => {
    const clock = { now: at("2026-12-19T07:30:00Z") };
    const { scheduler, ran, claims, listed } = setup({ GITLAB_TOKEN: "slopkit", KIT_TOKEN_REVIEWER: "slopkit-rev" }, clock);
    await scheduler.tick();
    await scheduler.tick();
    expect(ran.map((r) => r.job)).toEqual(["indexer", "guardian"]);
    expect(listed).toEqual(["https://gitlab.acme.test/api/v4 secret:bao://acme#token"]);
    expect(ran[0]?.env).toMatchObject({
      GITLAB_HOST: "gitlab.acme.test",
      CI_PROJECT_ID: "7",
      CI_PROJECT_PATH: "acme/app",
      CI_PROJECT_NAMESPACE: "acme",
      CI_DEFAULT_BRANCH: "trunk",
      KIT_COMMIT_SHA: "sha7",
      RIG_RUNTIME_URL: "https://rig.acme.test",
    });
    expect(ran[0]?.env.GITLAB_TOKEN).toBe("secret:bao://acme#token");
    expect(claims.finished.map(([key, ok]) => `${key.job}:${ok}`)).toEqual(["indexer:true", "guardian:false"]);
    clock.now = at("2026-12-20T05:01:00Z");
    await scheduler.tick();
    expect(ran.map((r) => r.job)).toEqual(["indexer", "guardian", "indexer"]);
  });

  it("leaves the relay's own tenant alone unless switched on, then plays its CI jobs", async () => {
    const clock = { now: at("2026-12-19T23:00:00Z") };
    const off = setup({}, clock);
    await off.scheduler.tick();
    expect(off.listed).toHaveLength(1);
    expect(off.played).toEqual([]);
    const on = setup({ KIT_RELAY_SCHEDULER: "on", GITLAB_TOKEN: "own" }, clock);
    await on.scheduler.tick();
    expect(on.listed).toContain("https://gitlab.techtailors.net/api/v4 own");
    // The own tenant's project runs every job as CI, the steward included;
    // the stored connection's runs stay in-process and never reach CI.
    expect(on.played.map((p) => p.jobs.join("+"))).toEqual([
      "steward-review+steward-page",
      "kit:indexer-review",
      "kit:guardian-review",
      "kit:janitor-review",
      "kit:documenter-sweep",
    ]);
    expect(on.played.every((p) => p.token === "own")).toBe(true);
    expect(on.ran.map((r) => r.job)).toEqual(["indexer", "guardian", "documenter-sweep"]);
    expect(on.lines.filter((l) => l.startsWith("guardian ")).map((l) => l.split(" ok=")[1])).toEqual([
      "true via=ci pipeline=1 kit:guardian-review=played",
      "false rig down",
    ]);
  });

  it("names the project the way a CI job does", () => {
    expect(projectRunEnv({ A: "1" }, { id: "9", path: "g/s/p", webUrl: "u", defaultBranch: "main" }))
      .toEqual({ A: "1", CI_PROJECT_ID: "9", CI_PROJECT_PATH: "g/s/p", CI_PROJECT_URL: "u", CI_PROJECT_NAMESPACE: "g/s", CI_DEFAULT_BRANCH: "main" });
  });
});

describe("the CI jobs the relay plays", () => {
  const files = ["templates/gitlab-ci/agentic.yml", ".gitlab-ci.yml"].map((f) => readFileSync(f, "utf8"));

  /** A top-level job block, from its key to the next column-0 line. */
  function block(name: string): string | null {
    for (const text of files) {
      const lines = text.split("\n");
      const start = lines.indexOf(`${name}:`);
      if (start < 0) continue;
      const rest = lines.slice(start + 1);
      const end = rest.findIndex((l) => /^\S/.test(l));
      return (end < 0 ? rest : rest.slice(0, end)).join("\n");
    }
    return null;
  }

  it("exist, and are manual where KIT_DAILY_JOBS names the relay's job", () => {
    for (const job of DAILY_JOBS) {
      for (const name of CI_JOBS[job]) {
        const body = block(name);
        expect(body, `${name} (${job}) is in neither CI file`).not.toBeNull();
        expect(body).toContain(`$KIT_DAILY_JOBS =~ /\\b${job}\\b/`);
        expect(body).toContain("when: manual");
        expect(body).toContain("needs: []");
        expect(body).toContain("allow_failure: true");
      }
    }
  });
});
