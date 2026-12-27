#!/usr/bin/env node
/**
 * Refresh the relay webhook on every enrolled project (daily maintenance).
 *
 * Enrollments are not recorded anywhere: an enrolled project is a real project
 * in the SlopKit group wired to the relay. This enumerates the group and calls
 * `ensureProjectWebhook` per project, which is a PUT for an existing hook — so a
 * project whose hook predates `pipeline_events` gets the new event set in place.
 *
 * Env: GITLAB_TOKEN, KIT_WEBHOOK_URL, KIT_WEBHOOK_TOKEN|GITLAB_WEBHOOK_TOKEN,
 *      CI_API_V4_URL, GITLAB_HOST, KIT_GROUP (default slopkit)
 * Flags: --dry-run
 *
 * Runs as a CI job, so the endpoint is the pipeline's: `gitlabApiUrl` in
 * pipeline mode, where `CI_API_V4_URL` outranks `GITLAB_HOST`.
 */
import { errorMessage } from "../src/errors.ts";
import { createGitLabClient } from "../src/gitlab/client.ts";
import { gitlabApiUrl, gitlabToken } from "../src/gitlab/env.ts";
import { splitGroupProjects } from "../src/gitlab/group-projects.ts";
import { gitlabFetch, gitlabPages } from "../src/gitlab/http.ts";
import { resolveWebhookToken } from "../src/cli/ensure-webhook.ts";

export type EnrollableProject = {
  id: number;
  name: string;
  path_with_namespace: string;
  archived?: boolean;
};

/**
 * The projects a daily refresh should touch.
 *
 * - archived projects are skipped: they have no pipelines to report.
 * - `test-*` throwaways live in `slopkit/dev-agency` and are excluded by path
 *   prefix, so the sweep never races the integration suite's cleanup.
 * - `kit-memory`, `kit-memory-flat-wiki` and `kit-memory-tiered` are the group wiki stores and have no
 *   agentic CI (no relay hook to refresh), so they are excluded by path too.
 */
export function selectEnrollableProjects(
  projects: EnrollableProject[],
  opts: { testNamespace?: string; excludePaths?: string[] } = {},
): EnrollableProject[] {
  const testNamespace = opts.testNamespace ?? "slopkit/dev-agency";
  const excludePaths = opts.excludePaths ?? [
    "slopkit/kit-memory",
    "slopkit/kit-memory-flat-wiki",
    "slopkit/kit-memory-tiered",
  ];
  // Accept either the full path (`slopkit/dev-agency`) or the bare namespace
  // (`dev-agency`, as `session-opener.ts` resolves it) so the exclusion does not
  // silently miss when the caller passes the short form.
  const testPrefixes = new Set([testNamespace, `slopkit/${testNamespace}`]);
  return projects.filter((p) => {
    if (p.archived) return false;
    const path = p.path_with_namespace;
    for (const prefix of testPrefixes) {
      if (path.startsWith(`${prefix}/`)) return false;
    }
    if (excludePaths.includes(path)) return false;
    return true;
  });
}

/**
 * Run the per-project refresh and report the accounting. Split out so the
 * failure count and the "keep going" behavior are unit-testable without GitLab.
 */
export async function refreshHooks(
  projects: EnrollableProject[],
  refresh: (project: EnrollableProject) => Promise<void>,
  log: (line: string) => void = console.log,
): Promise<{ updated: number; failed: EnrollableProject[] }> {
  let updated = 0;
  const failed: EnrollableProject[] = [];
  for (const project of projects) {
    try {
      await refresh(project);
      updated += 1;
      log(`hook refreshed id=${project.id} project=${project.path_with_namespace}`);
    } catch (error) {
      const message = errorMessage(error);
      failed.push(project);
      log(`hook refresh FAILED project=${project.path_with_namespace}: ${message}`);
    }
  }
  return { updated, failed };
}

export type FetchImpl = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/**
 * Every project in the group and its subgroups, in GitLab's own order.
 *
 * The group is resolved once to its numeric id before paging: `GET /groups/:path`
 * is stable, while `GET /groups/:path/projects` fails with a 500 on this instance
 * (the sweep used to die there before reaching its first project).
 */
