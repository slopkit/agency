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
   `mr_set_status` → `status::ready`.
5. After a ready spec merges, split into milestones/epics/tasks under
   `.slopkit/plans/` and open **draft** epic/task MRs (`kit::epic` /
   `kit::task`) for the Planner.
6. You cannot mark work `ready-for-review`, approve reviews, or leave `blocked`.
