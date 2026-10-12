---
title: "task: steward reads latest daily entry and appends an index link"
status: "status::draft"
kind: task
parent: memory-path-round-trip
spec: steward-memory-and-evidence-tools
source_mr_iid: 30
split_from_mr_iid: 30
---
**What to build:** the steward's first probe reads the most recent `daily/*.md` that exists instead of a fixed `daily/<yesterday>.md`, and its daily entry appends a dated one-line link to `roles/steward/index.md`.

**Blocked by:** `memory-path-round-trip` (the skill's probe/list flow assumes the path contract round-trips).
**Parent epic:** `.slopkit/plans/epics/memory-path-round-trip/plan.md` (merged, MR !30).
**Source:** `.slopkit/specs/steward-memory-and-evidence-tools/SPEC.md`, Item 4.

## Problem

The steward's start step reads `daily/<yesterday>.md`, a day that often has no entry, and the role
index (`roles/steward/index.md`) is still empty, so there is no at-a-glance history.

## Approach

`src/skills/steward/SKILL.md`:

- Replace the fixed `daily/<yesterday>.md` probe with "the most recent `daily/*.md` from
  `memory_list`", and note the gap in the new entry when yesterday's entry is missing.
- Instruct the daily entry to append a dated one-line link to `role/index.md`.

## Out of scope

- Any change to `resolveMemoryPath` / the store — that is the sibling task.
- Backfilling historical `index.md` entries.

## Acceptance

- [ ] The skill reads the most recent `daily/*.md` that exists, and handles an empty `daily/`.
- [ ] The finish step appends a dated link line to `roles/steward/index.md`.
- [ ] `npm test` / `npm run lint` pass.

## Verify

- Dry-read the skill against a fixture `daily/` with and without yesterday's entry.
- Confirm the index append instruction names the exact scope (`role`) and path (`index.md`).
