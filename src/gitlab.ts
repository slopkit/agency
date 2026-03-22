import type { GitLabConfig, Issue, MergeRequest } from './types.ts';

export class GitLabClient {
  private config: GitLabConfig;

  constructor(config: GitLabConfig) {
    this.config = config;
    console.log(`[GitLab] Initialized client for project ${config.projectId}`);
    console.log(`[GitLab] API URL: ${config.apiUrl}`);
    const ciJobToken = Deno.env.get('CI_JOB_TOKEN');
    const gitlabToken = Deno.env.get('GITLAB_TOKEN');

    if (!config.token || config.token.length === 0) {
      console.log(`[GitLab] WARNING: Token is empty!`);
    } else if (config.token === ciJobToken && ciJobToken) {
      console.log(`[GitLab] Token type: CI_JOB_TOKEN`);
    } else if (gitlabToken && config.token === gitlabToken) {
      console.log(`[GitLab] Token type: GITLAB_TOKEN (length: ${config.token.length})`);
    } else {
      console.log(`[GitLab] Token type: custom token (length: ${config.token.length})`);
    }
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {},
  ): Promise<T> {
    const url = `${this.config.apiUrl}/projects/${this.config.projectId}${endpoint}`;

    const isCiJobToken = Deno.env.get('CI_JOB_TOKEN') === this.config.token;
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(isCiJobToken
        ? { 'JOB-TOKEN': this.config.token }
        : { 'PRIVATE-TOKEN': this.config.token }),
      ...(options.headers as Record<string, string>),
    };

    const method = options.method || 'GET';
    console.log(`[GitLab] ===== Request =====`);
    console.log(`[GitLab] URL: ${url}`);
    console.log(`[GitLab] Method: ${method}`);
    console.log(`[GitLab] Project ID: ${this.config.projectId}`);
    console.log(
      `[GitLab] Auth: ${
        isCiJobToken ? 'JOB-TOKEN' : 'PRIVATE-TOKEN'
      } (length: ${this.config.token.length})`,
    );
    if (options.body) {
      console.log(`[GitLab] Body: ${options.body}`);
    }

    const response = await fetch(url, {
      ...options,
      headers,
    });

    if (!response.ok) {
      const error = await response.text();
      console.error(`[GitLab] Error ${response.status}: ${error}`);
      throw new Error(`GitLab API error: ${response.status} - ${error}`);
    }

