/**
 * Inputs for the agent-event dispatcher and its handlers.
 *
 * The dispatcher receives the shared closure inputs and each event kind's
 * slice; the handlers never import the server wiring that builds them.
 */
import type { OperatorActor } from "../../src/relay/operator-identity.ts";
import type {
  AgentWork,
  CloseIssueLaneFn,
  FetchPreviousNoteFn,
  LabelWakeGate,
  ListChangeFilesFn,
  ListDraftTasksFn,
  MarkColdStartHintFn,
  OpenIssueLaneFn,
  ReadFileAtRefFn,
  ReadMrFn,
  ReadMrPipelinesFn,
  ReadRunJobsFn,
  WriteMrLabelsFn,
} from "../../src/relay/types.ts";
import type { ForgeConnection } from "../../src/tenants/types.ts";
import type { DispatchDeps } from "../dispatch.ts";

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

/**
 * The dependency scan's injected readers. They stay optional: a slice with no
 * readers performs no scan and no extra read, and the server wiring supplies
 * them from the project's forge client.
 */
export type DependencyScanSlice = {
  readMr?: ReadMrFn;
  listDraftTasks?: ListDraftTasksFn;
  listChangeFiles?: ListChangeFilesFn;
  readFileAtRef?: ReadFileAtRefFn;
};

/**
 * The close event's slice: the runtime check, the wipe closure and the
 * dependency scan readers for a close without merging.
 */
export type CloseDispatchSlice = DependencyScanSlice & {
  projectId: string;
  projectPath?: string;
  apiToken: string;
  dispatchDeps: DispatchDeps | null;
};

/**
 * The merge event's slice: the token-gated label write and lane issue close
 * above the runtime guard, the split and wipe wakes and the handler's
 * environment.
 */
export type MergeDispatchSlice = DependencyScanSlice & {
  projectId: string;
  projectPath?: string;
  apiToken: string;
  dispatchDeps: DispatchDeps | null;
  writeMrLabels?: WriteMrLabelsFn;
  closeIssueLane?: CloseIssueLaneFn;
  /** The handler's environment: trigger-ref fallback. */
  env?: NodeJS.ProcessEnv;
};

/** What the dispatcher reads: the shared closure inputs plus each event slice. */
export type AgentDispatchInput = DispatchClosureInput & NoteDispatchSlice &
  ReopenDispatchSlice & MergeDispatchSlice & {
  readMrPipelines?: ReadMrPipelinesFn;
  /** One CI run's job statuses, for the failure wake and cap judgement. */
  readRunJobs?: ReadRunJobsFn;
  /**
   * Merge requests whose consecutive-failure cap wake was already delivered.
   * The wiring passes the process-lifetime set so every handler instance
   * shares it; direct cases inject their own set per case.
   */
  ciCapNotified: Set<string>;
  /** See `RelayDeps.labelSettleMs`. */
  labelSettleMs?: number;
};
