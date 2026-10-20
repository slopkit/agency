import { errorMessage } from "../errors.ts";
import { gitlabHeaders, gitlabRequest } from "./http.ts";
import type { LabelEvent } from "./mr-history.ts";

export type GitLabClientConfig = {
  apiUrl: string;
  projectId: string;
  token: string;
  /** Inject a fake/retrying fetch in tests or callers. */
  fetchFn?: typeof fetch;
};

export type GitLabMr = {
  /** Global GitLab MR id (unique across the instance). */
  id: number;
  /** Project-scoped MR number (!N). */
  iid: number;
  title: string;
  state: string;
  labels: string[];
  draft: boolean;
  web_url: string;
  source_branch: string;
  target_branch: string;
  merge_commit_sha?: string | null;
  sha?: string;
  has_conflicts?: boolean;
};

export type GitLabPipeline = {
  id: number;
  status: string;
  web_url?: string;
};

/** Strip GitLab Draft:/WIP: title prefix so undraft actually clears the flag. */
export function undraftTitle(title: string): string {
  return title.replace(/^(?:draft|wip):\s*/i, "");
}

/**
 * Hook body for `ensureProjectWebhook`. Exported because the create (POST) and
 * the update (PUT) path share it verbatim — a future refactor that builds the
 * update body separately would silently drop a newly added event from every
 * already-registered hook, so the tests assert the same keys twice.
 *
 * `pipeline_events` is what lets the relay prompt a subscribed operator on a
 * pipeline result (the store and the branch landed with the operator
 * subscriptions epic).
 */
export function webhookBody(input: {
  url: string;
  token?: string;
}): Record<string, unknown> {
  return {
    url: input.url,
    token: input.token,
    push_events: true,
    issues_events: true,
    merge_requests_events: true,
    note_events: true,
    pipeline_events: true,
    enable_ssl_verification: true,
  };
}

/**
 * Minimal GitLab REST helper for agency tools and CI.
 */
export class GitLabClient {
  private readonly config: GitLabClientConfig;
  private readonly fetchFn: typeof fetch;

  constructor(config: GitLabClientConfig) {
    this.config = config;
    this.fetchFn = config.fetchFn ?? fetch;
  }

  private headers(json = false): Record<string, string> {
    return gitlabHeaders(this.config.token, json);
  }

  private projectPath(suffix: string): string {
    return `/projects/${encodeURIComponent(this.config.projectId)}${suffix}`;
  }

  private request<T>(
    method: string,
    suffix: string,
    opts: {
      body?: unknown;
      error: string;
      allowStatus?: readonly number[];
      parse?: "json" | "none";
    },
  ): Promise<T | null> {
    return gitlabRequest<T>({
      apiUrl: this.config.apiUrl,
      token: this.config.token,
      path: this.projectPath(suffix),
      method,
      fetchFn: this.fetchFn,
      ...opts,
    });
  }

  async fetchMrLabelEvents(mrIid: number): Promise<LabelEvent[]> {
    const raw = await this.request<Array<{
      action: string;
      created_at: string;
      label?: { name?: string } | null;
    }>>(
      "GET",
      `/merge_requests/${mrIid}/resource_label_events?per_page=100`,
      { error: "GitLab label events failed" },
    ) ?? [];
    return raw
      .filter((e) =>
        e.label?.name && (e.action === "add" || e.action === "remove")
      )
      .map((e) => ({
        action: e.action as "add" | "remove",
        label: e.label!.name!,
        createdAt: e.created_at,
      }));
  }

  async getMergeRequest(mrIid: number): Promise<GitLabMr> {
    const mr = await this.request<GitLabMr & { labels?: string[] }>(
      "GET",
      `/merge_requests/${mrIid}`,
      { error: `get MR !${mrIid}` },
    );
    return { ...mr!, labels: mr!.labels ?? [] };
  }

  async updateMergeRequest(
    mrIid: number,
    body: Record<string, unknown>,
  ): Promise<GitLabMr> {
    return await this.request<GitLabMr>("PUT", `/merge_requests/${mrIid}`, {
      body,
      error: `update MR !${mrIid}`,
    }) as GitLabMr;
  }

