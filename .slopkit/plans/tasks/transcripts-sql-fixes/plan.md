---
title: Fix session_transcripts excerpt types and \u0000 encoding guard
status: "status::draft"
kind: task
parent: transcripts-sql-robustness
spec: steward-memory-and-evidence-tools
source_mr_iid: 31
split_from_mr_iid: 31
---
**What to build:** Fix both `session_transcripts` SQL failures in `src/tools/session-transcripts.ts` so `includeExcerpts: true` returns rows and aggregates over a `\u0000`-bearing window return normally.

**Blocked by:** None.

**Source:** epic `.slopkit/plans/epics/transcripts-sql-robustness/plan.md` (MR !31); SPEC `.slopkit/specs/steward-memory-and-evidence-tools/SPEC.md` Items 2 and 3 (MR !29).

## Problem

- `EXCERPTS_SQL` builds the body with `coalesce(r->>'delta', r->>'content', r->'output'::text)`. The `->>` arms are `text`; the last arm is `jsonb`, so Postgres raises `COALESCE types text and jsonb cannot be matched` every time.
- `AGG_SQL` casts every batch with `b.data::jsonb`. A batch containing a literal `\u0000` escape raises `unsupported Unicode escape sequence` and poisons the whole aggregate.
- `EXCERPTS_SQL` casts with `b.data::jsonb` too, once per session in `collectTranscriptSummary`'s `includeExcerpts` loop. A `\u0000` batch inside a session still fails that session's excerpt query.

## Approach

One file, two SQL constants, both `src/tools/session-transcripts.ts`.

**Excerpts (`EXCERPTS_SQL`).** Make all three coalesce arms `text`:

```sql
coalesce(r->>'delta', r->>'content', r->>'output') AS body
```

**Encoding guard (`AGG_SQL` and `EXCERPTS_SQL`).** Drop only the offending batches at the join instead of casting them:

- `AGG_SQL`: `LEFT JOIN flue_conversation_stream_batches b ON b.path = s.path AND b.data NOT LIKE '%\\u0000%'`. A session whose every batch is poisoned aggregates to zero via the existing `coalesce(b.data::jsonb, '[]'::jsonb)`, not an error.
- `EXCERPTS_SQL`: add `AND b.data NOT LIKE '%\\u0000%'` to its `WHERE`, keeping `LIMIT 40` and ordering unchanged.

The SQL lives in a TS template string; the source needs `\\u0000` to emit the two-character escape Postgres `LIKE` matches against the raw `text` column. A test asserts the emitted SQL contains it.

## Acceptance

- [ ] `includeExcerpts: true` no longer raises `COALESCE types text and jsonb cannot be matched`; every coalesce arm in `EXCERPTS_SQL` uses `->>`.
- [ ] Aggregates over a window containing a `\u0000`-bearing batch return normally, still counting the session's other batches.
- [ ] The same guard is in `EXCERPTS_SQL` so a `\u0000` batch does not break the per-session excerpt query.
- [ ] A session with no `\u0000` batches still returns clean rows (no happy-path regression).
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Tests

In `src/tools/session-transcripts.test.ts`, following the existing capture-the-SQL-string pattern (no live DB):

- every `coalesce(` arm in `EXCERPTS_SQL` uses `->>`, and the constant does not contain `'output'::text`;
- `AGG_SQL` and `EXCERPTS_SQL` both contain the `\u0000` guard;
- `AGG_SQL` over a `\u0000`-bearing window still returns the session's other batches.

## Out of scope

- New tool, table, or secret.
- Steward dispatch retry.
- Reformatting surrounding SQL or the `collectTranscriptSummary` flow.

## Files

- `src/tools/session-transcripts.ts` — `EXCERPTS_SQL`, `AGG_SQL`.
- `src/tools/session-transcripts.test.ts` — assertions for both invariants.
