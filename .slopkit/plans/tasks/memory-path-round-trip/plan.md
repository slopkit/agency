---
title: "task: make memory paths round-trip in both scopes"
status: "status::draft"
kind: task
parent: memory-path-round-trip
spec: steward-memory-and-evidence-tools
source_mr_iid: 30
split_from_mr_iid: 30
---
**What to build:** `memory_read` succeeds for every path `memory_list` and `memory_search` return, in `role` and `shared` scopes. Let `resolveMemoryPath` accept a path that already carries the scope root (`roles/<role>/x.md`, `shared/x.md`) as well as the scope-relative `x.md`, while keeping the escape/`..` rejection. Add a round-trip test asserting every path `memoryList` returns is readable by `memoryRead`, for `role` and `shared`.

**Parent epic:** `.slopkit/plans/epics/memory-path-round-trip/plan.md` (merged, MR !30).
**Source:** `.slopkit/specs/steward-memory-and-evidence-tools/SPEC.md`, Item 1.

## Problem

`memory_list` / `memory_search` walk from the repo root and return repo-rooted paths
(`roles/steward/daily/2026-10-04.md`, `shared/index.md`). `memory_read` / `memory_write` treat
`path` as scope-relative and prepend the scope root again, so read-after-list yields
`.kit-memory/roles/steward/roles/steward/...` and `ENOENT`. Reproduced in six roles.

## Approach

- `src/memory/paths.ts` — `resolveMemoryPath` accepts both the repo-rooted form and the
  scope-relative form; keep the leading-slash and `..` checks and the scope-escape guard.
- `src/memory/store.ts` / `src/memory/store.test.ts` — round-trip test: for each scope, across a
  non-empty tree, every path `memoryList` returns is readable by `memoryRead`.
- Add `resolveMemoryPath` cases for both forms and the escape cases in `src/memory/paths.test.ts`.

## Out of scope

- Changing what `memory_list` / `memory_search` emit — that is the spec's open question, pending a
  human call.
- The steward prompt / skill edits — those are the sibling task.

## Acceptance

- [ ] `memory_read` succeeds for every path `memory_list` returns, in `role` and `shared`, asserted by a round-trip test.
- [ ] Path escape / `..` / absolute inputs are still rejected.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Verify

- Unit tests for both accepted forms and the escape cases.
- Manual check of one real `memory_list` output fed straight into `memory_read`.
