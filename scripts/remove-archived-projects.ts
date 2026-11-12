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
 */

import { gitlabApiUrl } from "../src/gitlab/env.ts";
import {
  CLEANUP_ACCESS,
  grantHint,
  readAccessLevel,
  shortfallLine,
} from "./cleanup-access.ts";
import type { ProbeBody } from "./cleanup-access.ts";

type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 30_000;

export type Project = {
  id: number;
  name: string;
  path_with_namespace: string;
  archived?: boolean;
  created_at: string;
  last_activity_at?: string;
};

export type RunOptions = {
  args: string[];
  env: Record<string, string | undefined>;
  fetchImpl: FetchImpl;
  log?: (...args: unknown[]) => void;
  logError?: (...args: unknown[]) => void;
};

export function projectAgeAt(p: Project): Date {
  return new Date(p.last_activity_at || p.created_at);
}

export function parseOlderThanDays(args: string[], fallback = 3): number {
  const eq = args.find((a) => a.startsWith("--older-than-days="));
  if (eq) return Number(eq.slice("--older-than-days=".length));
  const i = args.indexOf("--older-than-days");
  if (i >= 0 && i + 1 < args.length) return Number(args[i + 1]);
  return fallback;
}

export type Summary = { deleted: number; failed: number; dryRun: boolean };

export async function main({
  args,
  env,
  fetchImpl,
  log = console.log,
  logError = console.error,
}: RunOptions): Promise<Summary | null> {
  // A CI job, so the endpoint is the pipeline's: `CI_API_V4_URL` outranks
  // `GITLAB_HOST`, which is only the fallback.
  const api = gitlabApiUrl(env, "pipeline");
  const token = env.GITLAB_TOKEN || env.GITLAB_GROUP_ACCESS_TOKEN || "";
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

  const headers = { "PRIVATE-TOKEN": token };
  const cutoff = new Date();
  cutoff.setDate(cutoff.getDate() - olderThanDays);
  log(`Removing archived projects older than ${olderThanDays}d in ${groupPath}`);
  log(`Cutoff: ${cutoff.toISOString()} dry-run=${dryRun}`);

  const groupRes = await fetchImpl(
    `${api}/groups/${encodeURIComponent(groupPath)}`,
    { headers },
  );
  if (!groupRes.ok) {
    logError(`Failed to get group: ${groupRes.status} ${await groupRes.text()}`);
    return null;
  }
  const group = await groupRes.json() as { id: number };

  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const res = await fetchImpl(
      `${api}/groups/${group.id}/projects?per_page=100&page=${page}` +
        `&include_subgroups=true&archived=true`,
      { headers },
    );
    if (!res.ok) {
      logError(
        `Failed to list archived projects: ${res.status} ${await res.text()}`,
      );
      return null;
    }
    const batch = await res.json() as Project[];
    // GitLab pages are finite: stop on an empty page or a short page.
    if (!batch.length) break;
    projects.push(...batch);
    if (batch.length < 100) break;
  }

  const targets = projects.filter((p) =>
    projectAgeAt(p) < cutoff &&
    !p.path_with_namespace.includes("-deletion_scheduled-")
  );
  log(`Found ${targets.length} / ${projects.length} archived to delete`);

  let deleted = 0;
  let failed = 0;
  if (dryRun && targets.length) {
    // A dry run that touches nothing cannot prove the token can. Ask GitLab for
    // the one thing the real run needs, on a target it will not change: GET
    // /projects/:id is a permission *read*, not a mutation — a 403 there means
    // the token, not the selection, so it fails the run rather than letting
    // `--dry-run` be green while the real run is guaranteed to 403.
    const probe = targets[0];
    let res: Response | null = null;
    try {
      res = await fetchImpl(`${api}/projects/${probe.id}`, {
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      failed += 1;
      logError(`probe: aborted: ${e instanceof Error ? e.message : String(e)}`);
    }
    if (res?.ok) {
      const level = readAccessLevel(await res.json() as ProbeBody);
      log(
        `probe: token can read ${probe.path_with_namespace} (access_level=${
          level ?? "unread"
        })`,
      );
      if (level !== null && level < CLEANUP_ACCESS.delete.minimum) {
        // Counts as a failed probe, not a warning: this is the gap job 80892
        // showed, where archiving succeeded at Maintainer and every DELETE 403'd.
        // An unreadable level fails nothing.
        failed += 1;
        logError(shortfallLine(CLEANUP_ACCESS.delete, level, groupPath));
      }
    } else if (res) {
      failed += 1;
      if (res.status === 403) {
        logError(
          `probe: token cannot read ${probe.path_with_namespace} — the token, not the selection, is the problem`,
        );
        await res.body?.cancel();
      } else {
        logError(
          `probe: ${res.status} reading ${probe.path_with_namespace}: ${
            (await res.text()).slice(0, 200)
          }`,
        );
      }
    }
  }
  let hinted = false;
  for (const p of targets) {
    log(`- ${p.path_with_namespace} (${projectAgeAt(p).toISOString()})`);
    if (dryRun) continue;
    let res: Response;
    try {
      res = await fetchImpl(`${api}/projects/${p.id}`, {
        method: "DELETE",
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      failed += 1;
      logError(`  → aborted: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    const body = await res.text();
    log(`  → ${res.status}${body ? ` ${body}` : ""}`);
    // 202: GitLab accepted the deletion and will finish it in the background.
    if (res.ok) {
      deleted += 1;
      continue;
    }
    failed += 1;
    if (res.status === 403 && !hinted) {
      hinted = true;
      logError(grantHint(CLEANUP_ACCESS.delete, groupPath));
    }
  }

  log(`deleted=${deleted} failed=${failed} dry-run=${dryRun}`);
  return { deleted, failed, dryRun };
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
