---
name: mr-description
description: The Agency merge request description — the kit:plan and kit:execution blocks, who writes each, and how mr_update_description replaces them. Use when writing or checking the description of a kit::spec, kit::epic, or kit::task MR.
---

# MR description

The sections, the prose, and the evidence rules live in the layer skill
`write-tech-pr-description` — read it and follow it. This skill is the Agency
shape around it: two blocks, two owners, one tool. Where the two differ, this
skill wins.

## Who reads it

Someone deciding whether to open the plan, the diff, or neither. All of those
are one click away on the same page, so the description gives the point of the
change and sends the reader on. For each sentence ask where else the reader
would find it: when the answer is the plan file, the diff or the pipeline, link
it or leave it there.

## Two blocks

An Agency merge request carries two blocks. The planning block is written
while the plan is written, by the agent that owns the artifact. The execution
block is written by the developer, after the code exists. Markers keep them
apart:

```markdown
<!-- kit:plan -->
**Outcome:** <who> can now <do or rely on what>.

Plan: [plan.md](https://gitlab.example/-/blob/<branch>/.slopkit/plans/tasks/<slug>/plan.md)
Spec: <the plan's own reference>, item 2               (only when true)

## Problem
## What changes
## Not in this MR                                      (only when a reviewer would ask)
<!-- /kit:plan -->

<!-- kit:execution -->
## What was built

As planned, except:

- <what differs>, because <reason>.

## Not covered by tests

- <behaviour or check>: <what you saw when you tried it, or why you could not>.
<!-- /kit:execution -->
```

- **Plan** links the plan file under `.slopkit/plans/` on the MR branch, so the
  reviewer reads it without searching. Name the spec or epic with the reference
  the plan itself carries, a file link or an MR number, and leave the line out
  when the plan has none.
- **Outcome** is the plan's own outcome sentence, said to someone who has not
  read the code.
- **Problem** says who is hurt and how, in a few sentences. The evidence behind
  it (line numbers, counts, call paths) is in the plan.
- **What changes** names each behaviour that will differ, in the words of
  whoever notices it. For a refactor that is one bullet for the new shape and one
  saying behaviour stays the same.
- **Acceptance criteria** live in the plan file, their one home. Add the section
  here only when the MR has no plan or spec file to link.
- **What was built** opens with "As planned." or "As planned, except:". Those
  words stand for everything the plan already describes. After "except" comes one
  bullet per deviation with its reason.
- **Not covered by tests** tells the reviewer and the tester where to look
  harder: what you checked by hand and saw, and what you could not check at all.
  "Nothing" is a good answer. Tests that pass are on the pipeline, and the tester
  reports on the acceptance criteria, so this section replaces the `Proof`
  section `write-tech-pr-description` describes.
- Never rewrite the planning block to match the shipped result: it is the
  record of what was agreed, and a reader compares the two.
- A `kit::spec` or `kit::epic` MR keeps an empty execution block. Nothing
  implements it, so there is nothing to report.

## Writing a block

Write the description with `mr_update_description`: `section: "plan"` while
planning, `section: "execution"` after implementation. The tool replaces only
its own block, so a human's edit and the other block survive. Never rewrite the
whole body by hand, and never narrate labels, status transitions, CI retries,
or which agent opened the MR.

Then edit it once: go line by line and delete each line the reader already gets
from the plan, the diff or the pipeline. What survives is the block.

## Examples

A task MR for a refactor, complete:

```markdown
<!-- kit:plan -->
**Outcome:** a developer can now change how connection hooks are handled without
reading the hosted-tenant rules.

Plan: [plan.md](https://gitlab.techtailors.net/slopkit/agency/-/blob/plan/relay-router-connection-group/.slopkit/plans/tasks/relay-router-connection-group/plan.md)
Epic: [Give the relay router seams](https://gitlab.techtailors.net/slopkit/agency/-/blob/plan/relay-router-connection-group/.slopkit/plans/epics/relay-router-seams/plan.md), task 1 of 2

## Problem

`createRelayRouter` mixes connection hooks with hosted-tenant rules in one
395-line function, so a change to either means reading both. Its tests check
only the status code, so a changed reply header would go unnoticed.

## What changes

- Connection hooks move to their own handler under `relay/routes/`.
- Router tests now also check reply headers.
- Every route answers as it did before.

## Not in this MR

Splitting the hosted routes: task 2.
<!-- /kit:plan -->

<!-- kit:execution -->
## What was built

As planned, except:

- The token and handler caches got their own module,
  `relay/connection-handlers.ts`, because the hosted App route needs the same
  ones until task 2.

## Not covered by tests

- `tests/workflow.integration.ts` was not run: it needs a live runtime.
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
```

It has no problem, no outcome, no reviewable behaviour, and no evidence.
