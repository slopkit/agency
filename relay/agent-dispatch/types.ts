/**
 * Inputs for the agent-event dispatcher and its handlers.
 *
 * The dispatcher receives the shared closure inputs and each event kind's
 * slice; the handlers never import the server wiring that builds them.
 */
import type { JanitorLaneMr } from "../../src/gitlab/janitor-lane.ts";
import type { IssueLaneOutcome } from "../../src/relay/forge-lane.ts";
import type { OperatorActor } from "../../src/relay/operator-identity.ts";
import type { AgentWork } from "../../src/relay/types.ts";
import type { KitRole } from "../../src/roles.ts";
import type { ForgeConnection } from "../../src/tenants/types.ts";
import type { DispatchDeps } from "../dispatch.ts";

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
  hasConflicts?: boolean;
  detailedMergeStatus?: string | null;
} | null>;

/** One merge request's pipelines, newest first as the host lists them. */
export type ReadMrPipelinesFn = (opts: {
  projectId: string;
  mrIid: number;
  token: string;
}) => Promise<Array<{ id?: number; status: string }>>;

/** The dispatch call the shared closure delivers to (tests inject a fake). */
export type DispatchSink = (
  work: AgentWork,
  deps: DispatchDeps,
) => Promise<unknown>;

/** The shared inputs from which the dispatcher builds its dispatch closure. */
export type DispatchClosureInput = {
  dispatchDeps: DispatchDeps | null;
  projectPath?: string;
  subscriptionLine?: string;
  dispatch?: DispatchSink;
};

/** One label write, as the wiring's `writeMrLabels` provides it. */
export type WriteMrLabelsFn = (opts: {
  projectId: string;
  mrIid: number;
  labels: string[];
  token: string;
}) => Promise<void>;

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

/** The open `kit::refactor` / `kit::spec` MRs, for the janitor merge sweep. */
export type ReadOpenJanitorMrsFn = (opts: {
  projectId: string;
  token: string;
}) => Promise<JanitorLaneMr[]>;

/** Mark the merge request so its next session reads the tree afresh. */
export type MarkColdStartHintFn = (
  projectId: string,
  mrIid: number,
) => void | Promise<void>;

/** One wake per label state; see `createLabelWakeGate`. */
export type LabelWakeGate = {
  admit(change: string, labels: readonly string[]): boolean;
};

/** The note event's slice: everything a note handler reads. */
export type NoteDispatchSlice = {
  connection: ForgeConnection;
  gitlabUrl: string;
  dispatchDeps: DispatchDeps | null;
  fetchPrevNote: FetchPreviousNoteFn;
  isOperatorActor: (user: OperatorActor) => Promise<boolean>;
  writeMrLabels?: WriteMrLabelsFn;
  defaultBranch?: string;
  labelWakes?: LabelWakeGate;
  openIssueLane?: OpenIssueLaneFn;
};

/**
 * The open event's slice: the identity mapping (connection), the label writer
 * for the draft state, the label-wake gate and the handler's environment.
 */
export type OpenDispatchSlice = {
  connection: ForgeConnection;
  projectId: string;
  apiToken: string;
  dispatchDeps: DispatchDeps | null;
  env?: NodeJS.ProcessEnv;
  writeMrLabels?: WriteMrLabelsFn;
  labelWakes?: LabelWakeGate;
};

/**
 * The label-update event's slice: the identity mapping, the label-wake gate,
 * the settled-label read and the handler's environment.
 */
export type UpdateDispatchSlice = {
  connection: ForgeConnection;
  projectId: string;
  apiToken: string;
  dispatchDeps: DispatchDeps | null;
  env?: NodeJS.ProcessEnv;
  readMr?: ReadMrFn;
  labelWakes?: LabelWakeGate;
  labelSettleMs?: number;
};

/** The reopen event's slice: the cold-start marker only. */
export type ReopenDispatchSlice = {
  projectId: string;
  markColdStart: MarkColdStartHintFn;
};

/** The close event's slice: the runtime check and the wipe closure. */
export type CloseDispatchSlice = {
  projectId: string;
  dispatchDeps: DispatchDeps | null;
};

/**
 * The merge event's slice: the token-gated label write and lane issue close
 * above the runtime guard, the split and wipe wakes, the janitor sweep inputs
 * and the handler's environment.
 */
export type MergeDispatchSlice = {
  projectId: string;
  projectPath?: string;
  gitlabUrl: string;
  apiToken: string;
  dispatchDeps: DispatchDeps | null;
  readMr?: ReadMrFn;
  writeMrLabels?: WriteMrLabelsFn;
  closeIssueLane?: CloseIssueLaneFn;
  readOpenJanitorMrs?: ReadOpenJanitorMrsFn;
  /** The handler's environment: janitor create env, trigger-ref fallback. */
  env?: NodeJS.ProcessEnv;
};

/** What the dispatcher reads: the shared closure inputs plus each event slice. */
export type AgentDispatchInput = DispatchClosureInput & NoteDispatchSlice &
  ReopenDispatchSlice & MergeDispatchSlice & {
  readMrPipelines?: ReadMrPipelinesFn;
  /**
   * Merge requests whose consecutive-failure cap wake was already delivered.
   * The wiring passes the process-lifetime set so every handler instance
   * shares it; direct cases inject their own set per case.
   */
  ciCapNotified: Set<string>;
  /** See `RelayDeps.labelSettleMs`. */
  labelSettleMs?: number;
};
