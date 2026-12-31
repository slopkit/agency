---
title: A retyped spec is the task MR, and a timed-out nightly read is retried
status: "status::ready"
kind: epic
spec: steward-a-retype-is-the-task
mr_iid: 485
---
# A retyped spec is the task MR, and a timed-out nightly read is retried

**Outcome:** `test-integration-main` continues on the merge request the scaffolder retyped instead of waiting for a split merge request that never opens, and a nightly report retries one transient GitLab read instead of losing the night.

**Spec:** [SPEC.md](../../../specs/steward-a-retype-is-the-task/SPEC.md).
**Delivery shape:** medium · single-epic · two independent tasks · one decision in the integration suite and one retry rule for the nightly reports; no new label, status, credential, job or schedule.

## Problem and evidence

Three of the five `test-integration-main` failures on `main` on 2026-12-31 (jobs `142440`, `143994`, `144690`) followed a spec merge request the scaffolder retyped to `kit::task` in place, which the scaffolding skill requires for a tiny spec. The suite approved and merged the spec and then waited 900 seconds for a child merge request that never opens. The three jobs spent 4,698 seconds of CI; in project 1162 the retyped `!1` reached `status::deploy-approved` while the job failed at the merge step. In project 1160 the suite approved at 11:37:29 and merged at 11:39:57, before the scaffolder posted its retype note at 11:41:55, because the wait for the scaffolder counted a session with a turn as work (spec, Problem Statement, item 1). On the same day the same fixture split three times and retyped three times, so the suite has to accept both paths the role's rules allow.

Four jobs of the 02:03 maintenance schedule in the last seven days (jobs `116494`, `116496`, `119308`, `142154`) died on one 30-second GitLab read timeout, each losing the night's report or its re-drive. Schedule `25548` went red while its other six jobs were green (spec, Problem Statement, item 2). The same `webhook-deliveries` job read 158 projects in 150 seconds and passed the night before, so a slow answer at 02:03 is ordinary and a single attempt per read is the defect.

## What the epic delivers

- A spec merge request the scaffolder retypes in place is the work item the integration suite follows. A `kit::task` retype continues on the same merge request through planner, developer, reviewer, tester and merge, without approving or merging a spec and without waiting for a child merge request. A `kit::epic` retype runs the existing epic stage on the same merge request, then the task merge request the epic split opens.
- A draft spec that still carries `kit::spec` keeps today's path: approve to `status::ready`, merge, then wait for the split child. A merge request carrying both `kit::spec` and the new kind resolves to the retyped work item, never to a spec merge.
- The wait for the scaffolder on a draft spec ends at its handoff: a report note from `bot-scaffolder` or a label change `bot-scaffolder` made. A start note, a commit, or a session with a turn does not end the wait. The job log names the shape it took and the merge request it continues on.
- A GitLab read in the nightly reports retries a timeout or a `429`, `502`, `503` or `504` answer before failing: at most three attempts, about 2 seconds before the second and about 8 seconds before the third, each wait jittered by up to 1 second, with the 30-second per-request budget unchanged. A read that succeeds on a later attempt lets the report finish normally.
- Every retry prints one trace line naming the call, the attempt, the failure and the wait. A read that still fails after three attempts exits the job non-zero with the call, the number of attempts and the last answer.
- Only reads are retried. A `404`, a `500` or any other non-transient answer fails as today, and no write (issue create or edit, comment, relay re-drive POST, label or merge request mutation, cleanup delete) is ever attempted twice.
- All report scripts take the rule from one shared read path, so `stalled-merges`, `webhook-deliveries`, `default-branch` and `identity-roster` get it together and cannot drift apart. The rest of each report stays as it is: its lines, its issue and re-drive ledger, its exit semantics, and the rule for what a report counts.

## Out of scope

- The other two `test-integration-main` failures on 2026-12-31: the provider refusal `insufficient balance` in project 1161 (job `144024`) and the 900-second tester resolution in project 1158 (job `143233`).
- The twelve merge request pipelines that failed `test-node` at the merge-target gate on conflicts with `main` on 2026-12-31.
- The scaffolder's choice between retype and split: the suite accepts the paths the current rules allow and does not change the rules.
- GitLab's response time at 02:03, the schedule's concurrency, and the one 30-second budget per request.
- Retrying a write in any lane, retrying a whole nightly job, or changing a report's findings, issue ledger or exit semantics beyond the retried read.
- The provider account balance, the open `human::question` items from earlier reviews, and the indexer daily lane question.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | The integration suite follows the scaffolder's handoff and the delivery shape it chose | — | the wait for the scaffolder on a draft spec ends only on a report note from `bot-scaffolder` or a label change it made; the shape is read from the merge request's labels after the handoff: a `kit::task` retype runs the task stages on the same merge request, a `kit::epic` retype runs the existing epic stage on it, and a `kit::spec` merge request keeps today's approve, merge and split-child wait; a merge request carrying both the spec label and the new kind resolves to the work item; the job log names the shape and the merge request |
| 2 | A nightly report retries one transient GitLab read before failing | — | every read in the nightly reports that times out or answers `429`, `502`, `503` or `504` is attempted up to three times with about 2 s then about 8 s of jittered backoff; each retry prints one trace line naming the call, attempt, failure and wait; an unrecovered read still fails the job naming the call, attempts and last answer; a `404`, a `500` and every write attempt once; all nightly reports get the rule from one shared read path |

