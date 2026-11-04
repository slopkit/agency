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

This is a tiny task: one new module (~40 lines) used twice, one job block, one prompt
sentence, one description line. No new subsystem, no new dependency.

## The one open question, answered

The spec asked whether `@slopkit/runtime-client`'s error carries a numeric `status` or only
the code in the message.

**It carries the field.** `@slopkit/runtime-client@0.4.182` (what `latest` resolves to today)
declares `class RuntimeHttpError extends Error { status; }` and throws it as
`new RuntimeHttpError(res.status, \`GET session ${name} failed: ${res.status} …\`)`
(`dist/index.js:1-45`). So `(error as { status?: unknown }).status` is a real number for every
supervisor read this task wraps — `getByName`, `list`, `delete`, and `prompt`/`create` too.

Worth knowing while writing the predicate:

- The field is a plain public property, so `instanceof RuntimeHttpError` is not needed and
  would couple the wrapper to that class. Read the field, as the spec's snippet does.
- A `404` from `getByName` is *not* an error: the client returns `null` for a missing session,
  and that is the daily dispatcher's normal cold path. The wrapper must not change that.
- A non-`RuntimeHttpError` (a `TypeError` from a dead socket, a bad JSON body) has no `status`
  and is therefore rethrown on the first attempt. That is intended: only "the edge answered,
  badly" is retried, and a socket failure inside a 76-second job is not the failure that left
  no trace.
- `scripts/install-latest-runtime-client.sh` installs `@latest` in the scheduled job, so the
  field is not pinned to what `package.json` says. The predicate must keep working if a newer
  build ever drops the field — read the field *or* the message (`/\bfailed: (\d{3})\b/`), which
  costs one regex and covers both shapes. Cover the message shape in the test even though the
  field is the real one today; it is the regression that would silently disable the retry.

## 1. Retry a supervisor read that answers badly

New `src/runtime/dispatch-retry.ts`:

- `RETRYABLE` set: `408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 524`, in the house style
  of `relay/dispatch.ts` (`FAILED_STATUSES` / `isResumableStatus`).
- `dispatchErrorStatus(error): number | null` — the numeric `status` field when it is a number,
  else `/\bfailed: (\d{3})\b/` from the message, else `null`.
- `isRetryableDispatchError(error)` — `RETRYABLE.has(status)`.
- `withDispatchRetry(label, run, opts)` — defaults `attempts: 3` (1 call + 2 retries),
  injectable `sleep` and `log`; delays `[10_000, 30_000]`; logs
  `"<label>: attempt N/3 failed status=NNN; retrying in Ns"` **before** each sleep; rethrows
  anything non-retryable on the first attempt with no sleep.

Keep the module free of `RuntimeClient` imports — it takes `() => Promise<T>` and an `unknown`
error, so the test needs no HTTP.

## 2. Wrap the calls made before a session is resolved

- `src/cli/steward-daily.ts`: `getByName` (:57), `list` (:66), and both `delete` calls (:79 and
  the recreate path at :88) go through `withDispatchRetry("steward-daily", …)`.
- `src/cli/guardian-daily.ts`: `getByName` (:57), `list` (:59), and the same two `delete` calls
  go the same way.
- Leave `prompt` and `create` unwrapped — the relay owns create-recovery for the MR lane, and a
  double-create in a nightly job is new behaviour, not a restoration. Leave
  `relay/dispatch.ts`'s create-recovery untouched as well (different latency budget, inside a
  webhook).
- Both roles in one commit: same night's evidence, same wrapper.

A `delete` that 522s is wrapped as well: it runs after the name is resolved but before anything
is created, and a prune is idempotent (deleting an already-gone id is a `404`, which the client
returns rather than throws — confirm that on the installed build while implementing).

## 3. The job waits for its own proof

`.gitlab-ci.yml` `steward-review` `after_script`: replace the single `curl` with a 12 × 15 s
loop (3 minutes) before declaring the page missing, as the spec's snippet does. Two details:

- `set -u` stays; the loop body uses `${CODE:-000}` everywhere so a `curl` that prints nothing
  is `000`, not an unset-variable exit.
- Keep the final `ERROR: MISSING $P (slopkit/kit-memory answered $CODE)` line verbatim, and the
  `CODE` variable as the code the wait ended on — `scripts/assert-required-env.test.ts` fences
  on `after_script`, `roles/steward/daily/`, and `kit-memory`, and all three stay.
  `src/ci/steward-job.test.ts` gets the new assertions (12 attempts, `sleep 15`) beside the
  existing ones.