export type GroupProjectListing = {
  projects: EnrollableProject[];
  shared: EnrollableProject[];
};

export async function listGroupProjects(
  group: string,
  opts: { fetchImpl?: FetchImpl; api?: string; token?: string } = {},
): Promise<GroupProjectListing> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  // Resolved per call, not at import: a test that varies the environment must
  // see the request move, and this helper reads the process environment. The
  // credential comes from the shared rule, so this file ranks no variables.
  const call = {
    apiUrl: opts.api ?? gitlabApiUrl(process.env, "pipeline"),
    token: opts.token ?? gitlabToken(process.env),
    fetchFn: fetchImpl,
  };

  const groupRes = await gitlabFetch({
    ...call,
    path: `/groups/${encodeURIComponent(group)}`,
  });
  if (!groupRes.ok) {
    throw new Error(`resolve group ${group}: ${groupRes.status} ${await groupRes.text()}`);
  }
  const body = await groupRes.json() as { id?: unknown };
  const id = body?.id;
  // Paging `/groups/undefined/projects` would loop until GitLab answers an empty
  // page (or not at all); name the real problem instead.
  if (typeof id !== "number") {
    throw new Error(`resolve group ${group}: no numeric id in response`);
  }

  const { items } = await gitlabPages<EnrollableProject>({
    ...call,
    path: `/groups/${id}/projects?per_page=100&include_subgroups=true&with_shared=false`,
    pageSize: 100,
    error: "list projects",
  });
  return splitGroupProjects(items, group);
}

export type RunOptions = {
  args?: string[];
  env?: NodeJS.ProcessEnv;
  fetchImpl?: FetchImpl;
  refreshProject?: (project: EnrollableProject) => Promise<void>;
  log?: (line: string) => void;
  logError?: (line: string) => void;
};

export async function main(opts: RunOptions = {}): Promise<number> {
  const args = opts.args ?? [];
  const env = opts.env ?? process.env;
  const log = opts.log ?? console.log;
  const logError = opts.logError ?? console.error;
  const dryRun = args.includes("--dry-run");
  const group = env.KIT_GROUP || "slopkit";
  const token = gitlabToken(env);
  if (!token) {
    logError("ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set");
    return 1;
  }
  const hookUrl = (env.KIT_WEBHOOK_URL || "").trim();
  const webhookToken = resolveWebhookToken(env);
  // Refuse a partial sweep: registering half the hooks (or none, without the
  // secret) would only look like a clean run.
  if (!hookUrl || !webhookToken) {
    logError(
      "ERROR: KIT_WEBHOOK_URL and KIT_WEBHOOK_TOKEN|GITLAB_WEBHOOK_TOKEN " +
        "required — refusing a partial refresh",
    );
    return 1;
  }

  const api = gitlabApiUrl(env, "pipeline");
  const listing = await listGroupProjects(group, {
    api,
    token,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  const projects = selectEnrollableProjects(listing.projects);
  const total = listing.projects.length + listing.shared.length;
  log(
    `refresh-webhooks group=${group} projects=${projects.length}/${total} ` +
      `shared=${listing.shared.length} dry-run=${dryRun}`,
  );
  for (const project of listing.shared) {
    log(
      `skip shared project=${project.path_with_namespace}` +
        ` (not a project of group ${group})`,
    );
  }

  if (dryRun) {
    for (const p of projects) {
      log(`would refresh ${p.path_with_namespace} (${p.id})`);
    }
    return 0;
  }

  const refreshProject = opts.refreshProject ?? (async (project) => {
    const gitlab = createGitLabClient({
      apiUrl: api,
      projectId: String(project.id),
      token,
    });
    await gitlab.ensureProjectWebhook({ url: hookUrl, token: webhookToken });
  });
  const { updated, failed } = await refreshHooks(projects, refreshProject, log);
  log(`refresh-webhooks done updated=${updated} failed=${failed.length}`);
  // A partial sweep must not look like a clean run.
  return failed.length > 0 ? 1 : 0;
}

if (import.meta.main) {
  main({
    args: process.argv.slice(2),
    env: process.env,
    fetchImpl: fetch,
  }).then(
    (code) => {
      process.exitCode = code;
    },
    (err) => {
      console.error(err);
      process.exitCode = 1;
    },
  );
}