Task boundaries:

- Task 1 owns the handoff predicate, the label-to-outcome rule for the spec merge request, and the stages the integration suite runs after the scaffolder hands off. It changes no relay behaviour, label, status machine or scaffolder rule.
- Task 2 owns the retry policy for report reads, its backoff and jitter, the retry trace line and the final failure text, and the boundary that keeps writes and non-report callers out of it. It changes no report content, issue ledger, re-drive behaviour, schedule or job definition.

Why this order: the two tasks share no code and neither blocks the other; each leaves `main` working on its own. Task 1 is first because it is the failure that took three red `main` pipelines and 4,698 seconds of CI, and because the suite is what would catch the next regression in either lane. They can be reviewed in either order.

## Risks that shape the split

- **The handoff wait sits between approving a merge request an agent is still working on and waiting until the deadline.** In project 1160 the suite approved and merged while the scaffolder was still deciding. The wait must end only on evidence of the handoff itself and must still end on both allowed paths: the split path (a report note and opened children) and the retype path (a report note and a kind label change). A label-event read that fails during the wait is logged and leaves the wait running, because a transient GitLab answer is not evidence that the scaffolder handed off. Task 1 owns this. Check: a start note alone, a commit alone and a session with turns leave the wait running; a report note or a label change by `bot-scaffolder` ends it; an unreadable label-event read does not end it.
- **The delivery shape must be read after the handoff and before any action on the spec.** A label read from before the handoff sees `kit::spec` and takes the spec path, which is how the 1160 and 1162 runs approved and merged a merge request that was being retyped. A retype leaves both labels on the merge request for a moment, so the carry-over case must resolve to the work item. Task 1 owns this. Check: the shape decision covers retyped `kit::task`, retyped `kit::epic`, still `kit::spec`, and `kit::spec` plus `kit::task`; the shape is read from the merge request's labels after the handoff returns; the spec approve-and-merge step does not run for a retyped merge request.
- **A retyped merge request is the same merge request, and later stages look up children.** On the retyped task path the task merge request is the spec merge request, so the split-child lookup must not run at all; on the retyped epic path the merge request is merged before the task merge request is looked for, so the open merge request scan returns only what the epic split opened. Task 1 owns this. Check: the retyped task path never calls the split-child wait; the retyped epic path finds the opened task after the epic merge; a merged epic does not answer its own child lookup.
- **The shared GitLab read path is also the relay's, the console's and the agent tools' read path, and it returns non-ok responses instead of throwing.** A blanket retry on every GET would delay webhook and console reads by up to two extra 30-second budgets plus the waits during a GitLab outage, and would change suites that pin one fetch per read. Task 2 scopes the retry so the nightly reports share one rule while a write anywhere is never retried and non-report callers keep their current failure timing. Task 2 owns this boundary. Check: each nightly report retries through the shared rule; a relay webhook read, a console read and every write (issue edit, comment, re-drive POST, cleanup delete, label or merge request mutation) make one attempt; the existing relay and console suites stay green unchanged.
- **The existing retry helper is wider than the agreed rule and does not see a non-ok response.** `src/gitlab/retry.ts` treats 500 and 52x as transient and its backoff has no jitter, while the shared request path returns the response for a `503` without throwing. Reusing it as it stands would retry statuses the agreement leaves alone, add no jitter, or miss a `503` response entirely. Task 2 owns this. Check: a timeout, `429`, `502`, `503` and `504` are retried; a `404` and a `500` answer once; waits sit near 2 s then 8 s with up to 1 s of jitter; one classifier serves every report read, with no second retry loop in any report script.
- **A total GitLab outage must fail the job after the first read's attempts, not multiply over every project.** `webhook-deliveries` reads 158 projects after the group listing. If every per-project read retried during an outage, a 30-second failure would become a run many times longer. The group listing gates the rest of the report, so its three attempts end the job before any project is read. Task 2 owns this. Check: a fake that fails every call ends the report non-zero after three attempts on the group listing and reads no project's hooks; one timed-out project read that succeeds on retry lets the report finish green with one trace line.
- **Retry trace lines and failure messages must not leak the GitLab credential.** The failure text is printed to the job trace, and an injected fetch or a transport error can echo request details. Task 2 owns this. Check: a token sent in the auth header does not appear in a retry trace line or the final failure message; the failure names the call (its error prefix, or the method and path where the call has none), the attempt count and the last failure.

