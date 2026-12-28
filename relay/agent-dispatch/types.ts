/**
 * Inputs for the agent-event dispatcher and its handlers.
 *
 * The dispatcher receives the shared closure inputs and each event kind's
 * slice; the handlers never import the server wiring that builds them.
 */
import type { AgentWork } from "../../src/relay/types.ts";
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

/** What the dispatcher reads: the shared closure inputs plus the CI slice. */
export type AgentDispatchInput = DispatchClosureInput & {
  projectId: string;
  apiToken: string;
  readMr?: ReadMrFn;
  readMrPipelines?: ReadMrPipelinesFn;
  /**
   * Merge requests whose consecutive-failure cap wake was already delivered.
   * The wiring passes the process-lifetime set so every handler instance
   * shares it; direct cases inject their own set per case.
   */
  ciCapNotified: Set<string>;
};
