export type JobMode = "agent" | "split" | "epic-split" | "wipe";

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
};
