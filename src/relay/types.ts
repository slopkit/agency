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
  /**
   * The operator named this role in an MR comment, so the run is explicit.
   *
   * It reaches the preflight decision, which is where the already-posted latch
   * lives: an explicit request is the one thing besides a human write that
   * unlocks a role that already posted on this MR.
   */
  requestedByOperator?: boolean;
  mode?: JobMode;
  defaultBranch?: string;
  // Steward mention context (role === "steward")
  noteId?: number;
  noteBody?: string;
  author?: string;
  mrTitle?: string;
  mrUrl?: string;
};