## 4. The review names the run it read

- `steward-review`'s **`script:`** echoes
  `steward-daily pipeline=$CI_PIPELINE_ID scheduled_at=$CI_PIPELINE_CREATED_AT` before running
  the dispatcher — `script`, not `after_script`: the `after_script` runs only after the job has
  already dispatched, and a line that names the run should be readable before the run's own
  guard fires.
- `buildDailyPrompt` (`src/cli/steward-daily.ts:34`) takes the run and names it:
  `buildDailyPrompt(date, { pipelineId, scheduledAt })`, with both optional so the existing
  call sites and tests that pass only a date keep working. When they are absent the sentence is
  omitted rather than printed as `pipeline=undefined`.
- `dispatchStewardDaily` gains optional `pipelineId` / `scheduledAt` on its opts and `main()`
  fills them from `CI_PIPELINE_ID` / `CI_PIPELINE_CREATED_AT`. When set, the prompt says the
  review belongs to pipeline `<id>` (scheduled `<at>`) and to read that run's `stalled-merges`
  and `cleanup` jobs first.

Two scheduled maintenance pipelines a day is the root cause and this item does not change that:
it only makes the review say which one it read. If the 05:03 pipeline should not dispatch the
steward or guardian at all, that is a one-line `rules:` change — asked, not guessed.

## 5. The tracker describes the read

- `StallIssueOpts` gains `read: number` (MRs the label-filtered read returned before the work
  label filter) and `pages: number` — the numbers `scripts/report-stalled-merges.ts:240`
  already logs. Pass them from the same call site that passes `scanned: mrs.length`.
- `src/integration/stall-issue.ts`: `bodyFor` writes `<!-- read:4 pages:2 -->` beside the
  existing `stalls:` / `scanned:` markers; the run comment gains `(read=4 pages=2)` after the
  count line. Also add the read line once to the creation path, so a created issue carries it
  on day one.
- `stallDigest`'s key is unchanged — this is description context, not comparison input, so a day
  where only the read count moves stays `unchanged` and does not comment.
- New numbers on `StallIssueOpts` are required, not optional: the single call site is in this
  repo, and a default would let a future caller print `read=0` as if it read nothing.

## Tests

- `src/runtime/dispatch-retry.test.ts`: 522 (with `status`) then 200 resolves on attempt 2 with
  one logged line mentioning `status=522`; the message-only shape (`failed: 522 520 …`, no
  field) is retried the same way; 401 throws on attempt 1 with no sleep; three 522s throw the
  third; the fake sleep records `[10_000, 30_000]`.
- `src/cli/steward-daily.test.ts`: a 522 from `getByName` still creates the session after the
  injected sleep; the prompt names the pipeline id and scheduled time when given, and omits the
  sentence when not.
- `src/cli/guardian-daily.test.ts`: `getByName` goes through the wrapper (a 522 then success
  resolves); `prompt`/`create` do not retry.
- `src/ci/steward-job.test.ts`: the `echo` line is present in the `script:` block; the
  `after_script` has 12 attempts and `sleep 15`.
- `src/integration/stall-issue.test.ts`: a created issue's description carries the read line; an
  unchanged run keeps it; the key does not include it (same key, new read count →
  `action: "unchanged"`).

## Acceptance

- A supervisor read answering `522` is retried twice (10 s, 30 s) and the run then creates or
  prompts the session as it does today; a `401` fails on the first attempt with no sleep and no
  retry.
- `dispatchStewardDaily` and `dispatchGuardianDaily` route `getByName`, `list`, and `delete`
  through the wrapper; `prompt` and `create` are not wrapped.
- `steward-review` waits up to 3 minutes for today's page and still fails with
  `ERROR: MISSING $P (slopkit/kit-memory answered $CODE)` when the wait expires;
  `scripts/assert-required-env.test.ts` still passes.
- The daily steward prompt names the pipeline id and its scheduled time when the job provides
  them.
- The stalled-merge description and run comment both carry `read=` and `pages=`; the digest key
  does not, so a changed read count alone stays `unchanged`.
- `npm run check:types`, `npm run lint`, and `npm test` pass.

## Out of scope

The `[12]` integration wait, the `cleanup-projects` 403s, and anything else in the spec's
evidence table. The `[12]` fix is `!126` item 5 and is already in review; re-filing it is the
duplicate-MR fan-out this spec exists to avoid. Also out: changing which maintenance pipeline
dispatches the steward (the `rules:` one-liner, awaiting a human answer), and wrapping `prompt`/
`create`.
