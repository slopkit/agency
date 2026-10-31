---
title: Steward evidence query reads the BIGINT Flue schema and the wiki write path works
status: "status::draft"
kind: task
parent: agent-lane-plumbing
spec: steward-lane-plumbing
source_mr_iid: 12
split_from_mr_iid: 12
mr_iid: 22
---
Parent epic: `agent-lane-plumbing` (MR !12). SPEC: `.slopkit/specs/steward-lane-plumbing/SPEC.md`, Items 3 and 5.

**Outcome:** the steward can read its own per-session evidence from the Flue ledger and push its daily page to `slopkit/kit-memory`.

**Files:** `src/tools/session-transcripts.ts` and its test, `scripts/ensure-agent-identities.ts` and its test, `src/memory/repo.ts` (fallback only).

## 1. Ledger SQL

`SUBMISSIONS_SQL` (`src/tools/session-transcripts.ts:54`) compares the submissions ledger to a timestamp; the columns are epoch milliseconds in the installed Flue schema, which is why the tool reports `operator does not exist: bigint >= timestamp with time zone`:

```sql
WHERE coalesce(settled_at, accepted_at) >= (extract(epoch from now()) * 1000)::bigint
                                          - $1::bigint * 86400000
```

`$1` arrives as `String(opts.sinceDays)` (`:87`), which casts to `bigint` fine.

## 2. Summary read

`const at = row.last_at == null ? 0 : Number(row.last_at);` (`:92`), dropping the `new Date(String(...))` wrap that yields `NaN` for epoch-ms input.

## 3. Tests

`src/tools/session-transcripts.test.ts` fakes `last_at` as ISO strings (`:74`, `:113`), so the ms path is never exercised. Convert both fixtures to epoch ms (`Date.parse(...)` of the same instants) and keep the order/window assertions; add a case that mixes a null `last_at` with real values, and one assertion that `SUBMISSIONS_SQL` no longer contains `now() - (`.

## 4. Wiki rights

`accessForRole` (`scripts/ensure-agent-identities.ts:31`) gives the steward `"slopkit/kit-memory": 30`; make it `MAINTAINER` (`40`) and update the record in `scripts/ensure-agent-identities.test.ts:11`. The steward stays group Reporter everywhere else, so nothing else widens.

## 5. Fallback only — do not build unless asked

If the Developer or Reviewer judges the Developer level deliberate, the alternative is `src/memory/repo.ts`: on a protected-branch rejection from `git push origin HEAD:${branch}` (`commitAndPush`, `:124`), push `HEAD:refs/heads/kit-memory/<role>/<ts>` and open an MR, and say so in the tool output. Prefer the identity change; the fallback doubles the wiki write path.

## Acceptance

- `session_transcripts` returns rows against the installed BIGINT Flue schema, in time order and inside the requested window, with a fixture that uses epoch ms.
- The steward's `slopkit/kit-memory` level is `MAINTAINER` and pinned by a test.
- The MR body states that `kit:ensure-identities` (`.gitlab-ci.yml:297`, runs `scripts/ensure-agent-identities.ts`) is rerun manually on the default branch after merge — the change has no effect until then.
- `npm run check:types`, `npm test`, `npm run lint` pass.

## Merge note

`kit:ensure-identities` is manual and default-branch-only, so the steward keeps Developer on
`slopkit/kit-memory` until someone runs that job after this merges. Nothing else about the
steward's membership changes.

## Risks

- Flue column types were read from the steward's evidence, not asserted here: confirm `accepted_at` / `settled_at` are `BIGINT` against the installed `@flue/postgres` schema before writing the SQL, and keep the regression assertion (3) so a schema change is caught.
