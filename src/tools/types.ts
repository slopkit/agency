import type { AgentRole, MrStatus } from "../gitlab/labels.ts";
import type { Forge } from "../forge/types.ts";
import type { LabelEvent } from "../gitlab/mr-history.ts";
import { MAX_REVIEW_TEST_ROUNDS } from "../gitlab/mr-history.ts";
import type { KitRole } from "../roles.ts";

export type ToolName =
  | "mr.announce"
  | "mr.comment"
  | "mr.setStatus"
  | "mr.openDraft"
  | "mr.updateDescription"
  | "mr.merge"
  | "mr.askHuman"
  | "mr.restartJob"
  | "mr.retype"
  | "spec.splitToPlans"
  | "git.pushBranch"
  | "session.transcripts"
  | "session.transcriptWindow"
  | "session.transcriptOutput"
  | "session.subscribe"
  | "session.unsubscribe"
  | "session.stop"
  | "web.search"
  | "memory.read"
  | "memory.write"
  | "memory.grep"
  | "memory.list"
  | "memory.projects"
  | "memory.ask";

/**
 * What `applyStatusChange` answers when it wrote nothing: the MR had already
 * left the status the change starts from. `current` is null when it carries no
 * status at all, as a merged MR does.
 */
export type StatusMovedOn = { current: MrStatus | null };

export type ToolContext = {
  role: KitRole;
  projectId: string;
  /**
   * The session context's `group/project`, when the caller has it. Indexer
   * checks use it for the page slug and context-bound pipeline reads, never
   * `process.env` (which is empty in the agent-server process).
   */
  projectPath?: string;
  mrIid: number;
  /** A wake with no MR: `mr_comment` posts a commit comment on this SHA. */
  commitSha?: string;
  /** The UTC day the session was created for, when its context names one. */
  runDate?: string;
  forge: Forge;
  /**
   * `single` when every role posts as one account: notes then name their role
   * in a visible header. Absent means each role has its own account.
   */
  identityMode?: "single" | "per-role" | "machine-users";
  getCurrentLabels: () => Promise<string[]>;
  getLabelEvents: () => Promise<LabelEvent[]>;
  /**
   * Applied after validation; tests can spy on this. Writes nothing, and says
   * so, when the MR is at neither `from` nor `to` any more.
   */
  applyStatusChange: (args: {
    from: MrStatus;
    to: MrStatus;
    sideEffects: readonly string[];
  }) => Promise<StatusMovedOn | void>;
};

export class ToolNotAllowedError extends Error {
  constructor(role: KitRole, tool: ToolName) {
    super(`Tool ${tool} is not allowed for role ${role}`);
    this.name = "ToolNotAllowedError";
  }
}

export class InvalidTransitionError extends Error {
  constructor(role: AgentRole, from: MrStatus, to: MrStatus) {
    super(`Role ${role} cannot transition ${from} → ${to}`);
    this.name = "InvalidTransitionError";
  }
}

export class BudgetExceededError extends Error {
  constructor(rounds: number) {
    super(
      `Review/test round budget exceeded (${rounds} >= ${MAX_REVIEW_TEST_ROUNDS}). ` +
        "Call `mr_ask_human` with what keeps looping, then stop. A human answer " +
        "opens a fresh budget.",
    );
    this.name = "BudgetExceededError";
  }
}
