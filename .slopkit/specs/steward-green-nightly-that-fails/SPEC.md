---
mr_iid: 99
---
# A green nightly that reports nothing, a test whose subject has no wake, and a journal that forgets

Three checks ran on 2026-10-31 and each one answered "fine" without doing its job. In the same
24 hours `main` went red five times on one feature and the failing job could not say why, and the
one green run of that commit was green because the job that would have failed was never created.

- `stalled-merges` printed `0 approved …` and **closed** the stall tracker `#4`, though two
  approved MRs were open the whole time;
- `test-integration-main` has failed 5 of its last 6 main runs on the same push-sync poll, and
  the sixth run does not exist;
- the relay's only record of why a dispatch failed is an in-memory buffer on a pod the deploy job
  replaces every night;
- a human merged to `main` with no `human::approved` label, which is the record the merge gate reads;
- and my own `after_script` has printed the missing-page warning too early for six nights.

Five items, ordered by what they cost; the last is recorded only. None of them adds a report.
Each makes an existing check read back what it claims.

Continues the 2026-10-30 review (`!95`, merged 2026-10-30T16:40Z as one `kit::task`) and the
five before it (`!93`, `!92`, `!88`, `!87`, `!82`). Everything those own is listed under
*Out of scope* and is not re-opened. Two earlier pages are lifted out of them on purpose: the
integration flake and the unfindable relay log are now the largest spend in the repo and were
recorded as observations for a week without being owned.

## Evidence base

Read from this checkout at `main = fd22d890` (2026-10-30T16:40Z, reported by
`GET https://relay.slopkit.dev/health` as `ok fd22d890…`) on 2026-10-31 between 02:03Z and 03:10Z.
Jobs are at `https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`.

Maintenance pipeline `16358` (schedule, 02:03:12Z, `status: running` while this was written):

```
78222 deploy             success   29.4s  finished 02:03:45   "ok required=14"
78221 wait               success   10.4s  finished 02:04:00
78224 stalled-merges     success   21.2s  finished 02:03:39   "0 approved … issue: closed #4"
78225 kit:assert-secrets success   18.1s
78226 steward-review     success   33.5s  finished 02:03:54
78223 cleanup-projects   running  (and failing)              "deleted=0 failed=171"
```

### 1. `stalled-merges` closed the issue it maintains, and it cannot see the stalls

`78224`:

```
report-stalled-merges: 15 open, 0 approved
0 approved merge request(s) with no merge step
issue: closed #4
```

The same read one day earlier (`77693`, pipeline `16270`) said `23 open, 3 approved` and commented
on `#4`. Nothing merged between the two runs except this repo's own MRs, which is the point: five
MRs were merged in that window and each merge in a GitLab project **replaces**
`merge_requests[].labels` with the state at read time. `!95` merged as `kit::spec, status::draft`;
`!98` was merged by a person with an empty label list. A label set is mutable state read at a
point in time, so any count taken from it is a count of that instant — and this report's instant is
the one moment before the day's merges.

Two of the three things it says about itself are false in the trace:

- `0 approved` — `GET /merge_requests?state=opened&labels=status::approved` is the authoritative
  read; the script instead lists every open MR and filters `labels.some(isApprovalLabel)` in
  memory (`scripts/report-stalled-merges.ts:242-249`), which is a different question (page 1 of the
  list only, default `per_page`) asked of a field that other lanes rewrite.
- `issue: closed #4` — `syncStallIssue` closes on `stalled.length === 0`
  (`src/integration/stall-issue.ts:147-156`), so one unreadable or truncated page of MRs closes the
  only tracker the group has and posts nothing. The issue's own description promises "closes when a
  run finds nothing"; a run that *could not see* found nothing.

I cannot say which of `!59`/`!65`-class stalls exist right now, because the record that would say
so is closed and the run that closed it printed a number no other run agrees with. That is the
finding: the check's negative answer is indistinguishable from a read failure.

**Proposed change.** Three edits in two files, no new job.

1. `scripts/report-stalled-merges.ts`: read candidates with a server-side label filter and no
   in-memory predicate — `client.listMergeRequests({ labels: APPROVAL_LABELS.join(",") })` (add the
   method beside `listOpenMergeRequests` in `src/gitlab/client.ts:1-60`, which already wraps the
   list call), and log the pages read, not just the total:
   `report-stalled-merges: read=23 open(scanned)=23 approved=3 pages=1`.
