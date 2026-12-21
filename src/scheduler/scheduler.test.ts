import { describe, expect, it } from "vitest";
import { createTenantRegistry } from "../tenants/registry.ts";
import type { SecretStore } from "../tenants/secrets.ts";
import type { TenantStore } from "../tenants/store.ts";
import type { Tenant } from "../tenants/types.ts";
import { createDailyRunClaims, type DailyRunClaims, type DailyRunKey } from "./claims.ts";
import { listEnrolledGitLabProjects } from "./gitlab-projects.ts";
import { dueJobs, slotMinutes, slotsFor, utcDayOf } from "./jobs.ts";
import { createRelayScheduler, projectRunEnv } from "./scheduler.ts";

const at = (iso: string) => Date.parse(iso);

describe("slots", () => {
  it("parses HH:MM and applies overrides over the defaults", () => {
    expect(slotMinutes("05:30")).toBe(330);
    expect(slotMinutes("24:00")).toBeNull();
    expect(slotsFor(undefined)).toEqual({ indexer: 300, guardian: 360, janitor: 420, "documenter-sweep": 480 });
    expect(slotsFor({ guardian: "09:15", janitor: false })).toEqual({ indexer: 300, guardian: 555, "documenter-sweep": 480 });
  });

  it("is due once the slot has passed, the same UTC day", () => {
    const slots = slotsFor(undefined);
    expect(dueJobs(at("2026-12-19T04:59:00Z"), slots)).toEqual([]);
    expect(dueJobs(at("2026-12-19T06:00:00Z"), slots)).toEqual(["indexer", "guardian"]);
    expect(dueJobs(at("2026-12-19T23:00:00Z"), slots)).toHaveLength(4);
    expect(utcDayOf(at("2026-12-19T23:59:00Z"))).toBe("2026-12-19");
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
      schedule: { janitor: false },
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
      listProjects: ({ apiUrl, token }) => {
        listed.push(`${apiUrl} ${token}`);
        return Promise.resolve([{ id: "7", path: "acme/app", webUrl: "https://gitlab.acme.test/acme/app", defaultBranch: "trunk", headSha: "sha7" }]);
      },
      now: () => clock.now,
      log: () => {},
    });
    return { scheduler, ran, claims, listed };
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

  it("leaves the relay's own tenant to its pipeline schedules unless switched on", async () => {
    const clock = { now: at("2026-12-19T09:00:00Z") };
    const off = setup({}, clock);
    await off.scheduler.tick();
    expect(off.listed).toHaveLength(1);
    const on = setup({ KIT_RELAY_SCHEDULER: "on", GITLAB_TOKEN: "own" }, clock);
    await on.scheduler.tick();
    expect(on.listed).toContain("https://gitlab.techtailors.net/api/v4 own");
  });

  it("names the project the way a CI job does", () => {
    expect(projectRunEnv({ A: "1" }, { id: "9", path: "g/s/p", webUrl: "u", defaultBranch: "main" }))
      .toEqual({ A: "1", CI_PROJECT_ID: "9", CI_PROJECT_PATH: "g/s/p", CI_PROJECT_URL: "u", CI_PROJECT_NAMESPACE: "g/s", CI_DEFAULT_BRANCH: "main" });
  });
});
