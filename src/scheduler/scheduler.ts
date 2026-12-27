/**
 * The relay's scheduler for the daily roles.
 *
 * Every tick it walks the tenants' GitLab connections, lists each one's
 * enrolled projects, and for every job whose slot on a project has passed
 * today claims the run and starts it. Each project has its own minute inside a
 * job's window (`jobs.ts`), so the starts spread over the window instead of
 * landing in one tick.
 *
 * The relay's own tenant starts the project's manual CI job (`ci-jobs.ts`):
 * the run gets a checkout, a job log and the project's own CI/CD variables,
 * and a project opts in per role with `KIT_DAILY_JOBS`. A stored connection's
 * projects carry no such jobs, so the relay runs the role itself, with the
 * connection's env plus the project the way a CI job's env names it.
 *
 * The own tenant is scheduled only with `KIT_RELAY_SCHEDULER=on`, so turning
 * it on and deleting the old pipeline schedules is one deliberate switch
 * rather than a day with every role run twice.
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
import { playCiJobs, type CiJobOutcome, type PlayCiJobsOpts } from "./ci-jobs.ts";
import { listEnrolledGitLabProjects, type EnrolledProject } from "./gitlab-projects.ts";
import { utcDay } from "../util/day.ts";
import {
  anyWindowOpen,
  CI_JOBS,
  dueJobs,
  slotsFor,
  type DailyJob,
} from "./jobs.ts";

export type DailyRunner = (env: NodeJS.ProcessEnv) => Promise<string>;

/** In-process runs for stored connections. The steward is the agency's own: none. */
export const DAILY_RUNNERS: Readonly<Partial<Record<DailyJob, DailyRunner>>> = {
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
  runners?: Readonly<Partial<Record<DailyJob, DailyRunner>>>;
  playJobs?: (opts: PlayCiJobsOpts) => Promise<CiJobOutcome>;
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
  const playJobs = deps.playJobs ?? playCiJobs;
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

  /** The own tenant's projects run the role as their CI job. */
  const viaCi = (connection: ForgeConnection): boolean =>
    connection.tenantId === ENV_TENANT_ID;

  const envFor = async (connection: ForgeConnection): Promise<NodeJS.ProcessEnv> => {
    const isDefault = connection.id === (await deps.registry.connection())?.id;
    if (isDefault) return deps.env;
    const tenant = await deps.registry.tenantOf(connection);
    const runtime = tenant
      ? await deps.registry.runtime(tenant.id).catch(() => null)
      : null;
    return connectionEnv({ base: deps.env, connection, runtime, secrets: deps.secrets });
  };

  const tokenOf = (env: NodeJS.ProcessEnv): string =>
    (env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "").trim();

  const projectsOf = async (
    connection: ForgeConnection,
    env: NodeJS.ProcessEnv,
  ): Promise<EnrolledProject[]> => {
    const cached = projectCache.get(connection.id);
    if (cached && now() - cached.at < PROJECTS_TTL_MS) return cached.projects;
    const token = tokenOf(env);
    if (!token) throw new Error("no service token");
    const projects = await listProjects({ apiUrl: connection.apiUrl, token });
    projectCache.set(connection.id, { at: now(), projects });
    return projects;
  };

  /** Start one job on one project; the line says how and what happened. */
  async function startJob(
    connection: ForgeConnection,
    env: NodeJS.ProcessEnv,
    project: EnrolledProject,
    job: DailyJob,
  ): Promise<{ ok: boolean; detail: string }> {
    if (viaCi(connection)) {
      const outcome = await playJobs({
        apiUrl: connection.apiUrl,
        token: tokenOf(env),
        projectId: project.id,
        ref: project.defaultBranch,
        jobs: CI_JOBS[job],
      });
      return { ok: true, detail: `via=ci ${outcome.started ? "" : "skipped "}${outcome.detail}` };
    }
    const runner = runners[job];
    if (!runner) return { ok: true, detail: "via=relay skipped no in-process run" };
    return { ok: true, detail: `via=relay ${await runner(projectRunEnv(env, project))}` };
  }

  async function tickOnce(): Promise<void> {
    const at = now();
    const day = utcDay(at);
    for (const connection of await scheduled()) {
      const slots = slotsFor(connection.schedule);
      if (!anyWindowOpen(at, slots)) continue;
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
        for (const job of dueJobs(at, slots, project.id)) {
          if (!viaCi(connection) && !runners[job]) continue;
          const key = { connectionId: connection.id, projectId: project.id, job, day };
          if (!(await deps.claims.claim(key))) continue;
          let outcome: { ok: boolean; detail: string };
          try {
            outcome = await startJob(connection, env, project, job);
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
