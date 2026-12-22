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
    "   - medium → one kit::epic only (it should have been retyped in place; open the one epic now)",
    "   - large → epic plan(s) (+ optional milestone files); do **not** open task MRs in this mode",
    "3. Hard rules: do not open epic+task MRs together from a spec split; do not create verify-already-done items; do not fan one small change into per-file MRs.",
    "4. Write every epic plan to `write-tech-epic-plan`: behaviour-level tasks, dependency order, acceptance criteria, and proof. Never per-file changes.",
    "5. Call `spec_split_to_plans` with only those concrete plan items (slug, title, body).",
    "6. For each epic you wrote (or the single tiny task), call `mr_open_draft`. Milestones are files only — no milestone MRs. No task MRs for medium/large.",
    "7. Right after each `mr_open_draft`, write that MR's planning block with `mr_update_description` (`section: \"plan\"`), linking the plan file.",
    "8. `mr_comment` on this MR with size/shape + links to the new MRs.",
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
    "2. Split by `write-tech-task-plan`: one task per independently reviewable end-to-end behaviour, ordered by dependency. The count follows from the work — there is no fixed cap.",
    "3. Hard rules: never a tests-only, docs-only, wiring-only, or verify-already-done task; do not fan one small change into per-file MRs; if only one task is needed, open that one task. If the epic needs more tasks than is reasonable, say so — it should have been more epics. Do **not** open new epics or milestones here.",
    "4. Call `spec_split_to_plans` with **task** items only (`parentSlug` = this epic).",
    "5. For each task, call `mr_open_draft` (`kit::task` + `status::draft`).",
    "6. Right after each `mr_open_draft`, write that MR's planning block with `mr_update_description` (`section: \"plan\"`), linking the plan file.",
    "7. `mr_comment` on this MR with links to the new task MRs.",
    `Marker: \`.slopkit/plans/.kit-split-epic-mr-${opts.mrIid}\` (written by \`spec_split_to_plans\` in epic-split mode).`,
    "Do not refine the epic further — only split into tasks and open drafts.",
  ].join("\n");
}

function displayTitle(title: string | undefined): string {
  const t = (title || "").trim();
  return t || "untitled";
}