## Acceptance criteria

### The integration suite follows the retype

- Given a draft `kit::spec` merge request whose scaffolder retyped it in place to `kit::task`, when the scaffolder hands off, then `test-integration-main` takes the task path on the same merge request, skips the spec approve-and-merge step, and completes planner, developer, reviewer, tester and merge on that merge request; the job log names the shape and the merge request.
- Given a draft `kit::spec` merge request whose scaffolder retyped it in place to `kit::epic`, when the scaffolder hands off, then the suite runs the existing epic stage on the same merge request and then waits for the task merge request the epic split opens, with no spec approve-and-merge step before it.
- Given a draft `kit::spec` merge request that still carries `kit::spec`, when the scaffolder hands off after opening a child merge request, then the suite approves the spec to `status::ready`, merges it and waits for the child as before.
- Given a merge request carrying both `kit::spec` and `kit::task`, when the suite decides the delivery shape, then it treats the merge request as the retyped task and does not merge a spec.
- Given the scaffolder has posted only a start note, committed, or has a session with a turn, when the suite waits on the draft spec, then the wait continues; when the scaffolder posts a report note or changes a label, the wait ends.
- Given the label-event read fails while the suite waits for the scaffolder, when the suite polls again, then the failure is logged and the wait continues; the suite neither approves nor merges on a label-event failure.
- A retyped run and a split run are distinguishable in one job-log line naming the shape taken and the merge request continued on.

### A transient nightly read is retried

- Given a nightly report's GitLab read is a GET that times out or answers `429`, `502`, `503` or `504`, when it is retried, then it is attempted at most three times with about 2 seconds before the second and about 8 seconds before the third, each wait jittered by up to 1 second; when a later attempt succeeds the report completes normally.
- Given a retry is scheduled, when it happens, then the report's trace prints one line naming the call, the attempt number, the failure and the wait.
- Given all three attempts fail, when the read gives up, then the job exits non-zero with a message naming the call, the number of attempts and the last failure.
- Given a GitLab GET answers `404`, `500` or another non-transient status, then it is attempted once and fails as today.
- Given any GitLab write in a report (issue create or edit, comment, relay re-drive POST, label or merge request mutation) is refused with a retryable status or times out, then it is attempted once and never retried.
- Given any of the nightly reports (`stalled-merges`, `webhook-deliveries`, `default-branch`, `identity-roster`), its GitLab reads get the rule from one shared read path; no report script carries its own retry loop or status list.
- Given the group listing in `webhook-deliveries` fails on every attempt, then the job exits non-zero after those attempts and reads no project's hooks; a single project read that times out and succeeds on a later attempt leaves the report green with one trace line.
- A GitLab token never appears in a retry trace line or a final failure message, and the rest of each report's lines, issue and re-drive ledger and exit semantics are unchanged.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass, with the suite count growing only by the new direct cases each task names.
- Task 1's direct cases at the wait seam cover the shape table (retyped `kit::task`, retyped `kit::epic`, still `kit::spec`, `kit::spec` plus `kit::task`) and the handoff predicate (start note alone, commit alone and a session with turns do not end the wait; a report note and a `bot-scaffolder` label change do; an unreadable label-event read leaves it running). The live proof is a green `test-integration-main` job that takes the retype path from scaffolder handoff to merge and whose log line names the shape and merge request; a faked split would only test the fake.
- Task 2's direct cases at the existing injected fetch seam cover: a fake that times out once and answers on the second attempt; one that times out on every attempt; `503` then `200`; `404` and `500` answering once; a write refused with `503` attempting once; one trace line per retry naming call, attempt, failure and wait; the final failure naming call, attempts and last failure; the sleeps sitting near 2 s then 8 s within 1 s of jitter; a token in the auth header absent from trace and failure lines.
- Task 2's report-level cases cover a failed group listing in `webhook-deliveries` exiting non-zero after three attempts with no project read, and a project read recovered on retry leaving the report green with one trace line. Each of the four nightly reports' suites is green with unchanged output apart from the new retry line.
- The existing GitLab HTTP, relay and console suites stay unchanged and green: non-report reads keep one attempt, writes keep one attempt, and the existing retry-helper tests pass or change only where the agreed status set deliberately changes them.
- After both tasks, a search of the report scripts shows no retry loop or transient-status classifier outside the shared read path, and the existing report suites' expectations for findings, ledger writes and exit codes are unchanged.

## Open decisions

None. The spec fixes the handoff evidence, the label-to-outcome rule, the retryable statuses, the attempt count and the backoff.
