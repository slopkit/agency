/**
 * The two cleanup sweeps' shared walk of CLEANUP_GROUP.
 *
 * `cleanup-projects` archives test projects and `remove-archived-projects`
 * deletes archived ones. Both resolve the same group, page its projects the
 * same way, and answer a dry run by reading one target's access level. Those
 * copies have already drifted once (`cleanup-access.ts` records the fix), so
 * the walk lives here and each script keeps only what it selects and what it
 * does to the selection.
 *
 * No Node built-ins: both scripts run under `node --experimental-strip-types`
 * and their tests inject `fetchImpl`, so this module talks to the network only
 * through what the caller hands it.
 */

import { errorMessage } from "../src/errors.ts";
import { gitlabApiUrl } from "../src/gitlab/env.ts";
import { readAccessLevel, shortfallLine } from "./cleanup-access.ts";
import type { AccessRule, ProbeBody } from "./cleanup-access.ts";

export type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

export type Log = (...args: unknown[]) => void;

export const REQUEST_TIMEOUT_MS = 30_000;

/** The fields both sweeps read off a project; the rest of the listing is ignored. */
export type CleanupProject = {
  id: number;
  name: string;
  path_with_namespace: string;
  archived?: boolean;
  created_at: string;
  last_activity_at?: string;
};

/** What a run resolved before it walks anything. */
export type CleanupRun = {
  api: string;
  token: string;
  groupPath: string;
  olderThanDays: number;
  dryRun: boolean;
  cutoff: Date;
  headers: { "PRIVATE-TOKEN": string };
  fetchImpl: FetchImpl;
  log: Log;
  logError: Log;
};

export function parseOlderThanDays(args: string[], fallback = 3): number {
  const eq = args.find((a) => a.startsWith("--older-than-days="));
  if (eq) return Number(eq.slice("--older-than-days=".length));
  const i = args.indexOf("--older-than-days");
  if (i >= 0 && i + 1 < args.length) return Number(args[i + 1]);
  return fallback;
}

/**
 * Read the env, flags and endpoint a sweep needs, or `null` after saying why:
 * a run that never got as far as counting must not report a clean sweep.
 *
 * `tokenVars` is each sweep's own order — the archive sweep accepts the
 * narrower cleanup token first, the delete sweep only Owner-capable ones.
 */
export function readCleanupRun(opts: {
  args: string[];
  env: Record<string, string | undefined>;
  fetchImpl: FetchImpl;
  /** Token variables, most specific first; the first non-empty one wins. */
  tokenVars: readonly string[];
  /** "Cleaning" / "Removing": the verb the first line opens with. */
  verb: string;
  /** "test projects" / "archived projects": that line's subject. */
  subject: string;
  log?: Log;
  logError?: Log;
}): CleanupRun | null {
  const { args, env, fetchImpl } = opts;
  const log = opts.log ?? console.log;
  const logError = opts.logError ?? console.error;
  // A CI job, so the endpoint is the pipeline's: `CI_API_V4_URL` outranks
  // `GITLAB_HOST`, which is only the fallback.
  const api = gitlabApiUrl(env, "pipeline");
  const token = opts.tokenVars
    .map((name) => env[name] ?? "")
    .find((value) => value !== "") ?? "";
  const groupPath = env.CLEANUP_GROUP || "slopkit/dev-agency";
  const olderThanDays = parseOlderThanDays(args);
  const dryRun = args.includes("--dry-run");

  if (!token) {
    logError("ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set");
    return null;
  }
  if (!Number.isFinite(olderThanDays) || olderThanDays < 0) {
    logError("ERROR: --older-than-days must be a number >= 0");
    return null;
  }

  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - olderThanDays);
  log(`${opts.verb} ${opts.subject} older than ${olderThanDays}d in ${groupPath}`);
  log(`Cutoff: ${cutoff.toISOString()} dry-run=${dryRun}`);

  return {
    api,
    token,
    groupPath,
    olderThanDays,
    dryRun,
    cutoff,
    headers: { "PRIVATE-TOKEN": token },
    fetchImpl,
    log,
    logError,
  };
}

/**
 * Every project in the group's listing, all pages, or `null` when a read
 * failed. `archived` picks which listing GitLab returns; `what` is how a
 * failed page names itself in the log.
 */
export async function listGroupProjects(
  run: CleanupRun,
  opts: { archived: boolean; what: string },
): Promise<CleanupProject[] | null> {
  const groupRes = await run.fetchImpl(
    `${run.api}/groups/${encodeURIComponent(run.groupPath)}`,
    { headers: run.headers },
  );
  if (!groupRes.ok) {
    run.logError(
      `Failed to get group: ${groupRes.status} ${await groupRes.text()}`,
    );
    return null;
  }
  const group = await groupRes.json() as { id: number };

  const projects: CleanupProject[] = [];
  for (let page = 1; ; page++) {
    const res = await run.fetchImpl(
      `${run.api}/groups/${group.id}/projects?per_page=100&page=${page}` +
        `&include_subgroups=true&archived=${opts.archived}`,
      { headers: run.headers },
    );
    if (!res.ok) {
      run.logError(
        `Failed to list ${opts.what}: ${res.status} ${await res.text()}`,
      );
      return null;
    }
    const batch = await res.json() as CleanupProject[];
    // GitLab pages are finite: stop on an empty page or a short page.
    if (!batch.length) break;
    projects.push(...batch);
    if (batch.length < 100) break;
  }
  return projects;
}

/**
 * Prove a dry run's token can do the real run's work, on a target it will not
 * change: `GET /projects/:id` is a permission *read*, not a mutation, so a 403
 * there is about the token and fails the run rather than letting `--dry-run`
 * be green while the real run is guaranteed to 403.
 *
 * Returns true when the probe failed. An unreadable level fails nothing: a
 * listing shape this code does not understand must not invent a red.
 */
export async function probeCleanupAccess(
  run: CleanupRun,
  target: CleanupProject,
  rule: AccessRule,
): Promise<boolean> {
  let res: Response | null = null;
  try {
    res = await run.fetchImpl(`${run.api}/projects/${target.id}`, {
      headers: run.headers,
      signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
    });
  } catch (e) {
    run.logError(`probe: aborted: ${errorMessage(e)}`);
    return true;
  }
  if (res.ok) {
    const level = readAccessLevel(await res.json() as ProbeBody);
    run.log(
      `probe: token can read ${target.path_with_namespace} (access_level=${
        level ?? "unread"
      })`,
    );
    if (level !== null && level < rule.minimum) {
      run.logError(shortfallLine(rule, level, run.groupPath));
      return true;
    }
    return false;
  }
  if (res.status === 403) {
    run.logError(
      `probe: token cannot read ${target.path_with_namespace} — the token, not the selection, is the problem`,
    );
    await res.body?.cancel();
    return true;
  }
  run.logError(
    `probe: ${res.status} reading ${target.path_with_namespace}: ${
      (await res.text()).slice(0, 200)
    }`,
  );
  return true;
}
