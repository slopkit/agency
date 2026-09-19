export type JobMode = "agent" | "split" | "epic-split" | "wipe" | "document";

export type AgentWork = {
  projectId: string;
  /** `group/project` from the webhook — used for CI_PROJECT_PATH / kit-memory. */
  projectPath?: string;
  mrIid: number;
  mrId: number;
  role: string;
  message: string;
  reason: string;
  mode?: JobMode;
  /** Direct default-branch push (no source MR). */
  commitSha?: string;
  defaultBranch?: string;
};
