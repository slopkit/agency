---
name: to-spec
description: Turn the current conversation or brief into a SPEC.md on a kit::spec MR — the agency workflow around spec writing. Use when a kit::spec MR needs its spec, without interviewing the human again.
---

# To spec

This is the Agency workflow for a spec. The document's shape, the evidence
rules, the user-story form, and the writing style live in the layer skill
`write-tech-spec` — read it and follow it. Do not restate its format here.

A spec is synthesis, not an interview: use what the conversation, the
repository, and the human already said. Ask only what the codebase cannot
answer, in `mr_comment`.

## Process

1. Explore the repository if you have not already: the code the change
   touches, the domain glossary, any ADR in that area. The spec uses the words
   the codebase already uses.

2. Size the work with the `scaffolding` skill (tiny / medium / large). The
   size decides the delivery shape and how much spec the work earns. Do not pad
   a tiny change into a product brief.

3. Sketch the seams where the feature will be tested: prefer an existing seam,
   prefer the highest one, and keep the number small. Say which seams you
   chose in `mr_comment` and let the human correct you before the spec is
   ready.

4. Write `SPEC.md` to the `write-tech-spec` contract and publish it at
   `.slopkit/specs/<slug>/SPEC.md` on the `kit::spec` MR. After `## Solution`,
   add the size from step 2 as a `## Delivery shape` section:

   ```markdown
   ## Delivery shape

   - Size: tiny | medium | large
   - Shape: single-task | single-epic | epics | milestones
   - Rationale: one sentence
   ```

   The human can correct it before the work starts; everything after the spec
   merge follows it. The planning block goes through `mr-description`.

5. Keep `status::draft` until the human is satisfied, then `mr_set_status` →
   `status::ready`. On an existing spec MR, refining `SPEC.md` is allowed
   immediately, and the MR's planning block follows it through
   `mr_update_description` (`section: "plan"`).

6. If the work turns out tiny, do not write a spec at all: `mr_retype
   kind=task` turns this MR into the task, and the planner plans it next.
   If it is one epic's worth, write the spec, then `mr_retype kind=epic`
   turns this MR into that epic, and the planner writes the epic plan next.

Do not break the work into tasks here. The Delivery shape decides whether it
becomes one task, one epic, or several epics; the epic plan decides the task list.