  async createCommitComment(
    sha: string,
    body: string,
  ): Promise<{ id?: number; note?: string }> {
    return await this.request<{ id?: number; note?: string }>(
      "POST",
      `/repository/commits/${encodeURIComponent(sha)}/comments`,
      { body: { note: body }, error: `create comment on ${sha.slice(0, 12)}` },
    ) as { id?: number; note?: string };
  }

  async createMrNote(mrIid: number, body: string): Promise<{ id: number }> {
    return await this.request<{ id: number }>(
      "POST",
      `/merge_requests/${mrIid}/notes`,
      { body: { body }, error: `create note on !${mrIid}` },
    ) as { id: number };
  }

  async createMergeRequest(input: {
    sourceBranch: string;
    targetBranch: string;
    title: string;
    description?: string;
    labels?: string[];
    draft?: boolean;
  }): Promise<GitLabMr> {
    return await this.request<GitLabMr>("POST", `/merge_requests`, {
      body: {
        source_branch: input.sourceBranch,
        target_branch: input.targetBranch,
        title: input.draft ? `Draft: ${input.title}` : input.title,
        description: input.description ?? "",
        labels: (input.labels ?? []).join(","),
        // GitLab 16+: draft boolean; title prefix also works on older.
        draft: input.draft ?? true,
      },
      error: "create MR",
    }) as GitLabMr;
  }

  async createBranch(branch: string, ref: string): Promise<void> {
    // 400/409 = already exists — ok.
    await this.request("POST", `/repository/branches`, {
      body: { branch, ref },
      allowStatus: [400, 409],
      parse: "none",
      error: `create branch ${branch}`,
    });
  }

  async commitFiles(input: {
    branch: string;
    commitMessage: string;
    actions: Array<{
      action: "create" | "update" | "delete";
      filePath: string;
      content?: string;
    }>;
    authorName?: string;
    authorEmail?: string;
  }): Promise<void> {
    const payload: Record<string, unknown> = {
      branch: input.branch,
      commit_message: input.commitMessage,
      actions: input.actions.map((a) => ({
        action: a.action,
        file_path: a.filePath,
        content: a.content,
      })),
    };
    const authorName = input.authorName || process.env.GIT_AUTHOR_NAME;
    const authorEmail = input.authorEmail || process.env.GIT_AUTHOR_EMAIL;
    if (authorName) payload.author_name = authorName;
    if (authorEmail) payload.author_email = authorEmail;
    await this.request("POST", `/repository/commits`, {
      body: payload,
      parse: "none",
      error: `commit on ${input.branch}`,
    });
  }

  async listTree(
    path: string,
    ref: string,
  ): Promise<Array<{ path: string; type: string; name?: string }>> {
    const out: Array<{ path: string; type: string; name?: string }> = [];
    let page = 1;
    for (;;) {
      const res = await this.fetchFn(
        `${this.config.apiUrl}${
          this.projectPath(
            `/repository/tree?path=${encodeURIComponent(path)}` +
              `&ref=${encodeURIComponent(ref)}&recursive=true&per_page=100` +
              `&page=${page}`,
          )
        }`,
        { headers: this.headers() },
      );
      if (res.status === 404) return out;
      if (!res.ok) {
        throw new Error(
          `list tree ${path}: ${res.status} ${await res.text()}`,
        );
      }
      const batch = await res.json() as Array<{
        path: string;
        type: string;
        name?: string;
      }>;
      out.push(...batch);
      const next = res.headers.get("x-next-page");
      if (!next) break;
      page = Number(next);
      if (!Number.isFinite(page) || page < 1) break;
    }
    return out;
  }

  async updateIssue(
    issueIid: number,
    body: Record<string, unknown>,
  ): Promise<{ iid: number }> {
    return await this.request<{ iid: number }>("PUT", `/issues/${issueIid}`, {
      body,
      error: `update issue #${issueIid}`,
    }) as { iid: number };
  }

