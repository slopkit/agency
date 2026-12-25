/**
 * Resolve clone URL + MR branch from the GitLab API.
 */

import { gitlabFetch } from "../gitlab/http.ts";

export type JobCloneTarget = {
  cloneUrl: string;
  branch: string;
};

/**
 * Roles whose workdir needs the full history.
 *
 * The janitor reads history as part of its job: blame, deleted code, and how
 * an abstraction grew all need the parent commits. The reviewer, developer
 * and documenter diff the MR against its target (`git diff
 * origin/<target>...HEAD`), and the developer merges the target in to resolve
 * a conflict. Rig's default clone is `--depth 1 --branch <source>`, which has
 * neither the target branch nor a merge base: a reviewer on it saw
 * `fatal: bad revision 'HEAD~1'` and read the whole tree as the diff.
 */
const FULL_HISTORY_ROLES = new Set(["janitor", "reviewer", "developer", "documenter"]);

/**
 * Clone depth for a role's workdir, or `undefined` for the runtime default.
 * Rig takes `0` to mean "full history" and omits the depth flag; the survey
 * CLI passes the same value through the create API, and the relay through
 * `workdirDepth`.
 */
export function cloneDepthForRole(role: string): number | undefined {
  return FULL_HISTORY_ROLES.has(role) ? 0 : undefined;
}

export type ResolveJobCloneOpts = {
  projectId: string;
  mrIid: number;
  apiUrl: string;
  token: string;
  /** Post-merge split/epic-split need the landing branch, not the MR source. */
  branch?: "source" | "target";
  /** A wake with no MR (the sweep): clone this branch instead of a source branch. */
  defaultBranch?: string;
  fetchFn?: typeof fetch;
};

/**
 * GET project `http_url_to_repo` and MR source or target branch.
 * Injectable fetch for unit tests.
 */
export async function resolveJobClone(
  opts: ResolveJobCloneOpts,
): Promise<JobCloneTarget> {
  const fetchFn = opts.fetchFn ?? fetch;
  const call = {
    apiUrl: opts.apiUrl,
    token: opts.token,
    fetchFn,
  };
  const projectPath = `/projects/${encodeURIComponent(opts.projectId)}`;

  const projectRes = await gitlabFetch({ ...call, path: projectPath });
  if (!projectRes.ok) {
    throw new Error(
      `resolveJobClone project: ${projectRes.status} ${await projectRes.text()}`,
    );
  }
  const project = await projectRes.json() as {
    http_url_to_repo?: string;
    default_branch?: string;
  };
  const cloneUrl = (project.http_url_to_repo || "").trim();

  if (opts.mrIid <= 0) {
    const branch = (
      opts.defaultBranch ||
      project.default_branch ||
      ""
    ).trim();
    if (!cloneUrl) throw new Error("resolveJobClone: missing http_url_to_repo");
    if (!branch) throw new Error("resolveJobClone: missing default_branch");
    return { cloneUrl, branch };
  }

  const mrRes = await gitlabFetch({
    ...call,
    path: `${projectPath}/merge_requests/${opts.mrIid}`,
  });
  if (!mrRes.ok) {
    throw new Error(
      `resolveJobClone mr: ${mrRes.status} ${await mrRes.text()}`,
    );
  }
  const mr = await mrRes.json() as {
    source_branch?: string;
    target_branch?: string;
  };
  const prefer = opts.branch ?? "source";
  const rawBranch = prefer === "target" ? mr.target_branch : mr.source_branch;
  const branch = (rawBranch ?? "").trim();
  if (!cloneUrl) throw new Error("resolveJobClone: missing http_url_to_repo");
  if (!branch) {
    throw new Error(
      prefer === "target"
        ? "resolveJobClone: missing target_branch"
        : "resolveJobClone: missing source_branch",
    );
  }
  return { cloneUrl, branch };
}
