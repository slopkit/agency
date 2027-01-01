---
title: A nightly report retries one transient GitLab read before failing
status: "status::draft"
kind: task
parent: steward-a-retype-is-the-task
spec: steward-a-retype-is-the-task
source_mr_iid: 485
split_from_mr_iid: 485
mr_iid: 488
---
# A nightly report retries one transient GitLab read before failing

**Outcome:** a GitLab read in the nightly reports that times out or answers `429`, `502`, `503` or `504` is attempted up to three times with about 2 seconds then about 8 seconds of jittered backoff, and a read recovered that way lets the report finish. Each retry prints one trace line; a read that still fails ends the report as it does today, naming the call, the attempts and the last answer wherever that read already ends the job. Reads only, one shared path, writes untouched.
**Spec:** [SPEC.md](../../../specs/steward-a-retype-is-the-task/SPEC.md), item 2.

## Problem and evidence

Four jobs of the 02:03 maintenance schedule died on one GitLab read timeout in the week to 2026-12-31 (jobs `116494`, `119308`, `142154` and `116496`), each losing the night's report or its re-drive. Schedule `25548` went red on 12-31 while its other six jobs were green.

Each GitLab request gets one attempt with a 30-second budget: `gitlabFetch` in [`src/gitlab/http.ts`](../../../src/gitlab/http.ts) sets `GITLAB_REQUEST_TIMEOUT_MS` and returns the response, and `gitlabRequest` and `gitlabPages` throw on the first non-ok or aborted answer. The same `webhook-deliveries` job read 158 projects in 150 seconds the night before (job `136255`) and passed, so a slow answer at 02:03 is ordinary and a single attempt per read is the defect.

The existing helper in [`src/gitlab/retry.ts`](../../../src/gitlab/retry.ts) does not fit as it stands: it treats `500`, 408/425 and 52x as transient, its backoff has no jitter, and a `503` does not reach it on every report read. `gitlabRequest` and `gitlabPages` throw a `GitLabRequestError` that carries the status, but the identity roster reads through `accessGet`, which returns the raw response, and its token-column reader (`variablePresence`) maps any non-200/404 answer to `unknown` without throwing — a rule that wraps thrown errors alone never sees that `503`. The shared request path is also the relay's, the console's and the agent tools' read path, so a blanket retry there would delay webhook and console reads by two extra 30-second budgets plus waits during an outage and change suites that pin one fetch per read.

## In scope

- A nightly report's GitLab read that times out or answers `429`, `502`, `503` or `504` is attempted at most three times, with about 2 seconds before the second attempt and about 8 seconds before the third, each wait jittered by up to 1 second. The 30-second per-request budget is unchanged.
- A read that succeeds on a later attempt lets the report finish normally. Each attempt carries its own fresh 30-second timeout: the signal a timed-out attempt aborted on is never handed to the next attempt, so a retry after a timeout still gets its full budget.
- Each retry prints one trace line naming the call, the attempt number, the failure and the wait.
- A read that fails all three attempts fails to its caller as it does today: where that failure ends the job (the `webhook-deliveries` group listing, `stalled-merges`' reads, the roster's own reads) the job exits non-zero with a message naming the call, the number of attempts and the last answer; where the report already catches it per project — `webhook-deliveries` counts `unread` and stays green, the roster's token column reads `unknown` — it keeps that behaviour and records it after the three attempts.
- A `404`, a `500` or any other non-transient answer fails after one attempt, as today.
- No write in any lane is ever attempted twice: issue create or edit, comment, relay re-drive POST, label or merge request mutation, cleanup delete.
- All four nightly reports (`stalled-merges`, `webhook-deliveries`, `default-branch`, `identity-roster`) take the rule from one shared read path; no report script carries its own retry loop or transient-status list.
- A GitLab token never appears in a retry trace line or the final failure message; where a call has no error prefix, the failure names the method and path.
- The rest of each report stays as it is: its lines, its issue and re-drive ledger, its exit semantics and what it counts.

## Out of scope

- Retrying a whole nightly job, or any write in any lane.
- Changing report content, findings, issue ledger, re-drive behaviour, schedule, job definitions or the per-request budget.
- Retrying non-report callers: relay webhook reads, console reads and the agent tools keep their current failure timing.
- A live test of a slow GitLab.

## Risks and unknowns

