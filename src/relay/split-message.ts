/**
 * Build Flue `--message` text for scaffolder split / epic-split acceptor modes.
 * Spec-split opens epics (or one tiny task); epic-split opens tasks only.
 */

export type SplitMode = "split" | "epic-split";

export type BuildSplitMessageOpts = {
  mode: SplitMode;
  mrIid: number;
  title?: string;
  defaultBranch?: string;
};

/** True when the string already looks like a full split instruction set. */
export function isFullSplitMessage(message: string): boolean {
  return message.includes("spec_split_to_plans") &&
    message.includes("mr_open_draft");
}

/**
 * Prefer an existing full message; otherwise build one for the mode.
 * Used when the webhook message is a short stub.
 */
export function messageForSplitJob(
  job: { mode: string; mrIid: number; message: string },
  opts?: { defaultBranch?: string; title?: string },
): string {
  if (job.mode !== "split" && job.mode !== "epic-split") {
    return job.message;
  }
  if (isFullSplitMessage(job.message)) return job.message;
  return buildSplitModeMessage({
    mode: job.mode,
    mrIid: job.mrIid,
    title: opts?.title,
    defaultBranch: opts?.defaultBranch,
  });
}

export function buildSplitModeMessage(opts: BuildSplitMessageOpts): string {
  if (opts.mode === "epic-split") {
    return buildEpicSplitMessage(opts);
  }
  return buildSpecSplitMessage(opts);
}

export function buildSpecSplitMessage(opts: {
  mrIid: number;
  title?: string;
  defaultBranch?: string;
}): string {
  const title = displayTitle(opts.title);
  const branch = opts.defaultBranch || "main";
  return [
    `The kit::spec merge request !${opts.mrIid} ("${title}") was just merged into ${branch}.`,
    `Reuse this session. Fetch origin and check out ${branch}; discard leftover spec-branch state that is already merged.`,
    "Split the merged spec into plans — staged: epics only (or one tiny task):",
    "1. Read `.slopkit/specs/**/SPEC.md`, especially **Delivery shape** (and any human correction in notes).",
    "2. Right-size from Delivery shape:",
    "   - tiny → one kit::task only (no milestone, no epic)",
    "   - medium/large → epic plan(s) (+ optional milestone files); do **not** open task MRs in this mode",
    "3. Hard rules: do not open epic+task MRs together from a spec split; do not create verify-already-done items; do not fan one small change into per-file MRs.",
    "4. Call `spec_split_to_plans` with only those concrete plan items (slug, title, body).",
    "5. For each epic you wrote (or the single tiny task), call `mr_open_draft`. Milestones are files only — no milestone MRs. No task MRs for medium/large.",
    "6. `mr_comment` on this MR with size/shape + links to the new MRs.",
    "Marker: `.slopkit/plans/.kit-split-mr-{iid}` (written by `spec_split_to_plans`).",
    "Do not refine the SPEC further — only split and open drafts.",
  ].join("\n");
}

export function buildEpicSplitMessage(opts: {
  mrIid: number;
  title?: string;
  defaultBranch?: string;
}): string {
  const title = displayTitle(opts.title);
  const branch = opts.defaultBranch || "main";
  return [
    `The kit::epic merge request !${opts.mrIid} ("${title}") was just merged into ${branch}.`,
    `Reuse this session. Fetch origin and check out ${branch}; discard leftover epic-branch state that is already merged.`,
    "Split this epic into task plans only:",
    "1. Read the epic plan under `.slopkit/plans/epics/` (and any linked SPEC Delivery shape / notes).",
    "2. Right-size: prefer fewer tasks; medium epic → at most 3 tasks. Do **not** open new epics or milestones.",
    "3. Hard rules: do not create verify-already-done items; do not fan one small change into per-file MRs; if only one task is needed, open that one task.",
    "4. Call `spec_split_to_plans` with **task** items only (`parentSlug` = this epic).",
    "5. For each task, call `mr_open_draft` (`kit::task` + `status::draft`).",
    "6. `mr_comment` on this MR with links to the new task MRs.",
    `Marker: \`.slopkit/plans/.kit-split-epic-mr-${opts.mrIid}\` (written by \`spec_split_to_plans\` in epic-split mode).`,
    "Do not refine the epic further — only split into tasks and open drafts.",
  ].join("\n");
}

function displayTitle(title: string | undefined): string {
  const t = (title || "").trim();
  return t || "untitled";
}
