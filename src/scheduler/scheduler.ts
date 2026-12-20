/**
 * The relay's scheduler for the daily roles.
 *
 * Every tick it walks the tenants' GitLab connections, lists each one's
 * enrolled projects, and for every job whose slot has passed today claims the
 * run and starts it with the connection's env plus the project, the way a CI
 * job's env names it. It replaces the per-project GitLab pipeline schedules
 * and their `ensure-*-schedule` jobs: a project needs nothing but enrolment.
 *
 * The relay's own tenant keeps its pipeline schedules until
 * `KIT_RELAY_SCHEDULER=on`, so turning this on and deleting the schedules is
 * one deliberate switch rather than a day with every role run twice.
 */
import { runDocumenterSweep } from "../cli/documenter-sweep.ts";
import { runGuardianDaily } from "../cli/guardian-daily.ts";
import { runIndexerDaily } from "../cli/indexer-daily.ts";
import { runJanitorSurvey } from "../cli/janitor-survey.ts";
import { errorMessage } from "../errors.ts";
import { connectionEnv } from "../tenants/connection-env.ts";
import { ENV_TENANT_ID } from "../tenants/env-tenant.ts";
import type { TenantRegistry } from "../tenants/registry.ts";
import type { SecretStore } from "../tenants/secrets.ts";
import type { ForgeConnection } from "../tenants/types.ts";
import type { DailyRunClaims } from "./claims.ts";
import { listEnrolledGitLabProjects, type EnrolledProject } from "./gitlab-projects.ts";
import { dueJobs, slotsFor, utcDayOf, type DailyJob } from "./jobs.ts";

export type DailyRunner = (env: NodeJS.ProcessEnv) => Promise<string>;

export const DAILY_RUNNERS: Readonly<Record<DailyJob, DailyRunner>> = {
  indexer: runIndexerDaily,
  guardian: runGuardianDaily,
  janitor: runJanitorSurvey,
  "documenter-sweep": runDocumenterSweep,
};

/** How long a connection's project list is reused. */
const PROJECTS_TTL_MS = 60 * 60 * 1000;

export type RelaySchedulerDeps = {
  env: NodeJS.ProcessEnv;
  registry: TenantRegistry;
  secrets: SecretStore;
  claims: DailyRunClaims;
  runners?: Readonly<Record<DailyJob, DailyRunner>>;
  listProjects?: (opts: { apiUrl: string; token: string }) => Promise<EnrolledProject[]>;
  now?: () => number;
  log?: (line: string) => void;
};

/** The env a daily run gets: the connection's, plus the project as CI names it. */
export function projectRunEnv(
  base: NodeJS.ProcessEnv,
  project: EnrolledProject,
): NodeJS.ProcessEnv {
  return {
    ...base,
    CI_PROJECT_ID: project.id,
    CI_PROJECT_PATH: project.path,
    CI_PROJECT_URL: project.webUrl,
    CI_PROJECT_NAMESPACE: project.path.includes("/")
      ? project.path.slice(0, project.path.lastIndexOf("/"))
      : project.path,
    CI_DEFAULT_BRANCH: project.defaultBranch,
    ...(project.headSha ? { KIT_COMMIT_SHA: project.headSha } : {}),
  };
}

export function createRelayScheduler(deps: RelaySchedulerDeps) {
  const runners = deps.runners ?? DAILY_RUNNERS;
  const listProjects = deps.listProjects ?? listEnrolledGitLabProjects;
  const now = deps.now ?? Date.now;
  const log = deps.log ?? ((line: string) => console.log(`relay: scheduler ${line}`));
  const projectCache = new Map<string, { at: number; projects: EnrolledProject[] }>();
  let running: Promise<void> | null = null;

  const scheduled = async (): Promise<ForgeConnection[]> => {
    const own = (deps.env.KIT_RELAY_SCHEDULER ?? "").trim() === "on";
    const out: ForgeConnection[] = [];
    for (const tenant of await deps.registry.tenants()) {
      if (tenant.id === ENV_TENANT_ID && !own) continue;
      out.push(...tenant.connections.filter((c) => c.forge === "gitlab"));
    }
    return out;
  };

  const envFor = async (connection: ForgeConnection): Promise<NodeJS.ProcessEnv> => {
    const isDefault = connection.id === (await deps.registry.connection())?.id;
    if (isDefault) return deps.env;
    const tenant = await deps.registry.tenantOf(connection);
    const runtime = tenant
      ? await deps.registry.runtime(tenant.id).catch(() => null)
      : null;
    return connectionEnv({ base: deps.env, connection, runtime, secrets: deps.secrets });
  };

  const projectsOf = async (
    connection: ForgeConnection,
    env: NodeJS.ProcessEnv,
  ): Promise<EnrolledProject[]> => {
    const cached = projectCache.get(connection.id);
    if (cached && now() - cached.at < PROJECTS_TTL_MS) return cached.projects;
    const token = (env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "").trim();
    if (!token) throw new Error("no service token");
    const projects = await listProjects({ apiUrl: connection.apiUrl, token });
    projectCache.set(connection.id, { at: now(), projects });
    return projects;
  };

  async function tickOnce(): Promise<void> {
    const at = now();
    const day = utcDayOf(at);
    for (const connection of await scheduled()) {
      const jobs = dueJobs(at, slotsFor(connection.schedule));
      if (jobs.length === 0) continue;
      let env: NodeJS.ProcessEnv;
      let projects: EnrolledProject[];
      try {
        env = await envFor(connection);
        projects = await projectsOf(connection, env);
      } catch (error) {
        log(`connection=${connection.id} skipped: ${errorMessage(error)}`);
        continue;
      }
      for (const project of projects) {
        for (const job of jobs) {
          const key = { connectionId: connection.id, projectId: project.id, job, day };
          if (!(await deps.claims.claim(key))) continue;
          let outcome: { ok: boolean; detail: string };
          try {
            const line = await runners[job](projectRunEnv(env, project));
            outcome = { ok: true, detail: line };
          } catch (error) {
            outcome = { ok: false, detail: errorMessage(error) };
          }
          log(
            `${job} connection=${connection.id} project=${project.path} ` +
              `ok=${outcome.ok} ${outcome.detail}`,
          );
          await deps.claims.finish(key, outcome).catch((error: unknown) =>
            log(`finish failed ${job} project=${project.path}: ${errorMessage(error)}`)
          );
        }
      }
    }
  }

  return {
    /** One pass. A pass still running makes this one wait for it, not overlap. */
    tick(): Promise<void> {
      running ||= tickOnce()
        .catch((error: unknown) => log(`tick failed: ${errorMessage(error)}`))
        .finally(() => {
          running = null;
        });
      return running;
    },
    /** Tick every `intervalMs`; returns the stop function. */
    start(intervalMs = 5 * 60 * 1000): () => void {
      const timer = setInterval(() => void this.tick(), intervalMs);
      timer.unref?.();
      void this.tick();
      return () => clearInterval(timer);
    },
  };
}
