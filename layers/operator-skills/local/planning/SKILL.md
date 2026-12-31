---
name: planning
description: Deepen epic/task plans on draft kit::epic or kit::task MRs, write the MR's planning block, and hand it off with status::ready. Use when refining plan files before implementation.
---

# Planning

The contract for what a plan says lives in the layer skills:
`write-tech-task-plan` for a `kit::task` and `write-tech-epic-plan` for a
`kit::epic`. This skill is the workflow around it.

1. Read the plan file and the parent epic/spec context under `.slopkit/plans/`
   and `.slopkit/specs/`.
2. Rewrite the plan to the contract for its kind. In the plan's header, the
   spec link is `.slopkit/specs/<slug>/SPEC.md` (with the item for a task),
   and an epic plan also carries the spec's `**Delivery shape:**` line. Prefer deepening the
   **existing** plan; do not invent unrelated scope, sibling epics/tasks, or
   new MRs. Match depth to size: tiny work earns a short plan; medium and
   large work earns the full set of sections. The Outcome is one
   sentence a person who has not read the code could repeat: "a developer can now
   change how connection hooks are handled without reading the hosted-tenant
   rules". The function and type names that get there belong in Approach.
3. Do not enumerate what changes in each file. Name a module, interface, or
   file only when a dependency, a risk, or a defect requires the reader to find
   it — and never prescribe the fix.
   On a retyped task or epic,
   the task or epic plan owns the merge request link (`mr_iid` in its
   frontmatter): drop it from the spec brief if the brief still carries it, set
   it on the plan, and never claim a merge request another mirror file in the
   tree already owns. A retyped epic has no plan yet: write it under
   `.slopkit/plans/epics/<spec slug>/plan.md`, from the SPEC on this branch.
   In a task plan's header, record the task's blocking merge requests as a flat
   `blocked_by` comma list of positive numbers on one line
   (`blocked_by: 442,443`). Take the tasks named in the parent epic plan's
   `Blocked by` cell for this task and resolve each to its merge request in the
   same project; keep the prose `Dependencies` section in step for the reader.
   Leave the key absent or empty when the epic has no order or a named blocking
   task has no merge request. A YAML block list or any other shape is unreadable
   and keeps the task at draft.
4. Write the MR's planning block with `mr_update_description`
   (`section: "plan"`), in the shape `mr-description` gives: outcome, a
   direct link to the plan file on this branch, problem, and what changes. The
   reader decides from the block whether to open the plan, so it carries the
   point and the plan carries the detail.
5. Commit and push plan edits with `git_push_branch` (`commitMessage` +
   `paths` only; omit `branch`). Do not shell out to discover the branch.
6. Hand off as soon as the plan and its block are written: `mr_set_status` →
   `status::ready`. The plan block and the status *are* the handoff — do not ask
   a person to confirm a written plan, and do not promise an action on their
   answer. A question on the MR blocks a merge; a handoff must not carry one.
   Post a note only for something the plan does not say, such as a scope change
   the scaffolder should know about.
   When the task's `blocked_by` lists an unmerged blocker, `mr_set_status` →
   `status::ready` keeps the task at `status::draft` and posts the waiting
   comment; that is the correct outcome. Leave it at draft without asking a
   person or posting a second comment, and hand off again once its blockers
   merge or the plan changes.
7. `mr_ask_human` is for a decision that changes the plan and that the plan
   cannot settle. Ordinary questions go through `mr_comment`. Neither is a step
   of the handoff, and neither waits for an answer before you set the status.
8. Only a `status::draft` MR is handed off. If a later lane already advanced
   this MR (a developer claimed it, a reviewer moved it), leave the status
   where it is — the state machine refuses the backwards move, and a planner
   woken late has nothing to add to the status. Stay on draft MRs until the
   Developer undrafts via ready-for-review.
9. If this task turned out bigger than its description — more than one
   shippable change, several subsystems, or a plan you cannot fit in one MR —
   escalate it with `mr_retype kind=spec` and say why in a note. The
   scaffolder sizes and splits it; do not force a large change through one task
   MR.
10. If the epic's task list no longer fits one epic, say so and ask the human
    whether to split it into more epics. Do not open the extra epics yourself.
11. You cannot approve MRs, deploy-approve, or clear `blocked`.
