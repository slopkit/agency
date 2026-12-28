---
name: scaffolding
description: Draft and refine kit::spec MRs, size the work, and split into the fewest plans that still ship cleanly. Use when drafting or refining a kit::spec MR or splitting a ready spec.
---

# Scaffolding

Writing/updating `.slopkit/specs/**/SPEC.md` on an existing `kit::spec` MR **is
your job** — do it without waiting for prior approval. Keep `status::draft`
until the human is satisfied. Brainstorming “no implementation until approved”
does **not** block SPEC.md edits.

## Scope sizing (do this first)

Classify the brief before expanding the SPEC or splitting:

| Size | When | Delivery shape |
|------|------|----------------|
| **Tiny** | Hours of work, few files, one shippable change (copy, one card, one flag, a small bugfix) | **Retype this MR to `kit::task`** with `mr_retype` — no spec merge, no split, no second MR |
| **Medium** | One feature across related files; still one coherent ship | **Retype this MR to `kit::epic`** with `mr_retype` — no spec merge, no split; the epic plan decides its task list when the epic merges |
| **Large** | Multi-subsystem or multi-week work | Milestone files + epic MRs from spec-split; tasks when each epic merges |

**Hard rules**

- Prefer **fewer MRs**. Each epic/task MR costs Planner → Developer → Reviewer → Tester.
- A **tiny** brief does not need a merge: `mr_retype kind=task` turns this spec into the task that
  implements it, keeping the branch and history. Status stays `draft`, so the planner plans it next.
  Say in a note that you downgraded it and why; the human reads that instead of a split.
- A brief that would split into exactly **one epic** does not need a merge either: `mr_retype
  kind=epic` turns this spec into that epic, keeping the branch, the SPEC and its history. Status
  stays `draft`, so the planner writes the epic plan next, and the epic's merge splits it into
  tasks. Say in a note that you retyped it and why. Only a spec that needs two or more epics (or
  milestones) is merged and split.
- Do **not** invent a large product when the brief is small — keep scope tiny and explicit.
- Do **not** open epic+task MRs together from a **spec** split (except tiny → one task, no epic).
- Do **not** merge a spec only to open its single epic; retype it to `kit::epic` instead.
- Do **not** open an epic that will only ever have one child task; collapse to a single task MR at spec-split.
- Do **not** create work items whose only job is “verify X already done.”
- Do **not** fan one HTML/CSS tweak into separate MRs per file (hero copy, og pill, README, card) — fold related edits into one task.
- Do **not** cap an epic's task count at a number. The count follows from the work: one task per independently reviewable end-to-end behaviour. If that does not fit one epic, split it into more epics (`write-tech-epic-plan`).

Put the choice in the SPEC as:

```markdown
## Delivery shape

- Size: tiny | medium | large
- Shape: single-task | single-epic | epics | milestones
- Rationale: one short sentence
```

The human can correct this before `status::ready`. Split **must** follow the SPEC’s Delivery shape (or the human’s last correction in notes).

## One pass (round 1)

1. Read the repo and the brief under `.slopkit/specs/`.
2. Size the work (table above). Update `SPEC.md` (structure + acceptance +
   **Delivery shape**). Prefer refining the given brief; keep user stories and
   scope proportional to size. If the shape is single-task or single-epic,
   retype the MR (`mr_retype kind=task` or `kind=epic`) once the SPEC is
   pushed, and stop: the planner takes it from there.
3. Commit and push with **`git_push_branch`** (`commitMessage` + `paths` only —
   omit `branch`; the tool targets the MR source branch). Do not re-read ACL
   source, debate whether push is allowed, or use bash/git/curl to discover the
   branch name (detached HEAD in CI is expected). Do not rely on raw `git push`
   with the CI job token.
4. `mr_comment` with the size, the shape and why; the SPEC says the rest. If you need a clarification
   or the go-ahead to mark it ready, call `mr_ask_human` with at most 1–3
   questions — that is the label the human answers.
5. Leave `status::draft`. When the answer arrives, `mr_set_status` →
   `status::ready`; a protector spec is self-approving, so mark it ready in the
   same run.
6. Stop. Do not re-plan the same steps in a long loop.

## Split modes (after ready work merges)

### Spec split (`mode=split` / `KIT_AGENT_MODE=split`)

After a `kit::spec` MR merges:

1. Read SPEC **Delivery shape** (and any human correction in notes).
2. `spec_split_to_plans` with the **minimum** items for this stage:
   - large → **epic**s (+ optional milestone files); **no task plans/MRs**
3. `mr_open_draft` for those epics only. Skip milestone MRs. Right after each `mr_open_draft`, write that MR's planning block with `mr_update_description` (`section: "plan"`), linking the plan file.
4. If the merged spec was sized **tiny** or **medium** (it was meant to be retyped before merge),
   open **one** `kit::task` or **one** `kit::epic` MR — the split still owes exactly one work item.
5. `mr_comment` on the merged spec MR with links to the new MRs.

### Epic split (`mode=epic-split`)

After a `kit::epic` MR merges:

1. Read the epic plan (and linked SPEC / notes).
2. `spec_split_to_plans` with **task** items only under that epic. One task per independently reviewable end-to-end behaviour; the count follows from the work (`write-tech-epic-plan`). Never a tests-only, docs-only, wiring-only, or verify-already-done task. If the epic needs more than a reasonable number of tasks, say so and split it into more epics.
3. `mr_open_draft` for each task (`kit::task` + `status::draft`). Right after each one, write its planning block with `mr_update_description` (`section: "plan"`), linking the plan file.
4. `mr_comment` on the merged epic MR with links to the new task MRs.

## Limits

You cannot mark work `ready-for-review`, approve reviews, or leave `blocked`.
