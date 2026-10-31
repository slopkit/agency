---
title: Fix session_transcripts excerpt types and \u0000 encoding guard
status: "status::draft"
kind: task
parent: transcripts-sql-robustness
spec: steward-memory-and-evidence-tools
source_mr_iid: 31
split_from_mr_iid: 31
mr_iid: 32
---
**What to build:** Fix both `session_transcripts` SQL failures in `src/tools/session-transcripts.ts` so `includeExcerpts: true` returns rows and aggregates over a `\u0000`-bearing window return normally.

**Blocked by:** None.

**Source:** epic `.slopkit/plans/epics/transcripts-sql-robustness/plan.md` (MR !31); SPEC `.slopkit/specs/steward-memory-and-evidence-tools/SPEC.md` Items 2 and 3 (MR !29).

## Problem

- `EXCERPTS_SQL` builds the body with `coalesce(r->>'delta', r->>'content', r->'output'::text)`. The `->>` arms are `text`; the last arm is `jsonb`, so Postgres raises `COALESCE types text and jsonb cannot be matched` every time.
- `AGG_SQL` casts every batch with `b.data::jsonb`. A batch containing a literal `\u0000` escape raises `unsupported Unicode escape sequence` and poisons the whole aggregate.
- `EXCERPTS_SQL` casts with `b.data::jsonb` too, once per session in `collectTranscriptSummary`'s `includeExcerpts` loop. A `\u0000` batch inside a session still fails that session's excerpt query.

Sizing confirmed against the checkout: one file, two appended template-literal constants, one test file. 128 + 90 lines, no other module imports either SQL constant (`grep` for `EXCERPTS_SQL` / `includeExcerpts` hits only `src/tools/create-tools.ts:13`, `src/tools/session-transcripts.ts` and its test).

## Approach

One file, two SQL constants, both `src/tools/session-transcripts.ts`.

**Excerpts (`EXCERPTS_SQL`, current line 61).** Make all three coalesce arms `text`:

```sql
coalesce(r->>'delta', r->>'content', r->>'output') AS body
```

`r->>'output'` returns the same value the `jsonb` arm produced, still text, so behavior only moves from "always raises" to "returns rows".

**Encoding guard (`AGG_SQL`, current line 40; `EXCERPTS_SQL`).** Drop only the offending batches at the join instead of casting them:

- `AGG_SQL`: `LEFT JOIN flue_conversation_stream_batches b ON b.path = s.path AND b.data NOT LIKE '%\\u0000%'`. A session whose every batch is poisoned aggregates to zero via the existing `coalesce(b.data::jsonb, '[]'::jsonb)` — the `LEFT` join keeps the session row — not an error.
- `EXCERPTS_SQL`: add `AND b.data NOT LIKE '%\\u0000%'` to its `WHERE`, keeping `LIMIT 40` and `ORDER BY b.seq DESC` unchanged.

**Escaping, measured.** The SQL is a TS template literal. Verified in this checkout on Node 26 `--experimental-strip-types`, printing the build-time value:

| source text | value seen by Postgres |
|---|---|
| `NOT LIKE '%\u0000%'` (one backslash) | `NOT LIKE '%` + NUL + `%'` — matches nothing |
| `NOT LIKE '%\\u0000%'` (two backslashes) | `NOT LIKE '%\u0000%'` — backslash + `u0000`, the escape as it sits in the `text` column |

So the source needs `\\u0000`; the plan keeps it and the test pins it.

## Changes

1. `src/tools/session-transcripts.ts` — `EXCERPTS_SQL`: third coalesce arm `r->'output'::text` → `r->>'output'`.
2. `src/tools/session-transcripts.ts` — `AGG_SQL`: append `AND b.data NOT LIKE '%\\u0000%'` to the batch `LEFT JOIN`'s `ON`.
3. `src/tools/session-transcripts.ts` — `EXCERPTS_SQL`: append `AND b.data NOT LIKE '%\\u0000%'` to its `WHERE`.
4. `src/tools/session-transcripts.test.ts` — the assertions below.

No signature, return-shape, or `collectTranscriptSummary` change. The `.slice(0, 500)` callsite already treats `body` as text, so `->>'output'` needs no caller edit.

## Tests

Add to `src/tools/session-transcripts.test.ts`, following the existing capture-the-SQL-string pattern (no live DB in the suite; baseline `node node_modules/vitest/vitest.mjs run src/tools/session-transcripts.test.ts` is 7 passed). Capture both constants the way the `counts a fanned-out batch once via DISTINCT` case already does — from the `calls` array of a fake `query`, keyed on `flue_conversation_streams` (aggregate) and `flue_conversation_stream_batches` (excerpts), with `includeExcerpts: true` so the excerpt query actually runs:

- `EXCERPTS_SQL`: every `coalesce(` arm uses `->>` — assert `excerptsSql.contains("'output'::text")` is false and `excerptsSql.contains("r->>'output'")` is true;
- `AGG_SQL` and `EXCERPTS_SQL` each contain the literal `\\u0000` guard (assert against `"%\\\\u0000%"` in the TS source);
- `includeExcerpts: true` threads excerpt rows onto `sessions[*].excerpts` (`type: body`) — first coverage of that branch in the suite;
- `AGG_SQL` over a `\u0000`-bearing window still returns the session's other batches: fake the rows as "skip batches whose `data` contains `\u0000`", so the case fails if the guard text is dropped.
- happy path: a `\u0000`-free window returns the same rows as today.

## Acceptance

- [ ] `includeExcerpts: true` no longer raises `COALESCE types text and jsonb cannot be matched`; every coalesce arm in `EXCERPTS_SQL` uses `->>`, pinned by a test.
- [ ] Aggregates over a window containing a `\u0000`-bearing batch return normally, still counting the session's other batches; pinned by a test.
- [ ] The same guard is in `EXCERPTS_SQL` so a `\u0000` batch does not break the per-session excerpt query; pinned by a test.
- [ ] A session with no `\u0000` batches still returns clean rows (no happy-path regression).
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Risks

`LIKE` escaping. The guard only works with the doubled backslash. A single-backslash literal reads fine in review and matches nothing, so the test that asserts the emitted string carries `\u0000` is required, not optional.

Over-skipping. `NOT LIKE '%\u0000%'` also drops batches whose text merely quotes the escape, including this tool's own output. That trade is intended: excerpts and counts are evidence aids, and one dropped batch beats a failed query. Say so in the MR body instead of parsing JSON in SQL.

Cross-lane overlap. MR !12's split task `steward-evidence-and-wiki-rights` also edits `src/tools/session-transcripts.ts` (its `SUBMISSIONS_SQL` epoch-ms window). That code is already on `main`, so this task only touches `AGG_SQL` / `EXCERPTS_SQL` — no merge conflict expected. Keep it that way; do not refactor `SUBMISSIONS_SQL` or `collectTranscriptSummary`.

## Verify

- Unit tests for both invariants (arm types, guard in both constants) then the full suite, types and lint.
- If a session has ledger access, reproduce over the real ledger: `includeExcerpts: true` returns rows, and a window seeded with a `\u0000` batch returns aggregates. The excerpt query is the steward's only evidence channel, so confirm rows, not just absence of error.

## Out of scope

- New tool, table, or secret.
- Steward dispatch retry.
- Reformatting surrounding SQL or the `collectTranscriptSummary` flow.

## Files

- `src/tools/session-transcripts.ts` — `EXCERPTS_SQL`, `AGG_SQL`.
- `src/tools/session-transcripts.test.ts` — assertions for both invariants.
