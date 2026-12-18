---
name: mr-description
description: The Agency merge request description — the kit:plan and kit:execution blocks, who writes each, and how mr_update_description replaces them. Use when writing or checking the description of a kit::spec, kit::epic, or kit::task MR.
---

# MR description

The sections, the prose, and the evidence rules live in the layer skill
`write-tech-pr-description` — read it and follow it. This skill is the Agency
shape around it: two blocks, two owners, one tool.

## Two blocks

An Agency merge request carries two blocks. The planning block is written
while the plan is written, by the agent that owns the artifact. The execution
block is written by the developer, after the code exists. Markers keep them
apart:

```markdown
<!-- kit:plan -->
**Outcome:** one sentence naming what is true after this lands.

Plan: [plan.md](https://gitlab.example/-/blob/<branch>/.slopkit/plans/tasks/<slug>/plan.md)
Spec: !130, item 2                                    (only when true)

## Problem
## What changes
## Acceptance criteria
## Not in this MR                                      (only when a reviewer would ask)
<!-- /kit:plan -->

<!-- kit:execution -->
## What was built
## Proof
<!-- /kit:execution -->
```

- **Plan** links the plan file under `.slopkit/plans/` on the MR branch, so the
  reviewer reads it without searching. Link the spec MR and item only when
  they exist.
- The acceptance criteria are the plan's, shortened. They are not a second
  list invented for the description.
- **What was built** carries every deviation from the plan with its reason.
  Never rewrite the planning block to match the shipped result: it is the
  record of what was agreed, and a reader compares the two.
- A `kit::spec` or `kit::epic` MR keeps an empty execution block. Nothing
  implements it, so there is nothing to report.

## Writing a block

Write the description with `mr_update_description`: `section: "plan"` while
planning, `section: "execution"` after implementation. The tool replaces only
its own block, so a human's edit and the other block survive. Never rewrite the
whole body by hand, and never narrate labels, status transitions, CI retries,
or which agent opened the MR.

## Examples

A task MR, complete:

```markdown
The steward-page guard says how long it waited

<!-- kit:plan -->
**Outcome:** a missing page and a first-attempt success both report elapsed
seconds, so a page written by an earlier run no longer reads like one written
by this one.

Plan: [plan.md](https://gitlab.techtailors.net/slopkit/agency/-/blob/plan/steward-page-guard/plan.md)

## Problem

`scripts/assert-steward-page.ts` prints `steward page present: <path>` or a
`MISSING` line. Neither carries a wall clock, so a job log cannot say whether
the page was written in this run or a previous one.

## What changes

- The success line names the attempt count and the elapsed seconds.
- The `MISSING` line ends with the same suffix, so the two are comparable.
- Exit codes, budget, and attempt arithmetic stay as they are.

## Acceptance criteria

- A first-attempt success reads `after 1 attempt(s) (0s)`.
- A page written on the fourth attempt reads the elapsed seconds.
- A missing page ends with the same suffix as the success line.

## Not in this MR

The fetch and the retry policy.
<!-- /kit:plan -->

<!-- kit:execution -->
## What was built

One `started` timestamp before the loop and one suffix formatter used by both
branches. The attempt counter stays in the success line only, because the
`MISSING` line already prints it.

Deviation: the plan said the `MISSING` line gains only seconds. It also needed
the attempt count to keep the two lines comparable, so both share the suffix.

## Proof

- `node --test scripts/assert-steward-page.test.ts` — 9 passed, including the
  four existing assertions with the new expected strings.
- Job log `16599`: `steward page present: … after 3 attempt(s) (6s)`.
<!-- /kit:execution -->
```

A spec MR, execution block present but empty:

```markdown
<!-- kit:plan -->
**Outcome:** the relay console shows one spec's epics and tasks as a single
execution.

Spec: [SPEC.md](https://gitlab.techtailors.net/slopkit/agency/-/blob/spec/relay-console/SPEC.md)

## Problem

An operator reads four projects to learn whether one spec is moving.
<!-- /kit:plan -->

<!-- kit:execution -->
<!-- /kit:execution -->
```

Never write this:

```markdown
Opened by SlopKit scaffolder.

Plan: `.slopkit/plans/tasks/x/plan.md`

## Changes

1. Edit `src/errors.ts` line 31.
2. Add a test in `scripts/x.test.ts`.
3. Run `npm test`.
```

It has no problem, no outcome, no reviewable behaviour, and no evidence.
