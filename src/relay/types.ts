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

/** @deprecated Use AgentWork — kept so existing tests keep compiling during the cut. */
export type EnqueueJobInput = AgentWork;