- **The shared read path returns non-ok responses and is used by callers that must not retry.** Check: each nightly report retries through the shared rule; a relay webhook read, a console read and every write (issue edit, comment, re-drive POST, cleanup delete, label or merge request mutation) make one attempt; the existing relay and console suites stay green unchanged. Fallback: scope the retry to the report callers' read path rather than turning it on for every `gitlabRequest` caller.
- **Reusing `src/gitlab/retry.ts` as it stands would retry `500` and 52x, add no jitter, and miss a `503` answered as a response.** Check: a timeout, a `429`, a `502`, a `503` and a `504` are retried; a `404` and a `500` answer once; waits sit near 2 s then 8 s within 1 s of jitter; one classifier serves every report read and no report script holds a second loop; a `503` on the roster's token-column read, which today throws nothing and reads `unknown`, is attempted three times before it reads `unknown`. Fallback: keep the report retry classifier separate from the existing helper and change the helper only where a deliberate status change is agreed.
- **A retry that wraps `fetchFn` would re-send the timed-out attempt's already-aborted signal.** `gitlabFetch` builds `signal: AbortSignal.timeout(...)` inside the `init` it hands to `fetchFn` (`src/gitlab/http.ts:172`), so an attempt built from a prepared `init` (a wrapping `fetchFn` that re-passes it) fails again at once on attempts two and three: the signal has already fired and the read never gets its second chance. Check: a read that times out on its first attempt and answers on its second resolves, driven by a fake fetch that honours `init.signal` (rejects when that attempt's signal aborts, answers only while it has not) — the shared `answer()` stubs ignore the signal and would pass even with a reused one; each attempt's init carries a signal distinct from the previous attempt's. Fallback: build the request and its timeout per attempt in the retry rather than reusing an `init` across attempts.
- **An outage must not turn the retry into a per-project multiplication.** `webhook-deliveries` reads 158 projects at concurrency 6 after the group listing and catches each project's failure as `unread`. Check: a fake failing every call ends the report non-zero after three attempts on the group listing and reads no project's hooks; one timed-out project read recovered on retry leaves the report green with one trace line. An outage that starts after the group listing still multiplies: each project read absorbs three 30-second attempts and about 10 seconds of waits before it counts `unread`, taking the run from about 15 minutes to about 45 with the same lines and exit code. Check for that case: a fake that answers the group listing and fails every project read ends with one `unread` line per project after three attempts each, and once a project read exhausts its retries on a transient answer the run's remaining reads make one attempt. Fallback: bound the retry per report run rather than per read — after the first read that exhausts its attempts on a transient answer, the rest of that run's reads are attempted once.
- **Retry trace lines and failure messages must not leak the credential.** An injected fetch or transport error can echo request details. Check: a token sent in the auth header does not appear in a retry trace line or the final failure message. Fallback: scrub the token from the error text before it is printed.

## Dependencies

None. The two tasks share no code and neither blocks the other.

## Approach

Put the retry rule for report reads in one place on the shared read path these reports already use, with an explicit opt-in so non-report callers and every write keep one attempt. Keep the retryable set to timeouts and `429`/`502`/`503`/`504`, classify both thrown errors and non-ok responses below the readers that swallow a status (so the roster's token column is covered), and take the sleep and trace sink from injectable options so the existing injected-fetch seam tests timing and lines without real waits. Each attempt builds its own request budget, so the aborted signal of a timed-out attempt never reaches the next one. Once a report's read exhausts its retries on a transient answer, that run's remaining reads make one attempt, so a mid-run outage does not multiply the retry across every project. Rejected: wrapping each report script in its own retry, which would drift apart and retry a whole report's side effects; and a blanket retry on every GET, which would delay relay and console reads.

## Acceptance criteria

- Given a nightly report's GitLab read times out or answers `429`, `502`, `503` or `504`, when it is retried, then it is attempted at most three times with about 2 seconds before the second and about 8 seconds before the third, each wait jittered by up to 1 second; a later success lets the report complete normally.
- Given the first attempt's 30-second signal aborts, when the second attempt is made, then it runs under a fresh 30-second signal and can still succeed; no attempt is sent with a signal an earlier attempt aborted.
- Given a retry is scheduled, when it happens, then the report's trace prints one line naming the call, the attempt number, the failure and the wait.
- Given all three attempts fail, when the read gives up, then the caller sees the failure it sees today: where that read already ends the job, it exits non-zero with a message naming the call, the number of attempts and the last failure; where the report catches it per project, the report still prints its `unread` line or `unknown` token column once, after the three attempts.
- Given a GitLab GET answers `404`, `500` or another non-transient status, then it is attempted once and fails as today.
- Given any GitLab write in a report (issue create or edit, comment, relay re-drive POST, label or merge request mutation) is refused with a retryable status or times out, then it is attempted once and never retried.
- Given any of `stalled-merges`, `webhook-deliveries`, `default-branch` or `identity-roster`, its GitLab reads get the rule from one shared read path, and no report script holds its own retry loop or status list.
- Given the group listing in `webhook-deliveries` fails on every attempt, then the job exits non-zero after those attempts and reads no project's hooks; a single project read that times out and succeeds on a later attempt leaves the report green with one trace line; an outage after the listing costs one retried read, not one per project.
- A GitLab token never appears in a retry trace line or a final failure message, and the rest of each report's lines, issue and re-drive ledger and exit semantics are unchanged.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass. Direct cases at the injected fetch seam cover: a timeout once then success driven by a fake fetch that honours `init.signal` — its first attempt hangs until that attempt's signal aborts and its second answers `200` under a different, un-aborted signal, which the shared `answer()` stubs that ignore the signal cannot show; a timeout on every attempt; `503` then `200`, both where the call throws and where it returns a response the reader swallows (the roster's token column); `404` and `500` answering once; a write refused with `503` attempting once; one trace line per retry naming call, attempt, failure and wait; the final failure naming call, attempts and last failure; sleeps near 2 s then 8 s within 1 s of jitter; a token in the auth header absent from trace and failure lines.
- Report-level cases cover a failed group listing in `webhook-deliveries` exiting non-zero after three attempts with no project read, a project read recovered on retry leaving the report green with one trace line, and an outage that starts after the listing: every project reading `unread` with one retried read and today's green exit. Each of the four nightly reports' suites is green with unchanged output apart from the retry line.
- The existing GitLab HTTP, relay and console suites stay unchanged and green; a search of the report scripts shows no retry loop or transient-status classifier outside the shared read path.

## Open decisions

None.
