import type { GitLabConfig, MergeRequest, Issue } from './types.ts';

export class GitLabClient {
  private config: GitLabConfig;

  constructor(config: GitLabConfig) {
    this.config = config;
  }

  private async request<T>(
    endpoint: string,
    options: RequestInit = {}
  ): Promise<T> {
    const url = `${this.config.apiUrl}/projects/${this.config.projectId}${endpoint}`;
    
    const response = await fetch(url, {
      ...options,
      headers: {
        'JOB-TOKEN': this.config.token,
        'Content-Type': 'application/json',
        ...options.headers,
      },
    });

    if (!response.ok) {
      const error = await response.text();
      throw new Error(`GitLab API error: ${response.status} - ${error}`);
    }

    return response.json() as Promise<T>;
  }

  async getMergeRequest(iid: number): Promise<MergeRequest> {
    return this.request<MergeRequest>(`/merge_requests/${iid}`);
  }

  async getMergeRequestChanges(iid: number): Promise<MergeRequest & { changes: unknown }> {
    return this.request(`/merge_requests/${iid}/changes`);
  }

  async getMergeRequestNotes(iid: number): Promise<Array<{ id: number; body: string; author: { username: string }; created_at: string }>> {
    return this.request(`/merge_requests/${iid}/notes`);
  }

  async createMergeRequestNote(iid: number, body: string): Promise<{ id: number; body: string }> {
    return this.request(`/merge_requests/${iid}/notes`, {
      method: 'POST',
      body: JSON.stringify({ body }),
    });
  }

  async createIssue(options: {
    title: string;
    description: string;
    labels?: string[];
  }): Promise<Issue> {
    return this.request<Issue>('/issues', {
      method: 'POST',
      body: JSON.stringify(options),
    });
  }

  async updateIssue(iid: number, options: {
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

  async getIssue(iid: number): Promise<Issue> {
    return this.request<Issue>(`/issues/${iid}`);
  }

  async createLabel(options: {
    name: string;
    color: string;
    description?: string;
  }): Promise<{ id: number; name: string }> {
    return this.request('/labels', {
      method: 'POST',
      body: JSON.stringify(options),
    });
  }

  async getLabels(): Promise<Array<{ id: number; name: string; color: string }>> {
    return this.request('/labels');
  }

  async ensureLabel(name: string, color: string, description?: string): Promise<void> {
    const labels = await this.getLabels();
    const existing = labels.find(l => l.name === name);
    
    if (!existing) {
      await this.createLabel({ name, color, description });
      console.log(`Created label: ${name}`);
    }
  }

  async createBranch(branch: string, ref: string): Promise<{ name: string }> {
    return this.request('/repository/branches', {
      method: 'POST',
      body: JSON.stringify({ branch, ref }),
    });
  }

  async getFile(filePath: string, ref: string): Promise<{ content: string }> {
    return this.request(`/repository/files/${encodeURIComponent(filePath)}?ref=${ref}`);
  }

  async createFile(filePath: string, content: string, options: {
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

  async updateFile(filePath: string, content: string, options: {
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

  async createMergeRequest(options: {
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

  async acceptMergeRequest(iid: number): Promise<MergeRequest> {
    return this.request<MergeRequest>(`/merge_requests/${iid}/merge`, {
      method: 'PUT',
    });
  }
}

export function createGitLabClient(config?: GitLabConfig): GitLabClient {
  if (!config) {
    const projectId = Deno.env.get('CI_PROJECT_ID');
    const apiUrl = Deno.env.get('CI_API_V4_URL') || 'https://gitlab.com/api/v4';
    const token = Deno.env.get('CI_JOB_TOKEN');

    if (!projectId || !token) {
      throw new Error('GitLab CI environment variables not set');
    }

    return new GitLabClient({ projectId, apiUrl, token });
  }
  return new GitLabClient(config);
}