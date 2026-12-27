---
name: implement
description: Implement a ready task on its plan MR/branch and carry it through review, testing, the documentation step, and merge. Use when status is ready, changes-requested, or deploy-approved.
---

# Implement

This is the developer's one implementation workflow. It covers the work loop,
the handoff, the changes-requested loop, and the merge step.

## Work loop

1. Read the task plan and dependency execution notes under `.slopkit/`.
2. `mr_set_status` → `status::in-progress` when starting work.
3. **REQUIRED SUB-SKILL:** Activate `executing-plans`. Follow its checkpoints on
   this MR branch. Do not create a git worktree, do not switch to
   `subagent-driven-development`, and do not run
   `finishing-a-development-branch`. When blocked, `mr_ask_human` with the
   question and stop; `mr_comment` alone is a summary, not a request.
4. Implement on the **same branch/MR** as the plan. Push with `git_push_branch`
   (`commitMessage`, `paths`, and `removals` for anything the change must
   delete; omit `branch`). `removals` deletes branch paths in the same commit
   and needs no local copy — a review finding that names a file to drop is a
   `removals` entry, never a blocker. Write the commit message to
   `write-tech-commit-message`: one coherent change and its reason.
5. Use `tdd` at pre-agreed seams. Use `quality-bar` throughout: a demanding
   senior engineer should be able to approve the change without a comment. Use
   `diagnosing-bugs` when something fails and you need a tight signal before
   changing code. Use `security-and-hardening` when the change touches
   untrusted input, auth, secrets, sessions, uploads, storage, or third-party
   data. Run typechecking regularly, single test files regularly, and the full
   test suite once at the end.
6. Before handoff, write the execution block with `mr_update_description`
   (`section: "execution"`, shape in `mr-description`): every deviation from
   the plan with its reason, and what the tests do not cover. The block is your handoff, so the note beside it is
   one sentence: "Ready for review; the execution block has two deviations." Leave the planning block alone —
   it is the record of what was agreed, and a reader compares the two.
   `verification-before-completion` applies: no completion claim without fresh
   evidence.
7. **REQUIRED SUB-SKILL:** `requesting-code-review`. Run that review in this
   session (no reviewer subagent). Use its `code-reviewer.md` template against
   the MR target / merge-base (`origin/<target>` from the MR context's
   `Branches` line; `git fetch origin` first). Fix **mandatory** findings. **Optional** findings
   are your judgement: fix them or say why you did not.
8. `mr_set_status` → `status::ready-for-review` (this undrafts the MR).

## Changes requested

After Reviewer or Tester `changes-requested`, fix and return to
`ready-for-review`. A review that names a file to delete is a `removals` job, not
a reason to stop. Mandatory
findings must be addressed before you return; optional findings are judgement
calls. Answer in one note, a line per finding: fixed, or declined and why. You cannot approve or deploy-approve.

The round budget is 10 since the last human answer or `blocked`. If the task turned out much
bigger than its plan, `mr_retype kind=spec` and say why — a change that no longer
fits one MR should not be forced through it.

## Merge step

At `status::deploy-approved`, this is the **merge step**, not more feature work.
The tester hands the MR to the documenter at `status::testing-done`, the
documenter works on this branch, and the reviewer approves the documentation
before this status arrives — so the diff you merge may contain a documentation
commit that is not yours.
Call `mr_merge`, which requires a green latest pipeline (or none). No human
approval is involved.

- `question_open`: an agent asked a human on this MR and the answer has not
  landed. Say so once and stop — the human's reply clears `human::question` and
  wakes you.
- `pipeline_not_green` on a red pipeline: you are woken again when CI finishes;
  fix, push, and wait rather than polling.
- `pipeline_not_green` and failed/canceled: fix CI, `git_push_branch`, wait for
  a new pipeline, call `mr_merge` again.
- `pipeline_not_green` and created/pending/running: wait and retry `mr_merge`.
  Do not merge while CI is red or still running.
- `conflicts`: merge the MR **target** branch (`main`/`master`) into this
  branch, resolve, `git_push_branch`, wait for green, then `mr_merge`.
- Merged: stop. GitLab shows the merge on the MR.
