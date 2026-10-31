---
title: Make the kit-memory path contract round-trip in both scopes
status: "status::draft"
kind: epic
spec: steward-memory-and-evidence-tools
source_mr_iid: 29
split_from_mr_iid: 29
mr_iid: 30
---
**What to build:** `memory_read` succeeds for every path `memory_list` and `memory_search` return, in `role` and `shared` scopes. The steward's first probe reads the most recent `daily/*.md` that exists, and its daily entry appends a dated link to `roles/steward/index.md`.

**Blocked by:** None.

**Source:** `.slopkit/specs/steward-memory-and-evidence-tools/SPEC.md`, Items 1 and 4 (MR !29).

## Delivery shape

- Size: medium
- Shape: epic + tasks (at most 3 when this MR merges)
- Rationale: one coherent ship — the path contract and the steward prompt that relies on it — across `src/memory/` and one skill file.

## Problem

`memory_list` / `memory_search` walk from the repo root and return repo-rooted paths (`roles/steward/daily/2026-10-04.md`, `shared/index.md`). `memory_read` / `memory_write` treat `path` as scope-relative and prepend the scope root again, so read-after-list yields `.kit-memory/roles/steward/roles/steward/...` and `ENOENT`. Reproduced in six roles.

## Suggested tasks (scaffolder: follow this, do not fan out)

1. **Path contract.** Let `resolveMemoryPath` (`src/memory/paths.ts`) accept a path that already carries the scope root (`roles/<role>/x.md`, `shared/x.md`) as well as scope-relative `x.md`, and keep the escape/`..` checks. Add a round-trip test asserting every path `memoryList` returns is readable by `memoryRead`, for `role` and `shared`.
2. **Steward prompt.** In `src/skills/steward/SKILL.md`, replace the fixed `daily/<yesterday>.md` probe with "the most recent `daily/*.md` from `memory_list`", note the gap in the new entry, and instruct the daily entry to append a dated one-line link to `role/index.md`.

If the Developer or Reviewer judges the prompt edit inseparable from the contract change, collapse to one task.

## Out of scope

- Changing `memory_list` / `memory_search` to emit scope-relative paths — that is the alternative in the spec's open questions, pending a human call.
- Any new tool or secret.

## Files (starting points)

- `src/memory/paths.ts`, `src/memory/paths.test.ts` — `resolveMemoryPath`.
- `src/memory/store.ts`, `src/memory/store.test.ts` — `listMarkdown`, the round-trip assertion.
- `src/skills/steward/SKILL.md` — first probe and index append.

## Acceptance

- [ ] `memory_read` succeeds for every path `memory_list` returns, in `role` and `shared` scopes, asserted by a round-trip test.
- [ ] Path escape / `..` inputs are still rejected.
- [ ] The steward skill reads the most recent `daily/*.md` that exists, and the daily entry appends a dated link to `roles/steward/index.md`.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Verify

- Unit tests for `resolveMemoryPath` (both forms, escape cases) and the list→read round-trip.
- Manual check of one real `memory_list` output against `memory_read`.
