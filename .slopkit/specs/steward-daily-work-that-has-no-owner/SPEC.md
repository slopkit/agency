---
mr_iid: 127
---
# SPEC: daily work that has no owner

Steward review, 2026-11-03. Two consecutive nights of evidence: last night's run (2026-11-02)
first tried the same checks and mostly worked; tonight's run lost four of them.

The theme across the last seven days has been proofs that do not say what they checked. This
spec is the next layer down: work the repo schedules, fails to start, and then reports *nothing
at all* about itself — or reports a fact that has already expired. Each item below is a case
where the correct answer existed somewhere and no line in the repository carried it.

## 1. A failed `steward-review` dispatch leaves no trace (P1)

**Observation.** Tonight's 02:03 maintenance pipeline (`#16584`) ran `steward-review` (job
`79466`) and it printed `steward-daily create id=4cfa8743-… pruned=0`, then exited 0. This
session exists because of that line. Last night's 02:03 job `79332` failed after **76 seconds**
with a Cloudflare `522` from `GET /v1/sessions/by-name/agency-steward-2026-11-02`, thrown at
`src/cli/steward-daily.ts:57`. No steward session was created, no wiki page was written, and
nothing was retried: `pipeline #16540` was red only because `cleanup-projects` also failed, so
the cause of the missing review was a 40-line HTML error body in a trace.

The guardian has the identical shape and the identical failure: job `79369` (2026-11-02 06:03)
died on `RuntimeHttpError: GET session agency-guardian-102-2026-11-02 failed: 522` at
`src/cli/guardian-daily.ts:56`. Two roles, two days, one unretried read of the supervisor.

