/**
 * The projects a GitLab connection has enrolled: those its token is a member
 * of, not archived, with `.slopkit/config.ts` (or `.mjs`) on the default
 * branch. That file is the enrolment; the relay reads its existence only,
 * never runs it.
 */
import { gitlabFetch } from "../gitlab/http.ts";

export type EnrolledProject = {
  id: string;
  path: string;
  webUrl: string;
  defaultBranch: string;
  /** The default branch's head, which a daily run reviews. */
  headSha?: string;
};

const CONFIG_FILES = [".slopkit/config.ts", ".slopkit/config.mjs"];
const PAGE_LIMIT = 20;

export async function listEnrolledGitLabProjects(opts: {
  apiUrl: string;
  token: string;
  fetchFn?: typeof fetch;
}): Promise<EnrolledProject[]> {
  const call = (path: string, method = "GET") =>
    gitlabFetch({
      apiUrl: opts.apiUrl,
      token: opts.token,
      path,
      method,
      ...(opts.fetchFn ? { fetchFn: opts.fetchFn } : {}),
    });
  const out: EnrolledProject[] = [];
  for (let page = 1; page <= PAGE_LIMIT; page += 1) {
    const res = await call(
      `/projects?membership=true&archived=false&simple=true&per_page=100&page=${page}`,
    );
    if (!res.ok) throw new Error(`list projects: HTTP ${res.status}`);
    const projects = await res.json() as Array<{
      id: number;
      path_with_namespace: string;
      web_url: string;
      default_branch?: string | null;
      empty_repo?: boolean;
    }>;
    for (const project of projects) {
      const branch = project.default_branch;
      if (!branch || project.empty_repo) continue;
      const base = `/projects/${project.id}/repository`;
      let enrolled = false;
      for (const file of CONFIG_FILES) {
        const head = await call(
          `${base}/files/${encodeURIComponent(file)}?ref=${encodeURIComponent(branch)}`,
          "HEAD",
        );
        if (head.ok) {
          enrolled = true;
          break;
        }
      }
      if (!enrolled) continue;
      const branchRes = await call(`${base}/branches/${encodeURIComponent(branch)}`);
      const headSha = branchRes.ok
        ? (await branchRes.json() as { commit?: { id?: string } }).commit?.id
        : undefined;
      out.push({
        id: String(project.id),
        path: project.path_with_namespace,
        webUrl: project.web_url,
        defaultBranch: branch,
        ...(headSha ? { headSha } : {}),
      });
    }
    if (projects.length < 100) break;
  }
  return out;
}