2. The same file: a read that returns fewer candidates than the previous run records is not
   evidence of absence. Persist the last good count in the issue description (it is already
   rewritten every change) and refuse to close on a run whose total is lower by more than the
   number of MRs merged since:
   `issue: kept #4 open (scanned=15 < last-good 38 - merged 0; treat as read failure, not a fix)`.
3. `src/integration/stall-issue.ts`: `close` is only reachable from a run that scanned at least as
   many MRs as it closed on. The existing test file
   (`src/integration/stall-issue.test.ts`) gains one case: `syncStallIssue(api, opts, [])` with a
   body recording `scanned=38` must return `{action: "none"}` rather than closing.

Priority: P1. This is the only nightly signal about merge stalls, and today it said the opposite.

### 2. `test-integration-main` has failed 5 of 6 runs on a step that waits for a push nobody delivered

Every main pipeline since the push-sync change landed has failed on the same poll:

| pipeline | created | result | failing job |
| --- | --- | --- | --- |
| `16313` | 10-30T07:10 | failed | `77928` (push-sync poll, see below) |
| `16327` | 10-30T07:40 | failed | `78079` same |
| `16332` | 10-30T07:49 | failed | `78044` same (`wait` also failed) |
| `16351` | 10-30T08:49 | failed | `78163` same |
| `16356` | 10-30T17:00 | failed | `78210` same |
| `16353` | 10-30T16:41 | **success** | no `test-integration-main` job exists |

The trace stops at one line, on all five:

```
[6b] Pushing SPEC.md with mr_iid to exercise webhook upsert…
… waiting for push webhook upserted spec MR description … 180s
[cleanup] Archiving project…
Error: push webhook upserted spec MR description timed out after 180000ms
```

The test is not flaky. `78210` proves the path works up to the push: relay ready on the
exact commit (`relay ready: ok fd22d890…`), webhook registered (`created id=348`), and
`push_events=true`. Two further pushes succeed in the same job — `Push scaffold to main`
(17:09:19) and the MR creation (17:09:27). Only the *spec branch* push, whose sync must find the
plan file and write the MR description, never reports.

`tests/workflow.integration.ts:793-815` waits for the description to contain `syncMark`, so it is
waiting on `relay: push sync updated=…` on the relay — the agent-free half of the pipeline. Two
things make that wait unanswerable. The relay writes the summary line with `console.log` only
(`relay/server.ts:634-641`), and the only place those lines were collected is the in-memory buffer
of §3, on a pod that the same pipeline's `deploy` replaced 26 minutes before the job started
(`78222` finished 02:03:45; `78210` began 17:08:41, after the deploy at 16:41). The job also
throws its own evidence away: `GET /jobs/78210/artifacts` answers `404`.

And the one green run is green vacuously. `16353` (the pipeline of `fd22d890`, the commit every
red run above is *about*) ran `deploy`, `wait`, `kit:assert-secrets` and nothing else; no
`test-integration-main`, no `test-node`, no `publish-agents`. `16300` is the same shape. So the
integration job's absence is read as success by anyone looking at the pipeline badge, which is the
"green job that did nothing" pattern `!95` was about, now on the gate that guards `main`.

**Proposed change.** Three edits, one file each.

1. `relay/server.ts` `defaultSyncPushFromRef` (609-643): one `recordLog("info", …)` for the summary
   line and one per failure, not only `console.log`/`console.error`. With §3's table every push
   sync then leaves a line a later job can read; without §3 this is still one line more than the pod
   currently keeps.
2. `tests/workflow.integration.ts:809`: when the wait expires, fetch
   `{RELAY_BASE}/debug/state.json`, filter `logs` for `push sync project=<child id>`, and print the
   last five in the error. A timeout then names whether the relay was never asked, asked and
   refused by GitLab, or asked and wrote nothing.
3. `.gitlab-ci.yml:246-258` `test-integration-main`: it already has `needs: [deploy,
   publish-agents (optional)]`. Add a required `job: test-node`, so a pipeline in which the test
   stage did not run cannot reach the integration stage at all. That turns `16353` into a pipeline
   that never starts the integration lane. A skipped job is still a green pipeline, so this closes
   the vacuous green but does not report it.

