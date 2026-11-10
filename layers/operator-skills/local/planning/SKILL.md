---
name: planning
description: Deepen epic/task plans on draft kit::epic or kit::task MRs, write the MR's planning block, and confirm the execution path with the user. Use when refining plan files before implementation.
---

# Planning

The contract for what a plan says lives in the layer skills:
`write-tech-task-plan` for a `kit::task` and `write-tech-epic-plan` for a
`kit::epic`. This skill is the workflow around it.

1. Read the plan file and the parent epic/spec context under `.slopkit/plans/`
   and `.slopkit/specs/`.
2. Rewrite the plan to the contract for its kind. Prefer deepening the
   **existing** plan; do not invent unrelated scope, sibling epics/tasks, or
   new MRs. Match depth to size: tiny work earns a short plan; medium and
   large work earns the full set of sections.
3. Do not enumerate what changes in each file. Name a module, interface, or
   file only when a dependency, a risk, or a defect requires the reader to find
   it — and never prescribe the fix.
4. Write the MR's planning block with `mr_update_description`
   (`section: "plan"`): outcome, a direct link to the plan file on this
   branch, problem, what changes, and acceptance criteria. The description is
   rewritten for its reader; it is not a paste of the plan.
5. Commit and push plan edits with `git_push_branch` (`commitMessage` +
   `paths` only; omit `branch`). Do not shell out to discover the branch.
6. Ask the user to confirm the execution path with `mr_ask_human` — **unless**
   the MR carries `kit::protector`. Those are guardian-initiated,
   self-approving refactors with no human in the loop: skip the confirmation.
7. When the user agrees (or asks you to) — or immediately, on a
   `kit::protector` MR — `mr_set_status` → `status::ready`.
8. Stay on draft MRs until the Developer undrafts via ready-for-review.
9. If this task turned out bigger than its description — more than one
   shippable change, several subsystems, or a plan you cannot fit in one MR —
   escalate it with `mr_retype kind=spec` and say why in a note. The
   scaffolder sizes and splits it; do not force a large change through one task
   MR.
10. If the epic's task list no longer fits one epic, say so and ask the human
    whether to split it into more epics. Do not open the extra epics yourself.
11. You cannot approve MRs, deploy-approve, or clear `blocked`.
