---
name: planning
description: Deepen epic/task plans on draft kit::epic or kit::task MRs and confirm the execution path with the user. Use when refining plan files before implementation.
---

# Planning

1. Read the plan file and parent epic/spec context under `.slopkit/plans/`.
2. Expand acceptance criteria, risks, and file-level approach in the plan
   markdown. Prefer deepening the existing plan; do not invent unrelated scope.
3. Commit and push plan edits with **`git_push_branch`** (`commitMessage` +
   `paths` only; omit `branch`). Do not shell out to discover the branch.
4. Confirm the execution path with the user via `mr_comment` on the MR.
5. When the user agrees (or asks you to), `mr_set_status` → `status::ready`.
6. Stay on draft MRs until Developer undrafts via ready-for-review.
7. You cannot approve MRs, deploy-approve, or clear `blocked`.