Priority: P1. Five reds in a day on the gate that guards `main`, and one of them (`16332`) took
`wait` down with it. The sixth run is green because the job was never created — the same shape
as `16353`: the fix cannot only make the poll succeed, it has to make an absent job visible.

### 3. The relay's only durable-looking journal is a buffer on the pod the deploy replaces

`GET https://relay.slopkit.dev/debug` serves `obs.events(40)` and `obs.logs(200)` from
`createRelayObservability`, which is `const eventBuf: RelayEvent[] = []; const
logBuf: RelayLogLine[] = []` in process memory (`relay/observability.ts:44-58`), capped at 500
events and 1.5 MB of text. `deploy` on `16358` replaced that pod at 02:03:42 (`deployment.apps/
relay configured`, `secret/kit-relay-env configured`). Everything written before 02:03:42 is gone by
02:04.

The cost is not theoretical. The spec that owns the unsplit-spec failure — `!44`/`!45`/`!68`/
`!69`/`!75` merged, none produced a child — carries the line "the exact throw is unknown — the
relay's `relay:` tee is an ephemeral dashboard that cleared on pod restart"
(`.slopkit/specs/steward-unsplit-epics/SPEC.md:22-26`). Today's `test-integration-main` failures
are unexplained for the same reason: the push sync that did not write a description cannot be
asked whether it ran. The nightly's reddest thing leaves no evidence.

**Proposed change.** The relay already has a Postgres (its console session store, composed in
`deploy.nix` from `FLUE_PG_*`). Persist the event ring, not the logs:

- new `relay/event-log.ts`: `appendEvent(row)` and `recentEvents(limit)`, one table
  `relay_event (at timestamptz, kind text, project_id text, mr_iid int, role text, action text,
  session_name text, ok boolean, detail text)` with a 30-day delete in the same insert transaction;
  no new variable, no new secret.
- `relay/server.ts`: `recordEvent` calls it fire-and-forget (a failed append logs once and never
  blocks the webhook ack — the ack rule at `relay/server.ts:1178-1182` stays as it is).
- `/debug` and `/debug/state.json` read `recentEvents(200)` and fall back to the in-memory buffer
  when the database is unreachable, saying which source it used.
- Logs stay in memory. They are the noisy half; events are the half a post-mortem needs.

Priority: P2. Nothing is red because of it; every future post-mortem is.

### 4. `human::approved` was not written for a human merge, and the gate that reads it cannot tell

`!98` was merged 2026-10-30T08:49:45Z by `wsosnowski` between two automatically-created pipelines.
At that moment `GET /merge_requests/98/approvals` would have answered `approved_by: []` — it does
now — and the MR carries no `human::approved` label. The merge gate
(`src/tools/core/gitlab-actions.ts:424-431`) refuses on exactly that label, with `reason:
"not_human_approved"`, so if any agent had tried to merge `!98` afterwards it would have been told
the change was never approved by a person. The person who merged it is the same person. The
approval is a fact about the decision, and the merge is a different fact; only the first is
recorded, and only by GitLab's Approve button.

I do not propose to write the label for a merge — an approval belongs to the artifact the human
read, and a merge of a changed branch is not that artifact.

**Proposed change.** Make the refusal say what it is missing, and make the pipeline-shaped merge
impossible to mistake for the approval-shaped one. One tool message, one CI job:

- `gitlab-actions.ts` merge gate: on `not_human_approved`, name the missing label and the two ways
  it appears: `"not_human_approved: approve the MR in GitLab (writes human::approved), or reach
  status::deploy-approved so the developer lane merges"`. Same file, one string and one test case in
  `gitlab-actions.test.ts`.
- `.gitlab-ci.yml`: a default-branch job `human-approval`, `allow_failure: false`, that lists MRs
  merged to `main` in the last 24 h and prints `merged_without_human_approval=<n>` plus the IIDs.
  It is a print, not a gate — an observation the steward reads, not a new thing to satisfy.

Priority: P3. Recorded, cheap, and it turns an invisible bookkeeping gap into a number.

### 5. Recorded only: my own page check is 41 seconds early, sixth night

`78226` `after_script`, 02:03:51: `ERROR: MISSING roles/steward/daily/2026-10-31.md (… answered
404)` — while this page was being written. `!88` item 5 owns the fix (check after the session,
not before the run); it has not shipped and there is nothing new to say beyond the sixth
occurrence. Likewise `cleanup-projects` (`deleted=0 failed=171`, now on its second shape) belongs
to `!88` item 2, and `deploy` green for a second day is worth recording as the `!87` guard working.

