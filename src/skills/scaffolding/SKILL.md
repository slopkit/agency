---
name: scaffolding
description: Create large repository-wide specs and split them into milestones, epics, and tasks. Use when drafting or refining a kit::spec MR or splitting a ready spec.
---

# Scaffolding

1. Read the repository and any `.slopkit/specs/` brief.
2. Ask the user clarifying questions about goals and scope when needed (MR
   comments).
3. Write/update the spec under `.slopkit/specs/<slug>/SPEC.md` on a `kit::spec`
   MR.
4. Keep the MR in `status::draft` until the user is satisfied, then
   `mr_set_status` → `status::ready`. Use `mr_comment` to ask questions and
   summarize — the human replies on the MR.
5. After a ready spec **merges**, CI job `kit:spec:split` runs you again in
   split mode. Then:
   - `spec_split_to_plans` → write `.slopkit/plans/...`
   - `mr_open_draft` for each epic/task (labels `kit::epic`/`kit::task` +
     `status::draft`) so Planner can start
   - `mr_comment` on the merged spec MR with links to the new MRs
6. You cannot mark work `ready-for-review`, approve reviews, or leave `blocked`.
