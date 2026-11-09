---
name: to-tickets
description: Break a spec, plan, or the current conversation into tracer-bullet tickets with blocking edges, and publish them as plan files plus draft MRs. Use for the agency split, not for writing a single plan.
---

# To tickets

This is the Agency workflow for splitting work into tickets. The plan's
contents, acceptance criteria, proof, and writing style live in the layer
skills `write-tech-epic-plan` and `write-tech-task-plan` — read the one that
matches the artifact and follow it. Do not restate its sections or its rules
here.

Publish through the SlopKit tools into `.slopkit/plans/` and draft epic/task
MRs (`spec_split_to_plans`, `mr_open_draft`) — never `.scratch/`, never a
parallel issue tracker.

## Process

1. Work from what is already in context. If the human passed a reference — a
   spec path, an epic plan, an MR — read it and its notes first.

2. Right-size with the `scaffolding` skill before slicing:
   - **Tiny** → one `kit::task`; related edits for the same change stay in it.
   - **Medium** → one epic from spec-split; tasks only when that epic merges.
   - **Large** → epics from spec-split; tasks per epic on epic-split.

   There is no fixed task count. One task per independently reviewable
   end-to-end behaviour; if that does not fit one epic, the answer is more
   epics, not more tasks in this one. Never a tests-only, docs-only,
   wiring-only, or verify-already-done ticket.

3. Cut vertical slices, not layers:

   - Each slice cuts a narrow but complete path through the layers the
     behaviour needs, and is demoable or verifiable on its own.
   - Each slice fits a fresh context window.
   - Prefactoring that makes the change easy is done first, as its own ticket.
   - For tiny work, the whole change is one ticket — do not slice by file or
     by polish concern.

4. Give each ticket its **blocking edges** — the tickets that must complete
   before it starts. A ticket with no blocker can start immediately.

   **Wide refactors are the exception to vertical slicing.** One mechanical
   change whose blast radius fans across the codebase — a column rename, a
   shared symbol retype — cannot land green as a slice. Sequence it as
   expand–contract: add the new form beside the old; migrate call sites in
   batches sized by blast radius, each blocked by the expand and green because
   the old form still exists; delete the old form in a ticket blocked by every
   batch. When the batches cannot stay green alone, let them share an
   integration branch that all block a final integrate-and-verify ticket.

5. Quiz the human in `mr_comment` before publishing — skip it for a single
   tiny ticket unless they asked:

   - Does the granularity feel right? Too fine is worse than too coarse.
   - Is every blocking edge real, and does each ticket depend only on tickets
     that genuinely gate it?
   - Should any tickets merge or split?

   Iterate until they approve; the conversation can span CI runs.

6. Publish the approved breakdown:
   - **Spec split** (`mode=split`): epic plans (+ optional milestones), or one
     tiny task — never epic and tasks together.
   - **Epic split** (`mode=epic-split`): task plans under the merged epic only.

   Call `spec_split_to_plans` with the plan bodies written to the layer skill
   for their kind, then `mr_open_draft` per item. Right after each draft,
   write its planning block with `mr_update_description` (`section: "plan"`)
   and link the plan file.

7. Work the **frontier**: any ticket whose blockers are done. For a linear
   chain that is top to bottom.

Do not close or modify a parent issue. Do not open an epic that will only ever
have one child task — collapse it to a task at spec-split.
