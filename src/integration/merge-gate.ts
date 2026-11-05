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
 * Who has to cast the approval for the relay to mirror it into
 * `human::approved`: the relay ignores an approval whose actor looks like a
 * bot (`_bot`, `project_<id>_bot`, or a `kit-*` agent).
 */
export function approvalNeedsHumanActor(approvalUsername: string | undefined): boolean {
  return !approvalUsername ||
    /(?:^|_)bot(?:_|$)|_bot_|project_\d+_bot|group_\d+_bot/i.test(approvalUsername) ||
    /^kit-[a-z0-9-]+$/i.test(approvalUsername);
}

/** One line naming the route `[12]` took, for the check's detail field. */
export function mergeRoute(route: "issued-approval" | "skipped"): string {
  return `route=${route}`;
}

/** Every blocker as one `; `-joined string, or `undefined` when there are none. */
export function describeBlockers(blockers: readonly string[]): string | undefined {
  return blockers.length ? blockers.join("; ") : undefined;
}
