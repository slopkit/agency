---
title: Make session_transcripts survive real ledger data
status: "status::draft"
kind: epic
spec: steward-memory-and-evidence-tools
source_mr_iid: 29
split_from_mr_iid: 29
mr_iid: 31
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
- `EXCERPTS_SQL` casts with `b.data::jsonb` too, and it runs once **per session** (`collectTranscriptSummary`, the `includeExcerpts` loop). So even after Item 2 lands, a `\u0000` batch inside the same session still fails that session's excerpt query. The spec only fixed `AGG_SQL`; both queries need the same defensive skip to make excerpts actually reliable.

## Approach

One file, two SQL constants, both `src/tools/session-transcripts.ts`.

**Excerpts (`EXCERPTS_SQL`).** Make all three coalesce arms `text`:

```sql
coalesce(r->>'delta', r->>'content', r->>'output') AS body
```

`r->>'output'` yields the JSON as text with the same content the `jsonb` arm returned, so behavior only changes from "always raises" to "returns rows".

**Encoding guard (`AGG_SQL` and `EXCERPTS_SQL`).** Drop only the offending batches at the join instead of casting them, so a session's other batches still count:

- `AGG_SQL`: `LEFT JOIN flue_conversation_stream_batches b ON b.path = s.path AND b.data NOT LIKE '%\\u0000%'`. A session whose every batch is poisoned then aggregates to zero (via the existing `coalesce(b.data::jsonb, '[]'::jsonb)`), not an error.
- `EXCERPTS_SQL`: add `AND b.data NOT LIKE '%\\u0000%'` to its `WHERE`. Keep `LIMIT 40` and the ordering unchanged.

The SQL literal in TypeScript is a template string; `\\u0000` in the source produces the two-character escape `\u0000` (backslash + `u0000`) that Postgres `LIKE` matches against the raw `text` column. Assert the emitted SQL contains `\\u0000` in a test so the escaping cannot silently regress.

## Tasks (one task — collapse; two edits, one file, one test file)

The two fixes ship together; there is no clean split. As one task:

1. **Excerpts type fix.** All three `EXCERPTS_SQL` coalesce arms use `->>` (`r->>'output'`, not `r->'output'::text`).
2. **Encoding skip.** Add `b.data NOT LIKE '%\\u0000%'` to `AGG_SQL`'s batch join and to `EXCERPTS_SQL`'s `WHERE`.
3. **Tests.** In `src/tools/session-transcripts.test.ts`, following the existing pattern of capturing the SQL string and asserting on it (the suite has no live DB):
   - every `coalesce(` arm in `EXCERPTS_SQL` uses `->>`, and the constant does not contain `'output'::text`;
   - `AGG_SQL` and `EXCERPTS_SQL` both contain the `\\u0000` guard;
   - `AGG_SQL` run over a `\u0000`-bearing window still returns the session's other batches (fake the query rows against the guard on SQL text).

## Out of scope

- Any new tool, table, or secret.
- Steward dispatch retry (spec's out-of-scope).
- Reformatting the surrounding SQL or the `collectTranscriptSummary` flow.

## Files

- `src/tools/session-transcripts.ts` — `EXCERPTS_SQL`, `AGG_SQL`.
- `src/tools/session-transcripts.test.ts` — new assertions for both.

## Acceptance

- [ ] `includeExcerpts: true` no longer raises `COALESCE types text and jsonb cannot be matched`; every coalesce arm in `EXCERPTS_SQL` uses `->>`, and a test pins that.
- [ ] Aggregates over a window containing a `\u0000`-bearing batch return normally; a test pins the guard in `AGG_SQL`.
- [ ] The same guard is present in `EXCERPTS_SQL`, so a `\u0000` batch does not break the per-session excerpt query either; a test pins it.
- [ ] A session with no `\u0000` batches still returns clean rows (no regression on the happy path).
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Risks

`LIKE` escaping. The guard only works if the emitted SQL carries a literal backslash-`u0000`. A single-backslash template literal looks right in review but matches nothing, so the test that asserts the emitted string is required.

Over-skipping. `NOT LIKE '%\u0000%'` also drops batches whose text merely quotes the escape, including this tool's own output. That trade is fine. Excerpts and counts are evidence aids, and one dropped batch beats a failed query. Say so in the PR description instead of parsing JSON in SQL.

`->>'output'` returns the JSON value as text. The `.slice(0, 500)` in `collectTranscriptSummary` already treats `body` as text, so no call site changes.

## Verify

- Unit tests for both SQL invariants: arm types (`->>`) and the `\\u0000` guard in both constants.
- If the steward session has ledger access, reproduce over the real ledger: `includeExcerpts: true` returns rows; a window seeded with a `\u0000` batch returns aggregates. The excerpt query is the steward's only evidence channel, so confirm rows, not just absence of error.
