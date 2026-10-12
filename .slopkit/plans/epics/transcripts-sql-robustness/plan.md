---
title: Make session_transcripts survive real ledger data
status: "status::draft"
kind: epic
spec: steward-memory-and-evidence-tools
source_mr_iid: 29
split_from_mr_iid: 29
---
**What to build:** `session_transcripts` returns rows for `includeExcerpts: true`, and returns aggregates for a window that contains a `\u0000`-bearing batch. The steward keeps its evidence channel.

**Blocked by:** None.

**Source:** `.slopkit/specs/steward-memory-and-evidence-tools/SPEC.md`, Items 2 and 3 (MR !29).

## Delivery shape

- Size: medium
- Shape: epic + tasks (at most 3 when this MR merges)
- Rationale: one coherent ship in one file — both failures are `EXCERPTS_SQL` / `AGG_SQL` type and encoding bugs — that tests on its own.

## Problem

- `EXCERPTS_SQL` builds the body with `coalesce(r->>'delta', r->>'content', r->'output'::text)`. The `->>` arms are `text`; the last arm is `jsonb`, so Postgres raises `COALESCE types text and jsonb cannot be matched` every time.
- `AGG_SQL` casts every batch with `b.data::jsonb`. A batch containing a literal `\u0000` escape raises `unsupported Unicode escape sequence` and poisons the whole aggregate, not just that batch.

## Suggested tasks (scaffolder: follow this, do not fan out)

1. **Excerpts.** Use `->>` for every coalesce arm in `EXCERPTS_SQL`, and add a test asserting every arm uses `->>` (the suite has no live DB).
2. **Aggregates.** Skip only the offending batches at the join in `AGG_SQL` (`b.data NOT LIKE '%\\u0000%'`) so a session's other batches still aggregate, and test that a `\u0000`-bearing session does not fail the aggregate.

Same file, same tool — collapse to one task if the two edits cannot ship apart.

## Out of scope

- Any new tool, table, or secret.
- Steward dispatch retry (spec's out-of-scope).

## Files (starting points)

- `src/tools/session-transcripts.ts` — `EXCERPTS_SQL`, `AGG_SQL`.
- `src/tools/session-transcripts.test.ts` — assertions for both.

## Acceptance

- [ ] `includeExcerpts: true` returns rows instead of raising `COALESCE types text and jsonb cannot be matched`, and a test asserts every coalesce arm uses `->>`.
- [ ] Aggregates for a window containing a `\u0000`-bearing batch return normally, instead of raising `unsupported Unicode escape sequence`.
- [ ] A session with no `\u0000` batches still returns clean rows.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Verify

- Unit tests for both SQL invariants (arm types, `\u0000` skip).
- Reproduce against the runtime ledger if the role has access; the excerpt query is the steward's only evidence channel, so confirm rows come back.
