---
name: implementing
description: Implement a ready task on its plan MR/branch. Use when status is ready or changes-requested and code must be written or fixed.
---

# Implementing

1. Read the task plan and dependency execution notes under `.slopkit/`.
2. `mr_set_status` → `status::in-progress` when starting work.
3. **REQUIRED SUB-SKILL:** Activate `executing-plans`. Follow its checkpoints
   on this MR branch. Do not create a git worktree, do not switch to
   `subagent-driven-development`, and do not run `finishing-a-development-branch`.
   When blocked, `mr_comment` and stop (or `status::blocked` if the round budget
   is exhausted).
4. Implement on the **same branch/MR** as the plan. Push with `git_push_branch`
   (`commitMessage` + `paths` only; omit `branch`) when available.
5. Before handing off, activate `tdd` / `verification-before-completion` as they
   fit, then **REQUIRED SUB-SKILL:** `requesting-code-review`. Run that review
   in this session (no reviewer subagent). Use its `code-reviewer.md` template
   against the MR target / merge-base. Fix Critical and Important findings, then
   `mr_set_status` → `status::ready-for-review` (this undrafts the MR).
6. After Reviewer/Tester `changes-requested`, fix and return to
   `ready-for-review`.
7. You cannot approve or deploy-approve. Round budget is 5 since last `blocked`.
