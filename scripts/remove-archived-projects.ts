#!/usr/bin/env node
/**
 * Permanently delete archived projects in CLEANUP_GROUP older than N days.
 *
 *   GITLAB_TOKEN=… node --experimental-strip-types scripts/remove-archived-projects.ts [--older-than-days 3] [--dry-run]
 *
 * Env: GITLAB_TOKEN | GITLAB_GROUP_ACCESS_TOKEN, CI_API_V4_URL, GITLAB_HOST,
 *      CLEANUP_GROUP
 *
 * Age uses last_activity_at, then created_at (GitLab simple listings have no archived_at).
 * Exits 1 when any DELETE failed. A `--dry-run` makes no mutation and exits 1
 * when its read probe on the first target fails, or when the level it reads is
 * below the Owner that deleting needs (`CLEANUP_ACCESS` holds both): a token
 * that cannot read a project, or cannot delete it, is worth failing for.
 *
 * The group walk, the probe and the run's own flags live in `cleanup-group.ts`,
 * shared with `cleanup-projects`.
 */

import { errorMessage } from "../src/errors.ts";
import { gitlabFetch } from "../src/gitlab/http.ts";
import { CLEANUP_ACCESS, grantHint } from "./cleanup-access.ts";
import {
  listGroupProjects,
  probeCleanupAccess,
  readCleanupRun,
} from "./cleanup-group.ts";
import type { CleanupProject, Log } from "./cleanup-group.ts";
import type { FetchImpl } from "../src/util/fetch.ts";

export type RunOptions = {
  args: string[];
  env: Record<string, string | undefined>;
  fetchImpl: FetchImpl;
  log?: Log;
  logError?: Log;
};

export function projectAgeAt(p: CleanupProject): Date {
  return new Date(p.last_activity_at || p.created_at);
}

export type Summary = { deleted: number; failed: number; dryRun: boolean };

export async function main({
  args,
  env,
  fetchImpl,
  log = console.log,
  logError = console.error,
}: RunOptions): Promise<Summary | null> {
  const run = readCleanupRun({
    args,
    env,
    fetchImpl,
    log,
    logError,
    tokenVars: ["GITLAB_TOKEN", "GITLAB_GROUP_ACCESS_TOKEN"],
    verb: "Removing",
    subject: "archived projects",
  });
  if (!run) return null;

  const projects = await listGroupProjects(run, {
    archived: true,
    what: "archived projects",
  });
  if (!projects) return null;

  const targets = projects.filter((p) =>
    projectAgeAt(p) < run.cutoff &&
    !p.path_with_namespace.includes("-deletion_scheduled-")
  );
  run.log(`Found ${targets.length} / ${projects.length} archived to delete`);

  let deleted = 0;
  let failed = 0;
  if (run.dryRun && targets.length) {
    if (await probeCleanupAccess(run, targets[0], CLEANUP_ACCESS.delete)) {
      failed += 1;
    }
  }
  let hinted = false;
  for (const p of targets) {
    run.log(`- ${p.path_with_namespace} (${projectAgeAt(p).toISOString()})`);
    if (run.dryRun) continue;
    let res: Response;
    try {
      res = await gitlabFetch({
        apiUrl: run.api,
        token: run.token,
        path: `/projects/${p.id}`,
        method: "DELETE",
        fetchFn: run.fetchImpl,
      });
    } catch (e) {
      failed += 1;
      run.logError(`  → aborted: ${errorMessage(e)}`);
      continue;
    }
    const body = await res.text();
    run.log(`  → ${res.status}${body ? ` ${body}` : ""}`);
    // 202: GitLab accepted the deletion and will finish it in the background.
    if (res.ok) {
      deleted += 1;
      continue;
    }
    failed += 1;
    if (res.status === 403 && !hinted) {
      hinted = true;
      run.logError(grantHint(CLEANUP_ACCESS.delete, run.groupPath));
    }
  }

  run.log(`deleted=${deleted} failed=${failed} dry-run=${run.dryRun}`);
  return { deleted, failed, dryRun: run.dryRun };
}

if (import.meta.main) {
  const summary = await main({
    args: process.argv.slice(2),
    env: process.env,
    fetchImpl: fetch,
  });
  // null means the run never got as far as counting (bad token, bad flag).
  process.exitCode = summary !== null && summary.failed === 0 ? 0 : 1;
}
