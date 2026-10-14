import type { LabelEvent } from "./mr-history.ts";

export type GitLabClientConfig = {
  apiUrl: string;
  projectId: string;
  token: string;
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

  constructor(config: GitLabClientConfig) {
    this.config = config;
  }

  private headers(json = false): Record<string, string> {
    const h: Record<string, string> = {
      "PRIVATE-TOKEN": this.config.token,
      Accept: "application/json",
    };
    if (json) h["Content-Type"] = "application/json";
    return h;
  }

  private projectPath(suffix: string): string {
    return `${this.config.apiUrl}/projects/${
      encodeURIComponent(this.config.projectId)
    }${suffix}`;
  }

  async fetchMrLabelEvents(mrIid: number): Promise<LabelEvent[]> {
    const response = await fetch(
      this.projectPath(
        `/merge_requests/${mrIid}/resource_label_events?per_page=100`,
      ),
      { headers: this.headers() },
    );
    if (!response.ok) {
      throw new Error(
        `GitLab label events failed: ${response.status} ${await response
          .text()}`,
      );
    }
    const raw = await response.json() as Array<{
      action: string;
      created_at: string;
      label?: { name?: string } | null;
    }>;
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
    const res = await fetch(this.projectPath(`/merge_requests/${mrIid}`), {
      headers: this.headers(),
    });
    if (!res.ok) {
      throw new Error(`get MR !${mrIid}: ${res.status} ${await res.text()}`);
    }
    const mr = await res.json() as GitLabMr & { labels?: string[] };
    return { ...mr, labels: mr.labels ?? [] };
  }

  async updateMergeRequest(
    mrIid: number,
    body: Record<string, unknown>,
  ): Promise<GitLabMr> {
    const res = await fetch(this.projectPath(`/merge_requests/${mrIid}`), {
      method: "PUT",
      headers: this.headers(true),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(
        `update MR !${mrIid}: ${res.status} ${await res.text()}`,
      );
    }
    return await res.json() as GitLabMr;
  }

  async createCommitComment(
    sha: string,
    body: string,
  ): Promise<{ id?: number; note?: string }> {
    const res = await fetch(
      this.projectPath(
        `/repository/commits/${encodeURIComponent(sha)}/comments`,
      ),
      {
        method: "POST",
        headers: this.headers(true),
        body: JSON.stringify({ note: body }),
      },
    );
    if (!res.ok) {
      throw new Error(
        `create comment on ${sha.slice(0, 12)}: ${res.status} ${await res
          .text()}`,
      );
    }
    return await res.json() as { id?: number; note?: string };
  }

  async createMrNote(mrIid: number, body: string): Promise<{ id: number }> {
    const res = await fetch(
      this.projectPath(`/merge_requests/${mrIid}/notes`),
      {
        method: "POST",
        headers: this.headers(true),
        body: JSON.stringify({ body }),
      },
    );
    if (!res.ok) {
      throw new Error(
        `create note on !${mrIid}: ${res.status} ${await res.text()}`,
      );
    }
    return await res.json() as { id: number };
  }

  async createMergeRequest(input: {
    sourceBranch: string;
    targetBranch: string;
    title: string;
    description?: string;
    labels?: string[];
    draft?: boolean;
  }): Promise<GitLabMr> {
    const res = await fetch(this.projectPath(`/merge_requests`), {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify({
        source_branch: input.sourceBranch,
        target_branch: input.targetBranch,
        title: input.draft ? `Draft: ${input.title}` : input.title,
        description: input.description ?? "",
        labels: (input.labels ?? []).join(","),
        // GitLab 16+: draft boolean; title prefix also works on older.
        draft: input.draft ?? true,
      }),
    });
    if (!res.ok) {
      throw new Error(
        `create MR: ${res.status} ${await res.text()}`,
      );
    }
    return await res.json() as GitLabMr;
  }

  async createBranch(branch: string, ref: string): Promise<void> {
    const res = await fetch(this.projectPath(`/repository/branches`), {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify({ branch, ref }),
    });
    if (res.status === 400 || res.status === 409) {
      // already exists — ok
      return;
    }
    if (!res.ok) {
      throw new Error(
        `create branch ${branch}: ${res.status} ${await res.text()}`,
      );
    }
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
    const res = await fetch(this.projectPath(`/repository/commits`), {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify(payload),
    });
    if (!res.ok) {
      throw new Error(
        `commit on ${input.branch}: ${res.status} ${await res.text()}`,
      );
    }
  }

  async listTree(
    path: string,
    ref: string,
  ): Promise<Array<{ path: string; type: string; name?: string }>> {
    const out: Array<{ path: string; type: string; name?: string }> = [];
    let page = 1;
    for (;;) {
      const res = await fetch(
        this.projectPath(
          `/repository/tree?path=${encodeURIComponent(path)}` +
            `&ref=${encodeURIComponent(ref)}&recursive=true&per_page=100` +
            `&page=${page}`,
        ),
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
    const res = await fetch(this.projectPath(`/issues/${issueIid}`), {
      method: "PUT",
      headers: this.headers(true),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(
        `update issue #${issueIid}: ${res.status} ${await res.text()}`,
      );
    }
    return await res.json() as { iid: number };
  }

  async getFile(
    filePath: string,
    ref: string,
  ): Promise<string | null> {
    const res = await fetch(
      this.projectPath(
        `/repository/files/${
          encodeURIComponent(filePath)
        }?ref=${encodeURIComponent(ref)}`,
      ),
      { headers: this.headers() },
    );
    if (res.status === 404) return null;
    if (!res.ok) {
      throw new Error(`get file ${filePath}: ${res.status}`);
    }
    const data = await res.json() as { content: string; encoding: string };
    if (data.encoding === "base64") {
      return Buffer.from(data.content, "base64").toString("utf8");
    }
    return data.content;
  }

  /** Find an MR whose merge commit (or squash) matches this SHA. */
  async findMergedMrByCommit(sha: string): Promise<GitLabMr | null> {
    const res = await fetch(
      this.projectPath(
        `/merge_requests?state=merged&per_page=20&order_by=updated_at&sort=desc`,
      ),
      { headers: this.headers() },
    );
    if (!res.ok) {
      throw new Error(`list merged MRs: ${res.status} ${await res.text()}`);
    }
    const mrs = await res.json() as GitLabMr[];
    for (const mr of mrs) {
      if (mr.merge_commit_sha === sha || mr.sha === sha) return mr;
      // merge commit parents often include the MR head
      if (mr.merge_commit_sha && sha.startsWith(mr.merge_commit_sha)) {
        return mr;
      }
    }
    // Fallback: commits API on each recent MR is heavy; try merge-base via
    // commit MR refs endpoint when available.
    const commitMrs = await fetch(
      this.projectPath(
        `/repository/commits/${encodeURIComponent(sha)}/merge_requests`,
      ),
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
    const res = await fetch(
      this.projectPath(`/merge_requests/${mrIid}/pipelines?per_page=5`),
      { headers: this.headers() },
    );
    if (!res.ok) {
      throw new Error(
        `list pipelines for !${mrIid}: ${res.status} ${await res.text()}`,
      );
    }
    return await res.json() as GitLabPipeline[];
  }

  async mergeMergeRequest(
    mrIid: number,
    opts?: { sha?: string },
  ): Promise<GitLabMr> {
    const res = await fetch(
      this.projectPath(`/merge_requests/${mrIid}/merge`),
      {
        method: "PUT",
        headers: this.headers(true),
        body: JSON.stringify({
          should_remove_source_branch: false,
          ...(opts?.sha ? { sha: opts.sha } : {}),
        }),
      },
    );
    if (!res.ok) {
      throw new Error(`merge !${mrIid}: ${res.status} ${await res.text()}`);
    }
    return await res.json() as GitLabMr;
  }

  async approveMergeRequest(mrIid: number): Promise<void> {
    const res = await fetch(
      this.projectPath(`/merge_requests/${mrIid}/approve`),
      { method: "POST", headers: this.headers(true), body: "{}" },
    );
    if (!res.ok && res.status !== 401) {
      // 401 often means approvals not configured — log soft
      const text = await res.text();
      if (res.status !== 404) {
        console.warn(`approve !${mrIid}: ${res.status} ${text}`);
      }
    }
  }

  async unapproveMergeRequest(mrIid: number): Promise<void> {
    const res = await fetch(
      this.projectPath(`/merge_requests/${mrIid}/unapprove`),
      { method: "POST", headers: this.headers(true), body: "{}" },
    );
    if (!res.ok && res.status !== 404 && res.status !== 401) {
      console.warn(`unapprove !${mrIid}: ${res.status} ${await res.text()}`);
    }
  }

  async listProjectHooks(): Promise<Array<{ id: number; url: string }>> {
    const res = await fetch(this.projectPath(`/hooks?per_page=100`), {
      headers: this.headers(),
    });
    if (!res.ok) {
      throw new Error(`list hooks: ${res.status} ${await res.text()}`);
    }
    return await res.json() as Array<{ id: number; url: string }>;
  }

  async ensureProjectWebhook(input: {
    url: string;
    token?: string;
  }): Promise<{ id: number; action: "created" | "updated" | "exists" }> {
    const hooks = await this.listProjectHooks();
    const existing = hooks.find((h) => h.url === input.url);
    const body = webhookBody(input);
    if (existing) {
      const res = await fetch(this.projectPath(`/hooks/${existing.id}`), {
        method: "PUT",
        headers: this.headers(true),
        body: JSON.stringify(body),
      });
      if (!res.ok) {
        throw new Error(`update hook: ${res.status} ${await res.text()}`);
      }
      return { id: existing.id, action: "updated" };
    }
    const res = await fetch(this.projectPath(`/hooks`), {
      method: "POST",
      headers: this.headers(true),
      body: JSON.stringify(body),
    });
    if (!res.ok) {
      throw new Error(`create hook: ${res.status} ${await res.text()}`);
    }
    const created = await res.json() as { id: number };
    return { id: created.id, action: "created" };
  }
}

export function createGitLabClient(config: GitLabClientConfig): GitLabClient {
  return new GitLabClient(config);
}
