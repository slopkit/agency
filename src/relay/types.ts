import type { RedrivePreflight } from "../agent-ci/preflight.ts";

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
  /**
   * A pipeline result carried this wake, not a note or a label.
   *
   * Reaches the preflight decision, where the already-posted latch lives: the
   * role's own "merging once the pipeline is green" is the ordinary note to
   * leave after a pipeline wait, so a pipeline result must reach it anyway.
   */
  pipelineResult?: boolean;
  /**
   * The nightly re-drive asked for this run, for this waiting period.
   *
   * A separate field rather than `requestedByOperator`: the two unlock the same
   * preflight latch, but the prompt must not tell a role that a person woke it,
   * and the dispatch log must name which explicit request unlocked the run.
   */
  redrive?: RedrivePreflight;
  /**
   * The event that sent this wake did not show an open MR: a mention on a
   * merged or closed one, or a payload that names no state.
   *
   * Such a wake was meant for that MR, so its silence retry stands. A wake sent
   * on an open MR is dropped when the MR has merged or closed since.
   */
  mrNotOpenAtWake?: boolean;
  mode?: JobMode;
  defaultBranch?: string;
  /** The MR's source branch as the preflight read it; absent when it was bypassed. */
  sourceBranch?: string;
  // Steward mention context (role === "steward")
  noteId?: number;
  noteBody?: string;
  author?: string;
  mrTitle?: string;
  mrUrl?: string;
};
