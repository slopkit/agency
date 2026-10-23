#!/usr/bin/env node
/**
 * Archive old integration-test projects (name prefix test-).
 *
 *   GITLAB_CLEANUP_TOKEN=… node --experimental-strip-types scripts/cleanup-projects.ts [--older-than-days 3] [--dry-run]
 *
 * The token must be allowed to archive projects in CLEANUP_GROUP (an Owner
 * token). The job exits non-zero if any archive request fails, and the last
 * line states the outcome: `archived=<n> failed=<m> skipped=<k> dry-run=<bool>`.
 */

type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

const REQUEST_TIMEOUT_MS = 30_000;

export type Project = {
  id: number;
  name: string;
  path_with_namespace: string;
  archived: boolean;
  created_at: string;
};

export type RunOptions = {
  args: string[];
  env: Record<string, string | undefined>;
  fetchImpl: FetchImpl;
  log?: (...args: unknown[]) => void;
  logError?: (...args: unknown[]) => void;
};

export function parseOlderThanDays(args: string[], fallback = 3): number {
  const eq = args.find((a) => a.startsWith("--older-than-days="));
  if (eq) return Number(eq.slice("--older-than-days=".length));
  const i = args.indexOf("--older-than-days");
  if (i >= 0 && i + 1 < args.length) return Number(args[i + 1]);
  return fallback;
}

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
  const host = env.GITLAB_HOST || "gitlab.techtailors.net";
  const api = `https://${host}/api/v4`;
  const token = env.GITLAB_CLEANUP_TOKEN ||
    env.GITLAB_TOKEN ||
    env.GITLAB_GROUP_ACCESS_TOKEN || "";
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
  log(`Cleaning test projects older than ${olderThanDays}d in ${groupPath}`);
  log(`Cutoff: ${cutoff.toISOString()} dry-run=${dryRun}`);

  const groupRes = await fetchImpl(
    `${api}/groups/${encodeURIComponent(groupPath)}`,
    { headers },
  );
  if (!groupRes.ok) {
    logError(
      `Failed to get group: ${groupRes.status} ${await groupRes.text()}`,
    );
    return null;
  }
  const group = await groupRes.json() as { id: number };

  const projects: Project[] = [];
  for (let page = 1; ; page++) {
    const res = await fetchImpl(
      `${api}/groups/${group.id}/projects?per_page=100&page=${page}` +
        `&include_subgroups=true&archived=false`,
      { headers },
    );
    if (!res.ok) {
      logError(`Failed to list projects: ${res.status} ${await res.text()}`);
      return null;
    }
    const batch = await res.json() as Project[];
    // GitLab pages are finite: stop on an empty page or a short page.
    if (!batch.length) break;
    projects.push(...batch);
    if (batch.length < 100) break;
  }

  const targets = projects.filter((p) =>
    !p.archived && p.name.startsWith("test-") && new Date(p.created_at) < cutoff
  );
  log(`Found ${targets.length} / ${projects.length} to archive`);
  // `skipped` counts targets the archive call did not act on because the
  // project was already gone / already archiving (GitLab's Not Found errors).
  let archived = 0;
  let failed = 0;
  let skipped = 0;
  let hinted = false;
  for (const p of targets) {
    log(`- ${p.path_with_namespace} (${p.created_at})`);
    if (dryRun) continue;
    let res: Response;
    try {
      res = await fetchImpl(`${api}/projects/${p.id}/archive`, {
        method: "POST",
        headers,
        signal: AbortSignal.timeout(REQUEST_TIMEOUT_MS),
      });
    } catch (e) {
      failed += 1;
      logError(`  → aborted: ${e instanceof Error ? e.message : String(e)}`);
      continue;
    }
    if (res.ok) {
      archived += 1;
      log(`  → ${res.status}`);
      // Drain the body: an undrained connection can stall the fetch keep-alive pool.
      await res.body?.cancel();
      continue;
    }
    if (res.status === 404) {
      skipped += 1;
      log(`  → ${res.status} skipped`);
      await res.body?.cancel();
      continue;
    }
    failed += 1;
    logError(`  → ${res.status} ${await res.text()}`);
    if (res.status === 403 && !hinted) {
      hinted = true;
      logError(
        `hint: token lacks Owner on ${groupPath} — grants are a human action`,
      );
    }
  }

  log(
    `archived=${archived} failed=${failed} skipped=${skipped} dry-run=${dryRun}`,
  );
  return { archived, failed, skipped, dryRun };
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
