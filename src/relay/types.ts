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
  /**
   * The operator named this role in an MR comment, so the run is explicit.
   *
   * It reaches the preflight decision, which is where the already-posted latch
   * lives: an explicit request is the one thing besides a human write that
   * unlocks a role that already posted on this MR.
   */
  requestedByOperator?: boolean;
  mode?: JobMode;
  /**
   * Wipe only: keep sessions of this role. A merge wakes the documenter first
   * and then wipes the MR's other sessions, so the fresh documenter session
   * must survive the wipe that follows it.
   */
  keepRole?: string;
  /** Direct default-branch push (no source MR). */
  commitSha?: string;
  defaultBranch?: string;
  // Steward mention context (role === "steward")
  noteId?: number;
  noteBody?: string;
  author?: string;
  mrTitle?: string;
  mrUrl?: string;
};
