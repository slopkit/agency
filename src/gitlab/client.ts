import type { LabelEvent } from "./mr-history.ts";

export type GitLabClientConfig = {
  apiUrl: string;
  projectId: string;
  token: string;
};

/**
 * Minimal GitLab REST helper. Label-event fetch for round budget.
 */
export class GitLabClient {
  constructor(private readonly config: GitLabClientConfig) {}

  async fetchMrLabelEvents(mrIid: number): Promise<LabelEvent[]> {
    const url =
      `${this.config.apiUrl}/projects/${
        encodeURIComponent(this.config.projectId)
      }` +
      `/merge_requests/${mrIid}/resource_label_events?per_page=100`;
    const response = await fetch(url, {
      headers: {
        "PRIVATE-TOKEN": this.config.token,
        Accept: "application/json",
      },
    });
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
}

export function createGitLabClient(config: GitLabClientConfig): GitLabClient {
  return new GitLabClient(config);
}