**Why a retry is safe.** The dispatcher is already idempotent in the way that matters: it asks
`getByName(<date-named session>)` first and prompts the existing session when it is
`running`/`idle`/`creating`, deleting and recreating only otherwise
(`src/cli/steward-daily.ts:56-90`). The session name is the idempotency key and it contains the
date, which is exactly the "key describes the work, not the delivery attempt" rule
(<https://dev.to/delayrun/make-scheduled-job-handlers-idempotent-safe-to-run-twice-499o>). The
only failure the current code cannot recover from is the read that happens *before* any key is
resolved — the same "check-before-create" gap described in
<https://dev.to/softverseadmin/kubernetes-jobs-and-cronjobs-in-2026-batch-work-that-finishes-or-fails-cleanly-4ad2>.

**Proposed change.**

- New `src/runtime/dispatch-retry.ts`:

  ```ts
  /** Statuses worth trying again: the edge answered, badly. */
  const RETRYABLE = new Set([408, 425, 429, 500, 502, 503, 504, 520, 521, 522, 524]);

  export function isRetryableDispatchError(error: unknown): boolean {
    const status = (error as { status?: unknown }).status;
    return typeof status === "number" && RETRYABLE.has(status);
  }

  /** Retry a supervisor read up to `attempts` times; every other error rethrows. */
  export async function withDispatchRetry<T>(
    label: string,
    run: () => Promise<T>,
    opts: { attempts?: number; sleep?: (ms: number) => Promise<void>; log?: (line: string) => void } = {},
  ): Promise<T> {
    const attempts = opts.attempts ?? 3;            // 1 call + 2 retries
    const sleep = opts.sleep ?? ((ms) => new Promise((r) => setTimeout(r, ms)));
    const log = opts.log ?? ((line) => console.log(line));
    for (let attempt = 1; ; attempt++) {
      try {
        return await run();
      } catch (error) {
        const status = (error as { status?: unknown }).status;
        if (!isRetryableDispatchError(error) || attempt >= attempts) throw error;
        const delay = [10_000, 30_000][attempt - 1] ?? 30_000;
        log(`${label}: attempt ${attempt}/${attempts} failed status=${status}; retrying in ${delay / 1000}s`);
        await sleep(delay);
      }
    }
  }
  ```

- `src/cli/steward-daily.ts`: wrap **every** supervisor call made before the session is
  resolved — lines 56 (`getByName`), 66 (`list`), and the `delete` at 79 — in
  `withDispatchRetry("steward-daily", …)`. Leave `prompt` and `create` unwrapped in this item;
  the relay already owns create-recovery for the MR lane and a double-create there would be new
  behaviour, not a restoration.
- `src/runtime/dispatch-retry.test.ts`: a 522 then a 200 resolves on attempt 2 with one logged
  line; a 401 throws on attempt 1 with no sleep; three 522s throw the third; the fake sleep
  records the delays `[10_000, 30_000]`.
- Commit the CLI half as **two clauses of one item** — `steward-daily` here, and the guardian's
  getByName and list calls in the same commit, because the evidence is
  the same night for both and a second MR for a copy of the same wrapper is the fan-out this
  repo keeps paying for. The guardian's calls are `getByName` at `:56` and `list` at `:59`.

  Note the shared constant: `relay/dispatch.ts:97` already has
  `FAILED_STATUSES = new Set(["failed", "stopped", "suspended"])` and
  `isResumableStatus` next to it. Put `RETRYABLE` in the same house style and leave the relay's
  own create-recovery (`relay/dispatch.ts:1233`) alone — that path runs inside a webhook and has
  different latency budget than a nightly job.

### 1a. The job's own proof has to survive being checked

`steward-review`'s `after_script` (`.gitlab-ci.yml:497-516`) fetches
`roles/steward/daily/$(date -u +%F).md` from `slopkit/kit-memory` and fails the job with
`ERROR: MISSING …` when it is not there.

**Observation.** The page it checks is written by the session, not by the job, and the job
treats "not there yet" as "never will be". Yesterday's run at 02:04 was checking for a page
while the session it had just created was still reading its first file. When the page did arrive
it arrived late (the 2026-11-02 page records that its first write failed on a rebase conflict and
was retried), so the same guard would have failed a session that was working correctly.

The page's own review is explicit that this guard exists because "a green-but-idle pipeline" is
the failure mode (`.gitlab-ci.yml:495-498`), and that is right. What is wrong is the wait: it is
a single `curl` with no retry, so it converts scheduling jitter into the exact false verdict the
report lane was built to stop.

**Proposed change** — in the `after_script` only, no new variable:

```yaml
      P="roles/steward/daily/$(date -u +%F).md"
      # A daily session takes a few minutes; the guard waits for it rather than
      # racing it. 12 × 15 s = 3 min, then the same named failure as today.
      for i in $(seq 1 12); do
        CODE="$(curl -sS --max-time 30 -o /dev/null -w '%{http_code}' \
          -H "PRIVATE-TOKEN: ${GITLAB_TOKEN:-}" "$URL" 2>/dev/null || true)"
        [ "${CODE:-000}" = "200" ] && break
        echo "waiting for $P (${CODE:-000}) attempt $i/12"
        sleep 15
      done
```

Keep the final `ERROR: MISSING $P (slopkit/kit-memory answered $CODE)` line verbatim — the
`scripts/assert-required-env.test.ts:366` fence reads that file for `after_script`,
`roles/steward/daily/` and `kit-memory`, so all three stay.

## 2. The night moved from 02:03 to 21:54 and nothing says so (P1, mostly a question)

**Observation.** `pipeline #16584` is the 02:03 `schedule` pipeline. `steward-review` ran at
**21:54** the previous day (job `79466`), inside `#16540`, the *other* scheduled pipeline of
2026-11-02 — the one whose `cleanup-projects` job `79467` failed with `deleted=0 failed=188` and
`403 Forbidden` on every delete. So the steward's daily wake is not tied to a particular
schedule; whichever `KIT_RUN_MAINTENANCE=1` pipeline runs last wins, because the job asks for
`$CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_MAINTENANCE == "1"` and nothing else
(`.gitlab-ci.yml:517-521`).

**Evidence that this matters.** 21:54 is **4 h 10 m** after the `stalled-merges` job that report
is about: the last `stalled-merges` run of 2026-11-02 was job `79330` at 02:03, and the review it
fuels happened at 21:54 the same evening with a 20-hour-old picture. Today's run happened at
02:03 and read a 24-hour-old one. The report's own numbers show the drift: `approved=4` at
02:03 on 11-02, `approved=4` at 02:03 today, with three MRs in it that have not moved.

**Proposed change** — pin the review to the run that carries its evidence, and say which run it
read:

```yaml
  variables:
    # The review reads today's stalled-merges and cleanup output; run it in the
    # same pipeline as them, not whichever maintenance pipeline fires last.
    KIT_STEWARD_RUN: $CI_PIPELINE_ID
  script:
    - …
    - echo "steward-daily pipeline=$CI_PIPELINE_ID scheduled_at=$CI_PIPELINE_CREATED_AT"
```

and one line in `buildDailyPrompt` (`src/cli/steward-daily.ts:37`):

```ts
`Daily steward review for ${date}. The maintenance run this belongs to is pipeline ${opts.pipelineId} (scheduled ${opts.scheduledAt}); read its stalled-merges and cleanup jobs first.`,
```

A test in `src/cli/steward-daily.test.ts` pins that the prompt names the pipeline id, and
`src/ci/steward-job.test.ts` pins the `echo` line in the job block.

**Open question for the human.** Two scheduled maintenance pipelines a day is the root cause;
this item only makes the review say which one it read. If the 05:03 pipeline should not dispatch
the steward or the guardian at all, that is a one-line `rules:` change in the same job and I
would rather be told than guess.

## 3. The tracker describes a run it did not describe (P2)

**Observation.** `src/integration/stall-issue.ts:144` and `:229` build the description with
`bodyFor(opts, digest)` in both the created and the updated path — and `bodyFor` writes the
`<!-- scanned:N at:T -->` marker that `recordedScan` reads back (`:100-110`) to decide whether
the next clean run closed on a real scan or a narrow one. In practice the marker only moves when
the stall key changes, because `issueAlreadyRecords` returns early otherwise (`:236`).

Tonight's run wrote `report-stalled-merges: read=4 approved=4 pages=2` and commented on `#5`.
The comment does not say `read=4`, and neither does the description. The one number that
explains *why* four MRs were read and three were reported — the page count and the label filter
— exists only in a trace that the tracker's readers do not have.

**Proposed change.**

- `StallIssueOpts` gains `scannedPages: number` and `read: number` (the two numbers the script
  already logs at `scripts/report-stalled-merges.ts:240`).
- `bodyFor` gains one line beside the marker: `<!-- read:4 pages:2 -->`, and the run comment
  gains `(read=4 pages=2)` after the count line.
- `stallDigest`'s key is unchanged — this is description context, not comparison input, so a
  day where only the read count changes stays `unchanged` rather than commenting.
- `src/integration/stall-issue.test.ts`: the description of a created issue carries the read
  line; an unchanged run keeps it; the key does not include it (same key, new read count →
  `action: "unchanged"`).

## 4. What the seven days actually look like (evidence, no change requested)

Recorded because the trend is the point, not any one line. Last seven days of failed jobs in
this project, from the jobs API:

| class | jobs | note |
|---|---|---|
| `test-integration` | 21 | every one is the `[12]` wait — see below |
| `test-node` | 6 | all on MR `!110`/`!109`, 10-31 |
| `cleanup-projects` | 2 | `deleted=0 failed=188` (403 on every delete) |
| `kit:refresh-webhooks` | 2 | `500` on `GET /groups/slopkit/projects`; fixed by `!125` |
| `publish-agents` | 1 | `repo.slopkit.dev/catalog.json` → `522` |
| guardian / steward dispatch | 2 | `522` from the supervisor |
| `deploy` | 1 | 11-01 05:03 |

**The `[12]` wait is now the only red shape in the integration lane, and it is a wait for a
person.** Jobs `79525`, `79540`, `79545` (three runs of the integration test, 2026-11-02
23:03–23:59) each fail identically after `[12]` waits 900 s for a merge that cannot happen:
`!2` in a throwaway project is at `status::deploy-approved`, and `human::approved` is written
only by a person or by the relay mirroring a GitLab approval — neither can occur in a project
the suite creates and archives six minutes later. Job `79525` prints the reason and then waits
anyway:

```text
[12] merge gate: read failed GET /projects/724/approval_rules → 404 {"error":"404 Not Found"}
[12] merge gate: approvals_required=unknown pipeline_required=false
```

That `404` is the instance answering, not a transient: rules are a Premium endpoint and this CE
instance has none, which is exactly the "a project with no approval rule" case `!126`'s open
review finding 2 is about. So the fix is already written and in review — `!126` item 5 —
and **this spec does not re-open it**. It only records that the lane is red on every single
branch until `!126` lands, and that each red run costs ~18 minutes of the shared
`kit-relay` resource group, which is what queued `!125`'s two pipelines behind `!126`:
`waiting_for_resource` from 22:57 until 23:41.

**No change proposed.** The dependency is `!126`; filing a second spec for it would be the
duplicate-MR fan-out the last three pages warned about.

## Priority and delivery

| item | priority | files |
|---|---|---|
| 1 — dispatch retry (steward + guardian) + the job's wait | P1 | `src/runtime/dispatch-retry.ts`, `src/cli/steward-daily.ts`, `src/cli/guardian-daily.ts`, `.gitlab-ci.yml` |
| 2 — the review names its pipeline | P1 | `src/cli/steward-daily.ts`, `.gitlab-ci.yml`, two tests |
| 3 — the tracker's read line | P2 | `src/integration/stall-issue.ts`, `scripts/report-stalled-merges.ts`, its test |

Delivery: **one `kit::task`**. Item 1 and 2 touch the same two files with the same shape
(a named line about a run), item 3 is one function's argument list. Splitting this would create
three MRs to fix four missing log lines, which is worse than the lines.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: three small edits — one retry wrapper used twice, one prompt sentence plus an echo,
  one extra description line — in files that already exist, with no new subsystem.

## Acceptance

- A supervisor read that answers `522` is retried twice (10 s, 30 s) and a run that then
  succeeds creates or prompts the session as it does today. A `401` fails on the first attempt
  with no sleep and no retry.
- `dispatchStewardDaily` and `dispatchGuardianDaily` both route their `getByName`, `list`, and
  `delete` calls through the wrapper; `prompt` and `create` are not wrapped.
- The `steward-review` job waits up to 3 minutes for today's page before declaring it missing,
  and still fails with `ERROR: MISSING $P (slopkit/kit-memory answered $CODE)` when the wait
  expires. `scripts/assert-required-env.test.ts` still passes.
- The daily steward prompt names the pipeline id and its scheduled time.
- The stalled-merge issue description and the run comment both carry `read=` and `pages=`;
  the digest key does not, so a changed read count alone stays `unchanged`.
- `npm run check:types`, `npm run lint`, and `npm test` pass.

**One thing to verify on the way in.** The failure in the evidence was thrown by
`@slopkit/runtime-client`, which CI installs at `latest`. That class is not in this repo, so the
SPEC cannot confirm its error carries a numeric `status` field. If the throw is
`RuntimeHttpError: GET session … failed: 522` with the code only in the message, the retry
predicate must read the message as well as the field — decide that from the installed package,
and cover whichever shape is real in the test, not the shape guessed here.

## Sources

- GitLab Runner cache and `CACHE_REQUEST_TIMEOUT` — <https://docs.gitlab.com/runner/configuration/speed_up_job_execution/>
- Named-resource idempotency keyed by the work, not the attempt — <https://dev.to/delayrun/make-scheduled-job-handlers-idempotent-safe-to-run-twice-499o>
- Batch work that finishes or fails cleanly, check-before-create — <https://dev.to/softverseadmin/kubernetes-jobs-and-cronjobs-in-2026-batch-work-that-finishes-or-fails-cleanly-4ad2>
- Deterministic artifact naming so a rerun overwrites rather than accumulates — <https://cloudstick.io/blogs/how-to-schedule-recurring-tasks-the-right-way>
