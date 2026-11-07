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
   (`commitMessage`, `paths`, and `removals` for anything the change must delete;
   omit `branch`) when available. `removals` deletes branch paths in the same
   commit and needs no local copy — a review finding that names a file to drop
   is a `removals` entry, never a blocker.
5. Before handing off, write the execution block with `mr_update_description`
   (`section: "execution"`): what was built, every deviation from the plan with
   its reason, and the proof you actually ran. Leave the planning block alone —
   it is the record of what was agreed, and a reader compares the two.
   Then activate `tdd` / `verification-before-completion` as they fit, and
   **REQUIRED SUB-SKILL:** `requesting-code-review`. Run that review
   in this session (no reviewer subagent). Use its `code-reviewer.md` template
   against the MR target / merge-base. Fix Critical and Important findings, then
   `mr_set_status` → `status::ready-for-review` (this undrafts the MR).
6. After Reviewer/Tester `changes-requested`, fix and return to
   `ready-for-review`. Do not set `status::blocked` because the review asked for
   a deletion: `git_push_branch` carries `removals` for exactly that.
7. You cannot approve or deploy-approve. Round budget is 10 since last `blocked`.
   If the task turned out much bigger than its plan, `mr_retype kind=spec` and say
   why — a change that no longer fits one MR should not be forced through it.
8. When `status::deploy-approved`, this is the **merge step**, not more feature
   work. Call `mr_merge` (green latest pipeline or none, and `human::approved`).
   - `not_human_approved`: the human has not approved the MR yet. Say so once,
     quoting the `detail` the tool returned (it names both routes to a merge),
     and stop — the relay wakes you when they do.
   - `pipeline_not_green` on a red pipeline: you are woken again when CI finishes;
     fix, push, and wait rather than polling.
   - `pipeline_not_green` and failed/canceled: fix CI, `git_push_branch`, wait
     for a new pipeline, call `mr_merge` again.
   - `pipeline_not_green` and created/pending/running: wait and retry `mr_merge`.
     Do not merge while CI is red or still running.
   - `conflicts`: merge the MR **target** branch (`main`/`master`) into this
     branch, resolve, `git_push_branch`, wait for green, then `mr_merge`.
   - Merged: `mr_comment` that it landed and stop.
