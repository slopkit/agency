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
import { gitlabApiUrl } from "../src/gitlab/env.ts";
import { resolveWebhookToken } from "../src/cli/ensure-webhook.ts";

const TOKEN = process.env.GITLAB_TOKEN ||
  process.env.GITLAB_GROUP_ACCESS_TOKEN || "";
const GROUP = process.env.KIT_GROUP || "slopkit";
const dryRun = process.argv.includes("--dry-run");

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
 * - `kit-memory` is the group wiki store and has no agentic CI (no relay hook to
 *   refresh), so it is excluded by path too.
 */
export function selectEnrollableProjects(
  projects: EnrollableProject[],
  opts: { testNamespace?: string; excludePaths?: string[] } = {},
): EnrollableProject[] {
  const testNamespace = opts.testNamespace ?? "slopkit/dev-agency";
  const excludePaths = opts.excludePaths ?? ["slopkit/kit-memory"];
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
export async function listGroupProjects(
  group: string,
  opts: { fetchImpl?: FetchImpl; api?: string; token?: string } = {},
): Promise<EnrollableProject[]> {
  const fetchImpl = opts.fetchImpl ?? fetch;
  // Resolved per call, not at import: a test that varies the environment must
  // see the request move, and this helper reads the process environment.
  const api = opts.api ?? gitlabApiUrl(process.env, "pipeline");
  const token = opts.token ?? TOKEN;
  const headers = { "PRIVATE-TOKEN": token };

  const groupRes = await fetchImpl(`${api}/groups/${encodeURIComponent(group)}`, {
    headers,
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

  const projects: EnrollableProject[] = [];
  for (let page = 1; ; page++) {
    const res = await fetchImpl(
      `${api}/groups/${id}/projects` +
        `?per_page=100&page=${page}&include_subgroups=true`,
      { headers },
    );
    if (!res.ok) {
      throw new Error(`list projects: ${res.status} ${await res.text()}`);
    }
    const batch = await res.json() as EnrollableProject[];
    if (!batch.length) break;
    projects.push(...batch);
  }
  return projects;
}

async function main() {
  if (!TOKEN) {
    console.error("ERROR: GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN not set");
    process.exit(1);
  }
  const hookUrl = (process.env.KIT_WEBHOOK_URL || "").trim();
  const webhookToken = resolveWebhookToken(process.env);
  // Refuse a partial sweep: registering half the hooks (or none, without the
  // secret) would only look like a clean run.
  if (!hookUrl || !webhookToken) {
    console.error(
      "ERROR: KIT_WEBHOOK_URL and KIT_WEBHOOK_TOKEN|GITLAB_WEBHOOK_TOKEN " +
        "required — refusing a partial refresh",
    );
    process.exit(1);
  }

  const api = gitlabApiUrl(process.env, "pipeline");
  const all = await listGroupProjects(GROUP, { api });
  const projects = selectEnrollableProjects(all);
  console.log(
    `refresh-webhooks group=${GROUP} projects=${projects.length}/${all.length} ` +
      `dry-run=${dryRun}`,
  );

  if (dryRun) {
    for (const p of projects) {
      console.log(`would refresh ${p.path_with_namespace} (${p.id})`);
    }
    return;
  }

  const { updated, failed } = await refreshHooks(projects, async (project) => {
    const gitlab = createGitLabClient({
      apiUrl: api,
      projectId: String(project.id),
      token: TOKEN,
    });
    await gitlab.ensureProjectWebhook({ url: hookUrl, token: webhookToken });
  });
  console.log(`refresh-webhooks done updated=${updated} failed=${failed.length}`);
  if (failed.length > 0) {
    // A partial sweep must not look like a clean run.
    process.exit(1);
  }
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main().catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
