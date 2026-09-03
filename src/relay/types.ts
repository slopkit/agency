export type JobMode = "agent" | "split" | "epic-split" | "wipe";

export type AgentWork = {
  projectId: string;
  mrIid: number;
  mrId: number;
  role: string;
  message: string;
  reason: string;
  mode?: JobMode;
};