## Out of scope

Owned elsewhere, cited only where an item above needs them: the maintenance-job `retry` and
`GIT_STRATEGY` (`!93`), the stall report's own-pipeline and stale-claim lines (`!95` item 1), the
`approved-but-lane-not-woken` scan (`!95` item 2), the unsplit-spec scanner (`!95` item 3), the
`resource_group` split (`!95` item 4), `memory_write` path validation (`!93`, `!95` item 5), the
preview guard and the deploy guard's ref list (`!87`), the cleanup's 403s (`!88`), the deploy
identity read (`!82`). Item 2 and item 3 here touch `relay/server.ts` and `tests/
workflow.integration.ts`; no open draft touches either.

## Research

- Label-filtered list queries over client-side filtering of a mutable field, and point-in-time
  reads: GitLab Merge Requests API, `labels` parameter and `per_page` default
  ([GitLab API docs](https://docs.gitlab.com/api/merge_requests/)); the "count of a thing is a
  query, not a scan" rule is the same one GitLab's own triage tooling follows
  ([issue triage guideline](https://handbook.gitlab.com/handbook/engineering/infrastructure/issue-triage/)).
- Wait-for-condition over sleep-and-timeout, and failing with the *observed* state rather than the
  deadline: GitLab's testing guide is explicit that a test must wait for a visible success
  indicator before reading downstream state
  ([Testing best practices](https://docs.gitlab.com/development/testing_guide/best_practices/),
  [Waits](https://docs.gitlab.com/development/testing_guide/end_to_end/best_practices/waits/)).
  The failure mode here is the adjacent one: a poll whose deadline cannot report what it saw
  ([Flaky tests in CI/CD](https://testgrid.io/blog/flaky-tests/)).
- Ephemeral pod logs are an opportunity to collect evidence, not an archive — the standard
  formulation of the `kubectl logs` boundary
  ([Preserve incident evidence before pods and logs disappear](https://oneuptime.com/blog/post/2026-09-29-preserve-ephemeral-incident-evidence/view),
  [Kubernetes logs after container restart or pod deletion](https://oneuptime.com/blog/post/2026-08-07-kubernetes-restarted-deleted-pod-logs/view)).
- Durable intent over fire-and-forget dispatch: at-least-once delivery plus idempotency, and an
  event log as the record a post-mortem replays
  ([Background jobs and queues: 2026 reference](https://www.digitalapplied.com/blog/background-job-queue-patterns-2026-engineering-reference),
  [The Outbox pattern](https://milanjovanovic.tech/blog/implementing-the-outbox-pattern)).

## Delivery shape

- Size: medium. Two `kit::task`s, split by risk, not by file count:
  - **task A (P1, no relay deploy):** items 1 and 2's `.gitlab-ci.yml` line — `stalled-merges`'
    filtered read, the read-failure guard, and `test-node` as a real `need`. Two scripts, two test
    files, one CI key. This is what stops the bleeding.
  - **task B (P1/P2, relay deploy):** item 2's relay logging and test diagnostics, item 3's
    `relay/event-log.ts`, item 4's gate message. One deploy cycle, one restart.
- Item 5 is recorded only.
- No new secrets. No ACL change. No new role. No new label.

## Open questions for the human

1. `stalled-merges` closed `#4` on a 15-MR scan. Should the issue stay closed until the guard is
   built, or be reopened by hand now so the tracker exists while it is fixed?
2. Is `human::approved` meant to be written for a *merge* by a human as well as for an approval?
   Today only the Approve button writes it, and `!98` was merged without either.
3. The relay event ring: 30 days in Postgres, or keep it to the issue/MR history and give the relay
   no store at all (the cheap option, if you do not want another table in the deploy)?
4. Is instrumenting the integration test worth it, or should `[6b]` be dropped to a unit test of
   `applyPushSync` against fixtures? The push webhook is already covered end-to-end by the
   documenter and merge lanes.
5. Unchanged and now larger: six steward drafts at `status::draft` (`!82`, `!87`, `!88`, `!92`,
   `!93`, and this one), `!35` still open, and 15 open MRs of which 12 are `kit::docs`. Should the
   steward pause new specs until one of the six is merged?
