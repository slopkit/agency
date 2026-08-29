---
name: scaffolding
description: Create large repository-wide specs and split them into milestones, epics, and tasks. Use when drafting or refining a kit::spec MR or splitting a ready spec.
---

# Scaffolding

Writing/updating `.slopkit/specs/**/SPEC.md` on an existing `kit::spec` MR **is
your job** — do it without waiting for prior approval. Keep `status::draft`
until the human is satisfied. Brainstorming “no implementation until approved”
does **not** block SPEC.md edits.

## One pass (round 1)

1. Read the repo and the brief under `.slopkit/specs/`.
2. Update `SPEC.md` (structure + acceptance). Prefer refining the given brief;
   do **not** invent a large product feature when the brief is an
   integration-test / demo stub — keep scope tiny and explicit.
3. Commit and push with **`git_push_branch`** (`commitMessage` + `paths` only —
   omit `branch`; the tool targets the MR source branch). Do not re-read ACL
   source, debate whether push is allowed, or use bash/git/curl to discover the
   branch name (detached HEAD in CI is expected). Do not rely on raw `git push`
   with the CI job token.
4. `mr_comment` with a short summary + at most 1–3 clarifying questions.
5. Leave `status::draft`. Only `mr_set_status` → `status::ready` after the
   human agrees (or explicitly asks you to).
6. Stop. Do not re-plan the same steps in a long loop.

## Split mode (after ready spec merges)

CI runs you with `KIT_AGENT_MODE=split`. Then:

- `spec_split_to_plans` → write `.slopkit/plans/...`
- `mr_open_draft` for each epic/task (`kit::epic`/`kit::task` + `status::draft`)
- `mr_comment` on the merged spec MR with links to the new MRs

## Limits

You cannot mark work `ready-for-review`, approve reviews, or leave `blocked`.
