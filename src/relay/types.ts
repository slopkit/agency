import type {
  DependencyWake,
  RedrivePreflight,
} from "../agent-ci/preflight.ts";
import type { LaneLabelEvent } from "../integration/unstarted-lanes.ts";
import type { KitRole } from "../roles.ts";
import type { IssueLaneOutcome } from "./forge-lane.ts";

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
   * A dependency wake: a listed blocker merged, or closed without merging.
   *
   * Like `redrive` it unlocks the preflight latch with its own log name and
   * prompt wording, but it names the blocker event that sent it so the prompt
   * never tells the planner a person wrote or that a close means the task is
   * unblocked.
   */
  dependencyWake?: DependencyWake;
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

/**
 * The relay's wiring contracts: the forge and runtime reads its event handlers
 * and its server/env wiring share, declared once so a reader's shape changes
 * in one place rather than in each provider's signature.
 */

/** One merge request read, as the wiring's `readMr` provides it. */
export type ReadMrFn = (opts: {
  projectId: string;
  mrIid: number;
  token: string;
}) => Promise<{
  id: number;
  labels: string[];
  state: string;
  title?: string;
  webUrl?: string;
  /**
   * What the merge endpoint would refuse on, from the same read.
   *
   * The re-drive's wake names the refusal the merge reports, and these are the
   * two signals it comes from. Everything else a caller reads this for only
   * needs labels and state, so they are optional rather than a second read.
   */
  hasConflicts?: boolean;
  detailedMergeStatus?: string | null;
} | null>;

/** One merge request's pipelines, newest first as the host lists them. */
export type ReadMrPipelinesFn = (opts: {
  projectId: string;
  mrIid: number;
  token: string;
}) => Promise<Array<{ id?: number; status: string }>>;

/**
 * One CI run's jobs, as the wiring's `readRunJobs` provides them: the job
 * statuses, or null when the forge cannot list a run's jobs or the read failed.
 */
export type ReadRunJobsFn = (opts: {
  projectId: string;
  runId: number;
  token: string;
}) => Promise<Array<{ status: string }> | null>;

/** One label write, as the wiring's `writeMrLabels` provides it. */
export type WriteMrLabelsFn = (opts: {
  projectId: string;
  mrIid: number;
  labels: string[];
  token: string;
}) => Promise<void>;

/** An MR's label history, for the re-drive's waiting period. */
export type ReadMrLabelEventsFn = (opts: {
  projectId: string;
  mrIid: number;
  token: string;
}) => Promise<LaneLabelEvent[]>;

/** `group/project` for one project id, for the re-drive's session context. */
export type ReadProjectPathFn = (opts: {
  projectId: string;
  token: string;
}) => Promise<string | null>;

/** The previous non-system note, as the wiring's `fetchPrevNote` reads it. */
export type PreviousNote = { author: string; body?: string };

export type FetchPreviousNoteFn = (opts: {
  gitlabUrl: string;
  projectId: string;
  token: string;
  mrIid: number;
  currentNoteId?: number;
}) => Promise<string | PreviousNote | null>;

export type OpenIssueLaneFn = (opts: {
  projectId: string;
  issueNumber: number;
  role: KitRole;
  defaultBranch: string;
  actor?: string;
}) => Promise<IssueLaneOutcome>;

/** Close the issue a merged task's lane was opened for. */
export type CloseIssueLaneFn = (opts: {
  projectId: string;
  issueNumber: number;
  changeNumber: number;
}) => Promise<"closed" | "already-closed">;

/** Mark the merge request so its next session reads the tree afresh. */
export type MarkColdStartHintFn = (
  projectId: string,
  mrIid: number,
) => void | Promise<void>;

/** One wake per label state; see `createLabelWakeGate`. */
export type LabelWakeGate = {
  admit(change: string, labels: readonly string[]): boolean;
};

/**
 * One waiting draft task a dependency scan may wake.
 *
 * The listing seam returns these rather than a full forge change so the scan
 * and its direct cases share one narrow shape; the relay wiring maps its
 * forge's change onto it.
 */
export type DependencyCandidate = {
  iid: number;
  id: number;
  title: string;
  url?: string;
  labels: string[];
  /** The candidate's head commit; the plan is read at this or the branch. */
  headSha?: string;
  sourceBranch?: string;
};

/** Open `kit::task` merge requests carrying `status::draft`, in one project. */
export type ListDraftTasksFn = (opts: {
  projectId: string;
  token: string;
}) => Promise<DependencyCandidate[]>;

/** The repository paths a merge request changes, for locating its task plan. */
export type ListChangeFilesFn = (opts: {
  projectId: string;
  mrIid: number;
  token: string;
}) => Promise<string[]>;

/** One file's text at a ref, or null when it does not exist there. */
export type ReadFileAtRefFn = (opts: {
  projectId: string;
  path: string;
  ref: string;
  token: string;
}) => Promise<string | null>;
