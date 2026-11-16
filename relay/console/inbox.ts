/**
 * Inbox classification.
 *
 * Pure: takes what the collectors read and decides which band an MR belongs to,
 * what to say about it, and what the one next action is. Every rule here is a
 * statement about the agency state machine, not about GitLab.
 */
import { KIT, STATUS } from "../../src/gitlab/labels.ts";
import { MAX_REVIEW_TEST_ROUNDS } from "../../src/gitlab/mr-history.ts";
import { ROUND_STATUSES } from "../../src/gitlab/status-machine.ts";
import { isWorkingStatus } from "../../src/runtime/session.ts";

export type ConsoleMr = {
  projectId: number;
  projectPath: string;
  iid: number;
  title: string;
  webUrl: string;
  sourceBranch: string;
  kind: "spec" | "epic" | "task" | "docs" | "protector" | "other";
  /** `status::*` label, or "" when the MR carries none. */
  status: string;
  /** `human::question` — an agent posted a question a person must answer. */
  question: boolean;
  /** Rounds since the last block; null when not computed. */
  rounds: number | null;
  /** The cap the rounds are counted against. */
  roundBudget: number;
  session: ConsoleSessionRef | null;
  updatedAt: string | null;
};

export type ConsoleSessionRef = {
  name: string;
  role: string;
  /** Runtime status: creating | running | idle | failed | stopped | suspended | archived. */
  status: string;
};

export type Bucket = "needs" | "flight" | "quiet";

export type InboxItem = ConsoleMr & {
  bucket: Bucket;
  /** Chip tone for the current status. */
  tone: ReturnType<typeof statusTone>;
  /** Status without the `status::` prefix, or "no status". */
  statusText: string;
  /** Why this is (or is not) yours. One sentence. */
  reason: string;
  /** The concrete next action, or "" when the answer is "nothing". */
  nextAction: string;
  /** Lower sorts first within the needs band. */
  severity: number;
};

/**
 * Which statuses get their rounds read.
 *
 * The gate and the counter share `ROUND_STATUSES` in the state machine; a local
 * copy here would let the console skip a status the counter still charges, so
 * `blocked` is added explicitly (the counter resets its window on it).
 */
const WANTS_ROUNDS = new Set<string>([...ROUND_STATUSES, STATUS.blocked]);

export function kindOf(labels: string[]): ConsoleMr["kind"] {
  if (labels.includes(KIT.protector)) return "protector";
  if (labels.includes(KIT.spec)) return "spec";
  if (labels.includes(KIT.epic)) return "epic";
  if (labels.includes(KIT.task)) return "task";
  if (labels.includes(KIT.docs)) return "docs";
  return "other";
}

export function wantsRounds(status: string): boolean {
  return WANTS_ROUNDS.has(status);
}

export function classify(mr: ConsoleMr): InboxItem {
  // "A turn is in flight" is the runtime's rule (`isWorkingStatus`), not a set
  // written here: the band this feeds claims an agent is working, and a second
  // copy of the status vocabulary would let that claim outlive the rule.
  const live = mr.session !== null && isWorkingStatus(mr.session.status);
  const base = {
    ...mr,
    roundBudget: mr.roundBudget ?? MAX_REVIEW_TEST_ROUNDS,
    tone: statusTone(mr.status),
    statusText: statusLabel(mr.status),
  };

  if (mr.status === STATUS.blocked) {
    return {
      ...base,
      bucket: "needs",
      severity: 0,
      reason:
        "Blocked is a person's stop. No agent can enter or leave it, so the next status is a human's.",
      nextAction: "Set next status",
    };
  }

  // The only signal a person must act on: an agent asked and cannot continue.
  // Place it before the status rules, which would otherwise read it as
  // "reviewing" or "waiting its turn".
  if (mr.question) {
    return {
      ...base,
      bucket: "needs",
      severity: 2,
      reason: `${mr.session?.role || "An agent"} asked a question and is waiting on your answer.`,
      nextAction: "Answer",
    };
  }

  if (mr.kind === "docs" && mr.status === STATUS.readyForReview) {
    return {
      ...base,
      bucket: "needs",
      severity: 3,
      reason:
        "kit::docs lands in review with no owning agent, so nothing will merge it for you.",
      nextAction: "Review",
    };
  }

  if (mr.status === STATUS.deployApproved) {
    return {
      ...base,
      bucket: "needs",
      severity: 1,
      reason:
        "Deploy-approved and not merged. The developer that should merge it is not running.",
      nextAction: "Merge",
    };
  }

  if (live) {
    return {
      ...base,
      bucket: "flight",
      severity: 10,
      reason: `${mr.session?.role || "agent"} is ${
        mr.session?.status || "running"
      }.`,
      nextAction: "",
    };
  }

  if (mr.status === STATUS.inProgress) {
    return {
      ...base,
      bucket: "needs",
      severity: 2,
      reason: mr.session
        ? `In progress, but the ${mr.session.role} session is ${
          mr.session.status
        } and no turn is running.`
        : "In progress with no session at all. The work stopped without a record.",
      nextAction: mr.session ? "Restart session" : "Start session",
    };
  }

  if (mr.status === STATUS.changesRequested) {
    return {
      ...base,
      bucket: "quiet",
      severity: 20,
      reason: "Changes requested; the relay wakes the developer on its own.",
      nextAction: "",
    };
  }

  if (mr.status === STATUS.readyForReview || mr.status === STATUS.testing) {
    return {
      ...base,
      bucket: "quiet",
      severity: 21,
      reason: "Reviewing. The next agent will pick it up.",
      nextAction: "",
    };
  }

  return {
    ...base,
    bucket: "quiet",
    severity: 30,
    reason: mr.status ? "Waiting its turn." : "No status label yet.",
    nextAction: "",
  };
}

export type Inbox = {
  needs: InboxItem[];
  flight: InboxItem[];
  quiet: InboxItem[];
  counts: { needs: number; flight: number; quiet: number; projects: number };
};

export function buildInbox(mrs: ConsoleMr[]): Inbox {
  const items = mrs.map(classify);
  const bySeverity = (a: InboxItem, b: InboxItem) =>
    a.severity - b.severity ||
    (b.updatedAt || "").localeCompare(a.updatedAt || "");
  const needs = items.filter((i) => i.bucket === "needs").sort(bySeverity);
  const flight = items.filter((i) => i.bucket === "flight").sort(bySeverity);
  const quiet = items.filter((i) => i.bucket === "quiet").sort(bySeverity);
  return {
    needs,
    flight,
    quiet,
    counts: {
      needs: needs.length,
      flight: flight.length,
      quiet: quiet.length,
      projects: new Set(mrs.map((m) => m.projectId)).size,
    },
  };
}

/** Status label → tone used by the UI. Mirrors the prototype's chip vocabulary. */
export function statusTone(
  status: string,
): "plan" | "build" | "review" | "ship" | "blocked" | "done" | "unknown" {
  switch (status) {
    case STATUS.draft:
      return "plan";
    case STATUS.ready:
    case STATUS.inProgress:
      return "build";
    case STATUS.readyForReview:
    case STATUS.changesRequested:
      return "review";
    case STATUS.approved:
    case STATUS.testing:
    case STATUS.deployApproved:
      return "ship";
    case STATUS.blocked:
      return "blocked";
    default:
      return "unknown";
  }
}

export function statusLabel(status: string): string {
  return status ? status.replace(/^status::/, "") : "no status";
}

