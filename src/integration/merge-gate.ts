/**
 * Whether `mr_merge` can succeed in a project, and if not, why.
 *
 * Keep this module free of GitLab I/O so unit tests stay local: the
 * integration suite reads the project and hands the answers here, and the
 * suite names the reason instead of spending `AGENT_WAIT_MS` on a gate that
 * cannot open.
 */

export type MergeGateInputs = {
  /** `none` when the project reports no approval rules at all. */
  approvalsRequired: number | "none" | "unknown";
  /** Whether an approval cast in this project can ever be mirrored as human. */
  humanApprovalPossible: boolean;
  /** `false` when `GET /projects/:id` did not answer the merge settings. */
  settingsReadable: boolean;
};

/** Why `mr_merge` cannot succeed here, or `[]` when it can. */
export function mergeGateBlockers(input: MergeGateInputs): string[] {
  const blockers: string[] = [];
  if (!input.humanApprovalPossible) {
    blockers.push(
      "human::approved cannot exist here: the relay mirrors it only from an " +
        "approval cast by a person, and this is a test-* project",
    );
  }
  if (!input.settingsReadable) {
    blockers.push("project merge settings could not be read");
  }
  // `approvalsRequired: "unknown"` is never a blocker on its own: a 404 from
  // `/approval_rules` means the instance has no approval rules, not that an
  // approval is required.
  return blockers;
}

/**
 * Whether the relay will mirror an approval into `human::approved`. It reads
 * `approved_by` and ignores the whole approval when no name in it is a person,
 * where a bot is `_bot`, `project_<id>_bot` or a `kit-*` agent. The same rule
 * as `isBotUsername` in `relay/server.ts`; the suite applies it to the names
 * GitLab actually recorded, so it never waits on an approval that cannot count.
 */
export function hasHumanApprover(approvedBy: readonly string[]): boolean {
  return approvedBy.some((username) => {
    if (!username) return false;
    return !(
      /(?:^|_)bot(?:_|$)|_bot_|project_\d+_bot|group_\d+_bot/i.test(username) ||
      /^kit-[a-z0-9-]+$/i.test(username)
    );
  });
}

/**
 * Whether a note body is reporting the human-approval gate.
 *
 * `mr_merge` answers `{ merged: false, reason: "not_human_approved" }` as tool
 * output, so the developer never sees that identifier and paraphrases the
 * refusal instead. These are the phrasings a developer actually wrote in jobs
 * 79927, 79955 and 79990; the `approve the MR in GitLab` half comes from the
 * tool's own `detail`. A note the developer never wrote (no body) is not a
 * refusal.
 */
export function namesHumanApprovalRefusal(body = ""): boolean {
  return body.includes("not_human_approved") ||
    body.includes("human::approved") ||
    /only a human can|approve the MR in GitLab/i.test(body);
}

/** One line naming the route `[12]` took, for the check's detail field. */
export function mergeRoute(route: "issued-approval" | "skipped"): string {
  return `route=${route}`;
}

/** Every blocker as one `; `-joined string, or `undefined` when there are none. */
export function describeBlockers(blockers: readonly string[]): string | undefined {
  return blockers.length ? blockers.join("; ") : undefined;
}
