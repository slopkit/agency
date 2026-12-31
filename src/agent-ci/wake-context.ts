/**
 * The wake's gather: the one place that knows both the patience a wake spends
 * and the reader that spends it.
 *
 * `./preflight.ts` holds the decision and nothing that talks to GitLab;
 * `../gitlab/mr-context.ts` holds the reader and nothing that decides. This
 * module is the seam between them, so the ten-minute policy is written once and
 * a person changing a wake decision never reads a retry rule.
 */
import type { MrContextPatience } from "../gitlab/mr-context.ts";
import type { Forge } from "../forge/types.ts";
import {
  decidePreflight,
  type DependencyWake,
  type PreflightDecision,
  type PreflightIdentities,
  type RedrivePreflight,
} from "./preflight.ts";

/**
 * The wake's patience: sixty attempts and ten minutes, the transient set the
 * retry module holds.
 *
 * A wake outlasts an instance hiccup — a deploy, a 502 at the edge, a request
 * that stops answering — because losing it means a person waits for the next
 * human write to be served. That is the opposite of a tool's read, which fails
 * fast and lets the agent retry on its own terms.
 */
export const WAKE_PATIENCE: MrContextPatience = {
  attempts: 60,
  baseDelayMs: 1_000,
  maxDelayMs: 15_000,
  maxElapsedMs: 10 * 60 * 1000,
};

/**
 * Read one merge request's context and decide whether this wake proceeds.
 *
 * The four shapes are the decision's inputs, unchanged: this function moved
 * from the decision's module, and nothing about what a wake decides changed
 * with it.
 */
export async function gatherPreflight(args: {
  forge: Pick<Forge, "readChangeContext">;
  mrIid: number;
  role: string;
  baseMessage: string;
  /** The operator named this role on the MR; see `PreflightInput`. */
  requestedByOperator?: boolean;
  /** A pipeline result carried this wake; see `PreflightInput`. */
  pipelineResult?: boolean;
  /** The nightly re-drive asked for this run; see `PreflightInput`. */
  redrive?: RedrivePreflight;
  /** A dependency wake carried this run; see `PreflightInput`. */
  dependencyWake?: DependencyWake;
  /** Whose notes and labels are whose; SlopKit's rules when absent. */
  identities?: PreflightIdentities;
}): Promise<PreflightDecision> {
  const context = await args.forge.readChangeContext(args.mrIid, {
    patience: WAKE_PATIENCE,
  });
  return decidePreflight({
    role: args.role,
    labelEvents: context.labelEvents,
    mr: context.mr,
    notes: context.notes,
    commits: context.commits,
    baseMessage: args.baseMessage,
    requestedByOperator: args.requestedByOperator,
    pipelineResult: args.pipelineResult,
    ...(args.redrive ? { redrive: args.redrive } : {}),
    ...(args.dependencyWake ? { dependencyWake: args.dependencyWake } : {}),
    ...(args.identities ? { identities: args.identities } : {}),
  });
}
