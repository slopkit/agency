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

import type { FetchImpl } from "../src/util/fetch.ts";
import { errorMessage } from "../src/errors.ts";
import { gitlabApiUrl } from "../src/gitlab/env.ts";
import { gitlabFetch, gitlabPages } from "../src/gitlab/http.ts";
import { flagValue } from "../src/util/cli-args.ts";
import { readAccessLevel, shortfallLine } from "./cleanup-access.ts";
import type { AccessRule, ProbeBody } from "./cleanup-access.ts";

export type Log = (...args: unknown[]) => void;

/** The options both cleanup sweeps' `main` takes, and their tests inject. */
export type CleanupRunOptions = {
  args: string[];
  env: Record<string, string | undefined>;
  fetchImpl: FetchImpl;
  log?: Log;
  logError?: Log;
};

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
  fetchImpl: FetchImpl;
  log: Log;
  logError: Log;
};

export function parseOlderThanDays(args: string[], fallback = 3): number {
  return Number(flagValue(args, "older-than-days") ?? fallback);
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
  // The pair owns this order: the narrower cleanup token is tried before the
  // general one, which is the override `CLEANUP_ACCESS` documents. The shape
  // takes an already-resolved credential and ranks no variables itself.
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
  const call = {
    apiUrl: run.api,
    token: run.token,
    fetchFn: run.fetchImpl,
  };
  const groupRes = await gitlabFetch({
    ...call,
    path: `/groups/${encodeURIComponent(run.groupPath)}`,
  });
  if (!groupRes.ok) {
    run.logError(
      `Failed to get group: ${groupRes.status} ${await groupRes.text()}`,
    );
    return null;
  }
  const group = await groupRes.json() as { id: number };

  try {
    const { items } = await gitlabPages<CleanupProject>({
      ...call,
      path: `/groups/${group.id}/projects?per_page=100` +
        `&include_subgroups=true&archived=${opts.archived}`,
      pageSize: 100,
      error: `Failed to list ${opts.what}`,
    });
    return items;
  } catch (e) {
    // A sweep that could not read its selection must not report a clean one.
    run.logError(errorMessage(e));
    return null;
  }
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
    res = await gitlabFetch({
      apiUrl: run.api,
      token: run.token,
      path: `/projects/${target.id}`,
      fetchFn: run.fetchImpl,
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
