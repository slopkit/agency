#!/usr/bin/env node
/**
 * Archive old integration-test projects (name prefix test-).
 *
 *   GITLAB_CLEANUP_TOKEN=… node --experimental-strip-types scripts/cleanup-projects.ts [--older-than-days 3] [--dry-run]
 *
 * Env: GITLAB_CLEANUP_TOKEN | GITLAB_TOKEN | GITLAB_GROUP_ACCESS_TOKEN,
 *      CI_API_V4_URL, GITLAB_HOST, CLEANUP_GROUP
 *
 * The token must be allowed to archive projects in CLEANUP_GROUP (Maintainer or
 * above; `CLEANUP_ACCESS` holds the level and the sentence a human reads). The
 * job exits non-zero if any archive request fails, and the last line states the
 * outcome: `archived=<n> failed=<m> skipped=<k> dry-run=<bool>`. A `--dry-run`
 * archives nothing but still probes one target with a read and compares the
 * level it reads with the minimum, so a token that cannot act fails the run
 * instead of printing a clean nothing.
 *
 * The group walk, the probe and the run's own flags live in `cleanup-group.ts`,
 * shared with `remove-archived-projects`.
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

export type Summary = {
  archived: number;
  failed: number;
  skipped: number;
  dryRun: boolean;
};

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
    tokenVars: [
      "GITLAB_CLEANUP_TOKEN",
      "GITLAB_TOKEN",
      "GITLAB_GROUP_ACCESS_TOKEN",
    ],
    verb: "Cleaning",
    subject: "test projects",
  });
  if (!run) return null;

  const projects = await listGroupProjects(run, {
    archived: false,
    what: "projects",
  });
  if (!projects) return null;

  const targets = projects.filter((p: CleanupProject) =>
    !p.archived && p.name.startsWith("test-") && new Date(p.created_at) < run.cutoff
  );
  run.log(`Found ${targets.length} / ${projects.length} to archive`);
  // `skipped` counts targets the archive call did not act on because the
  // project was already gone / already archiving (GitLab's Not Found errors).
  let archived = 0;
  let failed = 0;
  let skipped = 0;
  if (run.dryRun && targets.length) {
    if (await probeCleanupAccess(run, targets[0], CLEANUP_ACCESS.archive)) {
      failed += 1;
    }
  }
  let hinted = false;
  for (const p of targets) {
    run.log(`- ${p.path_with_namespace} (${p.created_at})`);
    if (run.dryRun) continue;
    let res: Response;
    try {
      res = await gitlabFetch({
        apiUrl: run.api,
        token: run.token,
        path: `/projects/${p.id}/archive`,
        method: "POST",
        fetchFn: run.fetchImpl,
      });
    } catch (e) {
      failed += 1;
      run.logError(`  → aborted: ${errorMessage(e)}`);
      continue;
    }
    if (res.ok) {
      archived += 1;
      run.log(`  → ${res.status}`);
      // Drain the body: an undrained connection can stall the fetch keep-alive pool.
      await res.body?.cancel();
      continue;
    }
    if (res.status === 404) {
      skipped += 1;
      run.log(`  → ${res.status} skipped`);
      await res.body?.cancel();
      continue;
    }
    failed += 1;
    run.logError(`  → ${res.status} ${await res.text()}`);
    if (res.status === 403 && !hinted) {
      hinted = true;
      run.logError(grantHint(CLEANUP_ACCESS.archive, run.groupPath));
    }
  }

  run.log(
    `archived=${archived} failed=${failed} skipped=${skipped} dry-run=${run.dryRun}`,
  );
  return { archived, failed, skipped, dryRun: run.dryRun };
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
