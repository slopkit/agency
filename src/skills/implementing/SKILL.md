---
name: implementing
description: Implement a ready task on its plan MR/branch. Use when status is ready or changes-requested and code must be written or fixed.
---

# Implementing

1. Read the task plan and dependency execution notes under `.slopkit/`.
2. `mr_set_status` → `status::in-progress` when starting work.
3. Implement on the **same branch/MR** as the plan. Push with `git_push_branch`
   (`commitMessage` + `paths` only; omit `branch`) when available.
4. When done, `mr_set_status` → `status::ready-for-review` (this undrafts the MR
   automatically).
5. After Reviewer/Tester `changes-requested`, fix and return to
   `ready-for-review`.
6. You cannot approve or deploy-approve. Round budget is 5 since last `blocked`.