    return response.json() as Promise<T>;
  }

  getMergeRequest(iid: number): Promise<MergeRequest> {
    return this.request<MergeRequest>(`/merge_requests/${iid}`);
  }

  getMergeRequestChanges(iid: number): Promise<MergeRequest & { changes: unknown }> {
    return this.request(`/merge_requests/${iid}/changes`);
  }

  getMergeRequestNotes(
    iid: number,
  ): Promise<
    Array<{ id: number; body: string; author: { username: string }; created_at: string }>
  > {
    return this.request(`/merge_requests/${iid}/notes`);
  }

  createMergeRequestNote(iid: number, body: string): Promise<{ id: number; body: string }> {
    return this.request(`/merge_requests/${iid}/notes`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    });
  }

  createIssue(options: {
    title: string;
    description: string;
    labels?: string[];
  }): Promise<Issue> {
    return this.request<Issue>('/issues', {
      method: 'POST',
      body: JSON.stringify(options),
    });
  }

  updateIssue(iid: number, options: {
    title?: string;
    description?: string;
    labels?: string[];
    state_event?: 'close' | 'reopen';
  }): Promise<Issue> {
    return this.request<Issue>(`/issues/${iid}`, {
      method: 'PUT',
      body: JSON.stringify(options),
    });
  }

  getIssue(iid: number): Promise<Issue> {
    return this.request<Issue>(`/issues/${iid}`);
  }

  createLabel(options: {
    name: string;
    color: string;
    description?: string;
  }): Promise<{ id: number; name: string }> {
    return this.request('/labels', {
      method: 'POST',
      body: JSON.stringify(options),
    });
  }

  getLabels(): Promise<Array<{ id: number; name: string; color: string }>> {
    return this.request('/labels');
  }

  async ensureLabel(name: string, color: string, description?: string): Promise<void> {
    const labels = await this.getLabels();
    const existing = labels.find((l) => l.name === name);

    if (!existing) {
      await this.createLabel({ name, color, description });
      console.log(`Created label: ${name}`);
    }
  }

  createBranch(branch: string, ref: string): Promise<{ name: string }> {
    return this.request('/repository/branches', {
      method: 'POST',
      body: JSON.stringify({ branch, ref }),
    });
  }

  getFile(filePath: string, ref: string): Promise<{ content: string }> {
    return this.request(`/repository/files/${encodeURIComponent(filePath)}?ref=${ref}`);
  }

  createFile(filePath: string, content: string, options: {
    message: string;
    branch: string;
    author_email?: string;
    author_name?: string;
  }): Promise<{ file_path: string }> {
    return this.request(`/repository/files/${encodeURIComponent(filePath)}`, {
      method: 'POST',
      body: JSON.stringify({
        content,
        commit_message: options.message,
        branch: options.branch,
        author_email: options.author_email,
        author_name: options.author_name,
      }),
    });
  }

  updateFile(filePath: string, content: string, options: {
    message: string;
    branch: string;
    author_email?: string;
    author_name?: string;
  }): Promise<{ file_path: string }> {
    return this.request(`/repository/files/${encodeURIComponent(filePath)}`, {
      method: 'PUT',
      body: JSON.stringify({
        content,
        commit_message: options.message,
        branch: options.branch,
        author_email: options.author_email,
        author_name: options.author_name,
      }),
    });
  }

  createMergeRequest(options: {
    source_branch: string;
    target_branch: string;
    title: string;
    description: string;
    labels?: string[];
  }): Promise<MergeRequest> {
    return this.request<MergeRequest>('/merge_requests', {
      method: 'POST',
      body: JSON.stringify(options),
    });
  }

  updateMergeRequest(iid: number, options: {
    title?: string;
    description?: string;
    labels?: string[];
    state_event?: 'close' | 'reopen';
    target_branch?: string;
  }): Promise<MergeRequest> {
    return this.request<MergeRequest>(`/merge_requests/${iid}`, {
      method: 'PUT',
      body: JSON.stringify(options),
    });
  }

  acceptMergeRequest(iid: number, options?: {
    mergeWhenPipelineSucceeds?: boolean;
    shouldRemoveSourceBranch?: boolean;
    squash?: boolean;
  }): Promise<MergeRequest> {
    const body: Record<string, unknown> = {};
    if (options?.mergeWhenPipelineSucceeds !== undefined) {
      body.merge_when_pipeline_succeeds = options.mergeWhenPipelineSucceeds;
    }
    if (options?.shouldRemoveSourceBranch !== undefined) {
      body.should_remove_source_branch = options.shouldRemoveSourceBranch;
    }
    if (options?.squash !== undefined) {
      body.squash = options.squash;
    }
    return this.request<MergeRequest>(`/merge_requests/${iid}/merge`, {
      method: 'PUT',
      body: Object.keys(body).length > 0 ? JSON.stringify(body) : undefined,
    });
  }

  deleteBranch(branch: string): Promise<void> {
    return this.request(`/repository/branches/${encodeURIComponent(branch)}`, {
      method: 'DELETE',
    });
  }

  closeMergeRequest(iid: number): Promise<MergeRequest> {
    return this.request<MergeRequest>(`/merge_requests/${iid}`, {
      method: 'PUT',
      body: JSON.stringify({ state_event: 'close' }),
    });
  }

  closeIssue(iid: number): Promise<Issue> {
    return this.request<Issue>(`/issues/${iid}`, {
      method: 'PUT',
      body: JSON.stringify({ state_event: 'close' }),
    });
  }

  archiveProject(): Promise<{ id: number; archived: boolean }> {
    return this.request('/archive', {
      method: 'POST',
    });
  }

  deleteProject(): Promise<void> {
    return this.request('', {
      method: 'DELETE',
    });
  }
}

export function createGitLabClient(config?: GitLabConfig): GitLabClient {
  if (!config) {
    const projectId = Deno.env.get('CI_PROJECT_ID');
    const apiUrl = Deno.env.get('CI_API_V4_URL') || 'https://gitlab.com/api/v4';
    const token = Deno.env.get('GITLAB_TOKEN') || Deno.env.get('CI_JOB_TOKEN');

    if (!projectId || !token) {
      throw new Error('GitLab CI environment variables not set');
    }

    return new GitLabClient({ projectId, apiUrl, token });
  }
  return new GitLabClient(config);
}
