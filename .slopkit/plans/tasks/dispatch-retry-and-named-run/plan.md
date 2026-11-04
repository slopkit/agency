---
title: "task: retry the daily dispatch, name the pipeline, describe the read"
status: "status::draft"
kind: task
spec: steward-daily-work-that-has-no-owner
source_mr_iid: 127
split_from_mr_iid: 127
mr_iid: 133
---
**What to build:** three small edits that make scheduled work either run or say why it did not, in files that already exist.

**Source:** `.slopkit/specs/steward-daily-work-that-has-no-owner/SPEC.md` (merged, MR !127).

## 1. Retry a supervisor read that answers badly

New `src/runtime/dispatch-retry.ts`:

- `RETRYABLE` set: `408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 524`, written in the house style of `relay/dispatch.ts:97` (`FAILED_STATUSES` / `isResumableStatus`).
- `isRetryableDispatchError(error)` — reads the error's numeric `status`.
- `withDispatchRetry(label, run, opts)` — defaults `attempts: 3` (1 call + 2 retries), injectable `sleep` and `log`; delays `[10_000, 30_000]`; logs `"<label>: attempt N/3 failed status=NNN; retrying in Ns"` before each sleep; rethrows anything non-retryable on the first attempt with no sleep.

**Verify the error shape first.** The evidence came from `@slopkit/runtime-client`, installed at `latest` and not in this repo. Check the installed package: if the status code lives only in the message (`RuntimeHttpError: GET session … failed: 522`) and not in a numeric field, the predicate must read the message too. Cover whichever shape is real in the test — not the one the spec guessed.

## 2. Wrap the calls made before a session is resolved

- `src/cli/steward-daily.ts`: `getByName` (:56), `list` (:66), and `delete` (:79) go through `withDispatchRetry("steward-daily", …)`.
- `src/cli/guardian-daily.ts`: `getByName` (:56) and `list` (:59) go the same way.
- Leave `prompt` and `create` unwrapped — the relay owns create-recovery for the MR lane, and a double-create in a nightly job is new behaviour, not a restoration. Leave `relay/dispatch.ts:1233` untouched as well (different latency budget, inside a webhook).
- Both roles in one commit: same night's evidence, same wrapper. A second MR for a copy of it is the fan-out this repo keeps paying for.

## 3. The job waits for its own proof

`.gitlab-ci.yml` `steward-review` `after_script` (:497-516): replace the single `curl` with a 12 × 15 s loop (3 minutes) before declaring the page missing. Keep the final `ERROR: MISSING $P (slopkit/kit-memory answered $CODE)` line verbatim — `scripts/assert-required-env.test.ts:366` fences on `after_script`, `roles/steward/daily/` and `kit-memory`, and all three stay.

## 4. The review names the run it read

- The `steward-review` job echoes `steward-daily pipeline=$CI_PIPELINE_ID scheduled_at=$CI_PIPELINE_CREATED_AT`.
- `buildDailyPrompt` (`src/cli/steward-daily.ts:37`) names the pipeline id and scheduled time and tells the session to read that run's `stalled-merges` and `cleanup` jobs first.

Two scheduled maintenance pipelines a day is the root cause and this item does not change that: it only makes the review say which one it read. If the 05:03 pipeline should not dispatch the steward or guardian at all, that is a one-line `rules:` change — ask, do not guess.

## 5. The tracker describes the read

- `StallIssueOpts` gains `scannedPages: number` and `read: number` (the numbers `scripts/report-stalled-merges.ts:240` already logs).
- `src/integration/stall-issue.ts`: `bodyFor` writes `<!-- read:4 pages:2 -->` beside the existing marker; the run comment gains `(read=4 pages=2)` after the count line.
- `stallDigest`'s key is unchanged — this is description context, not comparison input, so a day where only the read count moves stays `unchanged` and does not comment.

## Tests

- `src/runtime/dispatch-retry.test.ts`: 522 then 200 resolves on attempt 2 with one logged line; 401 throws on attempt 1 with no sleep; three 522s throw the third; the fake sleep records `[10_000, 30_000]`.
- `src/cli/steward-daily.test.ts`: the prompt names the pipeline id.
- `src/ci/steward-job.test.ts`: the `echo` line is present in the job block.
- `src/integration/stall-issue.test.ts`: a created issue's description carries the read line; an unchanged run keeps it; the key does not include it (same key, new read count → `action: "unchanged"`).

## Acceptance

- A supervisor read answering `522` is retried twice (10 s, 30 s) and the run then creates or prompts the session as it does today; a `401` fails on the first attempt with no sleep and no retry.
- `dispatchStewardDaily` and `dispatchGuardianDaily` route `getByName`, `list`, and `delete` through the wrapper; `prompt` and `create` are not wrapped.
- `steward-review` waits up to 3 minutes for today's page and still fails with `ERROR: MISSING $P (slopkit/kit-memory answered $CODE)` when the wait expires; `scripts/assert-required-env.test.ts` still passes.
- The daily steward prompt names the pipeline id and its scheduled time.
- The stalled-merge description and run comment both carry `read=` and `pages=`; the digest key does not, so a changed read count alone stays `unchanged`.
- `npm run check:types`, `npm run lint`, and `npm test` pass.

## Out of scope

The `[12]` integration wait, the `cleanup-projects` 403s, and anything else in the spec's evidence table. The `[12]` fix is `!126` item 5 and is already in review; re-filing it is the duplicate-MR fan-out this spec exists to avoid.