  async getFile(
    filePath: string,
    ref: string,
  ): Promise<string | null> {
    const data = await this.request<{ content: string; encoding: string }>(
      "GET",
      `/repository/files/${encodeURIComponent(filePath)}?ref=${
        encodeURIComponent(ref)
      }`,
      { allowStatus: [404], error: `get file ${filePath}` },
    );
    if (!data) return null;
    if (data.encoding === "base64") {
      return Buffer.from(data.content, "base64").toString("utf8");
    }
    return data.content;
  }

  /** Find an MR whose merge commit (or squash) matches this SHA. */
  async findMergedMrByCommit(sha: string): Promise<GitLabMr | null> {
    const mrs = await this.request<GitLabMr[]>(
      "GET",
      `/merge_requests?state=merged&per_page=20&order_by=updated_at&sort=desc`,
      { error: "list merged MRs" },
    ) ?? [];
    for (const mr of mrs) {
      if (mr.merge_commit_sha === sha || mr.sha === sha) return mr;
      // merge commit parents often include the MR head
      if (mr.merge_commit_sha && sha.startsWith(mr.merge_commit_sha)) {
        return mr;
      }
    }
    // Fallback: commits API on each recent MR is heavy; try merge-base via
    // commit MR refs endpoint when available.
    const commitMrs = await this.fetchFn(
      `${this.config.apiUrl}${
        this.projectPath(
          `/repository/commits/${encodeURIComponent(sha)}/merge_requests`,
        )
      }`,
      { headers: this.headers() },
    );
    if (commitMrs.ok) {
      const list = await commitMrs.json() as GitLabMr[];
      const merged = list.find((m) => m.state === "merged");
      if (merged) return { ...merged, labels: merged.labels ?? [] };
    }
    return null;
  }

  async listMergeRequestPipelines(
    mrIid: number,
  ): Promise<GitLabPipeline[]> {
    return await this.request<GitLabPipeline[]>(
      "GET",
      `/merge_requests/${mrIid}/pipelines?per_page=5`,
      { error: `list pipelines for !${mrIid}` },
    ) ?? [];
  }

  async mergeMergeRequest(
    mrIid: number,
    opts?: { sha?: string },
  ): Promise<GitLabMr> {
    return await this.request<GitLabMr>(
      "PUT",
      `/merge_requests/${mrIid}/merge`,
      {
        body: {
          should_remove_source_branch: false,
          ...(opts?.sha ? { sha: opts.sha } : {}),
        },
        error: `merge !${mrIid}`,
      },
    ) as GitLabMr;
  }

  async approveMergeRequest(mrIid: number): Promise<void> {
    try {
      // 401 often means approvals are not configured; 404 means no endpoint.
      await this.request("POST", `/merge_requests/${mrIid}/approve`, {
        body: {},
        allowStatus: [401, 404],
        parse: "none",
        error: `approve !${mrIid}`,
      });
    } catch (error) {
      console.warn(errorMessage(error));
    }
  }

  async unapproveMergeRequest(mrIid: number): Promise<void> {
    try {
      await this.request("POST", `/merge_requests/${mrIid}/unapprove`, {
        body: {},
        allowStatus: [401, 404],
        parse: "none",
        error: `unapprove !${mrIid}`,
      });
    } catch (error) {
      console.warn(errorMessage(error));
    }
  }

  async listProjectHooks(): Promise<Array<{ id: number; url: string }>> {
    return await this.request<Array<{ id: number; url: string }>>(
      "GET",
      `/hooks?per_page=100`,
      { error: "list hooks" },
    ) ?? [];
  }

  async ensureProjectWebhook(input: {
    url: string;
    token?: string;
  }): Promise<{ id: number; action: "created" | "updated" }> {
    const hooks = await this.listProjectHooks();
    const existing = hooks.find((h) => h.url === input.url);
    const body = webhookBody(input);
    if (existing) {
      await this.request("PUT", `/hooks/${existing.id}`, {
        body,
        parse: "none",
        error: "update hook",
      });
      return { id: existing.id, action: "updated" };
    }
    const created = await this.request<{ id: number }>("POST", `/hooks`, {
      body,
      error: "create hook",
    });
    return { id: created!.id, action: "created" };
  }
}

export function createGitLabClient(config: GitLabClientConfig): GitLabClient {
  return new GitLabClient(config);
}
