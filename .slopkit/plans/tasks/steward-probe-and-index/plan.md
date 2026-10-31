---
title: "task: steward reads latest daily entry and appends an index link"
status: "status::draft"
kind: task
parent: memory-path-round-trip
spec: steward-memory-and-evidence-tools
source_mr_iid: 30
split_from_mr_iid: 30
mr_iid: 33
---
**What to build:** the steward's first probe reads the most recent `daily/*.md` that exists instead of a fixed `daily/<yesterday>.md`, and its daily entry appends a dated one-line link to `roles/steward/index.md`.

**Blocked by:** `memory-path-round-trip` — do not start until that task merges. The probe calls
`memory_read` on a path that came out of `memory_list`, and today that read throws ENOENT (see
"Sequencing" below). This task is prompt-only; it depends on the contract fix, it does not repeat it.

**Parent epic:** `.slopkit/plans/epics/memory-path-round-trip/plan.md` (merged, MR !30).
**Source:** `.slopkit/specs/steward-memory-and-evidence-tools/SPEC.md`, Item 4.

## Problem

`src/skills/steward/SKILL.md` opens with `memory_read` scope `role`, path `daily/<yesterday>.md`.
Most days have no entry for yesterday (the real gap is 2026-10-04 → 2026-10-11), so the first
action of every run is a miss, and the run learns nothing from history. Separately,
`roles/steward/index.md` is still the two-line template, so there is no at-a-glance history.

Both are prompt problems. No tool, secret, or store change.

## Sequencing (why this is blocked)

`memory_list` returns repo-rooted paths (`roles/steward/daily/2026-10-04.md`), and `memory_read`
currently treats `path` as scope-relative, prepending the scope root again. So the exact call this
plan tells the steward to make — list `daily/`, read the top hit — fails today. The sibling task
`memory-path-round-trip` makes `resolveMemoryPath` accept a path that already carries the scope
root. Land this after it. Nothing here needs to change when that lands; the instruction just works.

## Approach

One file: `src/skills/steward/SKILL.md`. Two edits.

### 1. Start step — probe the newest daily entry

Replace the fixed yesterday path with a list-then-read. The list output is repo-rooted, so the
instruction must not re-prefix it and must not guess a date.

Wording to land:

> ## Start
> 1. List role memory: `memory_list` scope `role`, prefix `daily/`.
> 2. If there are entries, `memory_read` the newest `daily/YYYY-MM-DD.md` (compare the filename
>    dates; the list is sorted, so the last one is newest). Note anything still open from it.
> 3. If `daily/` is empty, say so and continue — do not invent a date.
> 4. If the newest entry is older than yesterday, record the gap (the date you last wrote vs.
>    today) in today's entry under "Open questions".

Do not name a concrete `daily/<yesterday>.md`; that is the bug.

### 2. Finish step — append a dated index line

The daily entry is written with `memory_write`, which overwrites. The index append is therefore a
read-modify-write: read `index.md` (scope `role`), append, write back. Keep the existing template
lines.

Wording to land:

> ## Finish
> 1. Write `daily/<YYYY-MM-DD>.md` via `memory_write` (scope `role`) with: what you reviewed,
>    findings, whether an MR was opened, and open questions.
> 2. Read `index.md` (scope `role`), then `memory_write` it back with one appended line under the
>    existing header:
>    `- [YYYY-MM-DD](daily/YYYY-MM-DD.md) — <one-clause summary>`
>    Keep the existing `# Role memory` header and the private-notes line. Append only; never
>    rewrite or reorder prior lines.

Naming the exact scope (`role`) and path (`index.md`) matters — `role/index.md` in the epic text
is the scope-root-relative spelling the tool resolves to `roles/steward/index.md`.

## Out of scope

- Any change to `resolveMemoryPath` / the store — that is the sibling task.
- Backfilling historical `index.md` entries, or rewriting the two-line template beyond appending.
- Any new tool, secret, or CI job.

## Files

- `src/skills/steward/SKILL.md` — Start step and Finish step only.

## Acceptance

- [ ] The Start step reads the most recent `daily/*.md` from `memory_list`, with no hardcoded
      `<yesterday>` path.
- [ ] The Start step handles an empty `daily/` (says so and continues, no invented date).
- [ ] The Start step records a multi-day gap in the new entry when the newest entry predates
      yesterday.
- [ ] The Finish step appends one dated link line to `roles/steward/index.md` (scope `role`,
      path `index.md`) via read-modify-write, preserving the header and prior lines.
- [ ] No other file changes; `npm run check:types`, `npm test`, `npm run lint` still pass (the diff
      is markdown-only, so these are a regression check, not real coverage).

## Verify

- Dry-read the skill against a fixture `daily/` with (a) yesterday present, (b) a 6-day gap, and
  (c) no entries at all — confirm the instruction picks the right entry or says the directory is
  empty.
- Confirm the index append instruction names the exact scope (`role`) and path (`index.md`) and
  reads before it writes.
- Confirm the sibling task has merged, so the list-then-read path actually resolves.
