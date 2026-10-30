---
name: planning
description: Deepen epic/task plans on draft kit::epic or kit::task MRs and confirm the execution path with the user. Use when refining plan files before implementation.
---

# Planning

1. Read the plan file and parent epic/spec context under `.slopkit/plans/`.
2. Expand acceptance criteria, risks, and file-level approach in the plan
   markdown. Prefer deepening the **existing** plan; do not invent unrelated
   scope, sibling epics/tasks, or new MRs.
3. Match depth to size:
   - **Tiny** (few files, hours of work): short plan — goal, files, acceptance,
     how to verify. Skip novel-length step lists and pasted full implementations.
   - **Medium / large**: deeper file-level approach; use `writing-plans` when
     the Developer needs bite-sized steps.
4. Commit and push plan edits with **`git_push_branch`** (`commitMessage` +
   `paths` only; omit `branch`). Do not shell out to discover the branch.
5. Confirm the execution path with the user via `mr_comment` on the MR —
   **unless** the MR carries `kit::protector`. Those are guardian-initiated,
   self-approving refactors with no human in the loop: skip the confirmation.
6. When the user agrees (or asks you to) — or immediately, on a
   `kit::protector` MR — `mr_set_status` → `status::ready`.
7. Stay on draft MRs until Developer undrafts via ready-for-review.
8. If this task turned out bigger than its description — more than one shippable
   change, several subsystems, or a plan you cannot fit in one MR — escalate it
   with `mr_retype kind=spec` and say why in a note. The scaffolder sizes and
   splits it; do not force a large change through one task MR.
9. You cannot approve MRs, deploy-approve, or clear `blocked`.
