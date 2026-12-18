---
title: A refused webhook delivery is counted and never re-driven
kind: spec
mr_iid: 316
---
# A refused webhook delivery is counted and never re-driven

Steward review, 2026-12-18 (pipeline `20661`, scheduled 02:03 UTC). Tonight's `stalled-merges` and
`cleanup-projects` jobs were read first, then the seven days to 2026-12-17, every open `kit::*`
merge request, and the sessions and hook events behind the 17 December relay failures.

## Problem Statement

GitLab does not retry a webhook delivery that its receiver answered with an error, or that never
reached the receiver. The nightly [webhook-deliveries report](../../../scripts/report-webhook-deliveries.ts)
reads those failed deliveries from GitLab's hook history for every enrolled project, counts them,
and exits zero. Its own header says each one is "a lost label edge, merge cleanup or pipeline
wake"; nothing acts on any of them.

On 17 December between 02:17 and 02:26 UTC the relay answered `503 no available server` for nine
minutes and `internal error` before and after. The 18 December report (job `104434`) counted:
`webhook-deliveries: slopkit/agency hook=47 refused=17 (503 x11, internal error x5, 502 x1) kinds=merge_request_hooks x11,pipeline_hooks x4,note_hooks x1,push_hooks x1 newest=2026-12-17T05:04:18Z mr=!314,!245,!288,!248,!265`,
and 21 refused deliveries across five projects, including one pipeline hook in each of four other
projects at 05:04–06:04 UTC, the minute their schedules fire.

One of those refusals was a wake nobody got. `!314` was retyped to a task and implemented on
17 December; the developer moved it to `status::ready-for-review` at 02:22:59 UTC. GitLab's failed
event `85531` records the label change (`status::in-progress` → `status::ready-for-review`) at
02:23:03Z with response `503`. No reviewer session existed for 23 hours: the review start note is
02:05:46 on 18 December. The only reason the review started at all is the separate
`stalled-merges` job: its 18 December run printed `lane !314 status::ready-for-review reviewer 23h`
and `redrive !314 status::ready-for-review reviewer sent` at 02:04:28, and the reviewer approved at
02:06:05. That recovery exists only for the maintenance project's own open work merge requests
after twelve hours. The other 106 projects have no `stalled-merges` job, and a refused label edge
there is lost for good.

`!314` also shows the cost of the relay's other behaviour: `stalled-merges` exists to recover a
stall the fleet cannot see anywhere else, and for one night it was the only actor. Its ledger and
cap are the right owner for this project's own work merge requests; they should stay the owner.

## Solution

A refused merge-request label-edge delivery becomes one re-drive the next morning, through the
relay's existing guarded re-drive route, in every project the nightly webhook report covers except
the maintenance project whose `stalled-merges` job already owns its work merge requests. A role
named by the refused label change gets the same prompt, guards and session as any other nightly
re-drive, and a merge request that has moved on, a person holds, or whose role already reported is
not woken. The report's trace names each refused candidate and what happened to it; the job stays
green and its existing counts stay unchanged.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one candidate extractor and one bounded POST per candidate inside the existing report,
  reusing the existing re-drive route and its guards; no new route, store or secret.

## User Stories

1. As a maintainer of an enrolled project other than the maintenance project, I want a refused
   `status::*` label change on my merge request to be re-driven the next night, so one relay 503
   does not leave the lane waiting on a person who has not noticed.
2. As the role woken by that re-drive, I want the same prompt, current-state checks and live-session
   guard as the nightly re-drive, so I am not woken on a merge request that moved, that a person
   holds, or where another session is already working.
3. As the person reading the night's trace, I want each refused candidate named with its project,
   merge request, role, event and outcome, so a night that drove a refused edge is distinguishable
   from a night that only counted it.
4. As a maintainer of the maintenance project, I want its `stalled-merges` ledger to remain the
   only driver of its own open work merge requests, so one waiting period never spends two wakes.

## Implementation Decisions

**What counts as a candidate.** Only a failed delivery from a relay hook whose event is a merge
request update that changed a `kit::*` or `status::*` label. The event's label list after the
change names the role through the same label rule the relay and the nightly stall report use. A
label set that names no agent role (a spec at `status::ready`, for instance), or that carries
`human::question` or `status::blocked`, is not a candidate. A candidate whose merge request notes
cannot be read is not driven either: an unreadable report-note history cannot prove the role has
not already answered, and the trace names the skip. Every refusal is still counted and printed
exactly as today; a candidate adds one outcome line beside the counts.

**A re-drive, not a resend.** GitLab's resend endpoint replays the logged request body, with its
old labels. The relay's ordinary delivery path resolves the role from that snapshot and its trigger
path deletes and recreates an existing session when Rig answers 409, so a stale or duplicate
delivery can wipe a live session. The existing re-drive route instead re-reads the merge request,
its labels and history, the person and live-session guards, and composes its own prompt. It is the
one safe action a holder of the webhook token may take.

**One owner per waiting period.** The project the report runs in is the project whose open work
merge requests the `stalled-merges` job already scans and drives, and whose issue carries the
attempt ledger and the three-wake cap. The report leaves that project's candidates to it and drives
every other project's. The project is named as an explicit exclusion in the trace, not silently
dropped.

**A candidate whose work was already done is skipped.** A candidate is not driven when the role
named by the refused label set has already written a report note after the refused delivery, the
same report-note test the lane question uses; the role that already ran is not asked twice. This
also keeps a second run on the same night from driving a role that has answered.

**Bounded.** Candidates are deduplicated by project, merge request and role, newest event first,
and a run drives at most three, the same ceiling as the nightly re-drive. Candidates past the cap
are named as deferred rather than dropped. The relay's live-session check remains the final guard
against a duplicate wake.

**What the report needs.** The relay's URL and the group webhook token the stall report already
uses, both group values; no new secret. When either is absent the report still reads and counts
everything and prints `cannot act` with the missing name instead of pretending it drove.

**No label, merge or status write.** The report writes nothing to the merge request; its only
writes are the re-drive requests and its own trace lines.

## Testing Decisions

The report's existing fake-GitLab harness is the seam: it already stubs projects, hooks and failed
events and captures every requested URL and printed line. Extend those tests with failed event
payloads that carry a label change:

- a failed merge-request label update in another project produces one POST to the relay's re-drive
  route with `{projectId, mrIid, role}`, and a traced outcome line;
- a description-only update, a refused edge whose labels name no role, a person-held merge request,
  a duplicate event for the same project/merge request/role, a candidate in the maintenance
  project, and a candidate whose role already reported after the event produce no POST and are
  named in the trace;
- candidates past the cap are printed as deferred; a refused, skipped or unavailable relay answer
  becomes a traced line, and the job still exits zero;
- with no relay URL or token the existing lines still print and the report says it cannot act.

The relay re-drive route's own tests already cover its current-state, person and live-session
guards; no new relay route or route test is introduced. The existing hook-summary and output
tests stay as they are, so tonight's counting line remains byte-for-byte unchanged.

## Out of Scope

- Resending the original webhook body through GitLab's resend endpoint. Stale labels and the
  relay's duplicate-session behaviour make a raw replay unsafe; the guarded re-drive is the action.
- Re-driving refused pipeline, note, push, merge or close deliveries. A merge split bypasses the
  preflight latch, a push sync projects the tree of the pushed ref (the duplicate-owner fix `!312`
  is still open), and a pipeline result unlocks the latch by design; each needs its own guard
  before it can be driven automatically.
- The maintenance project's own open work merge requests; the `stalled-merges` job and its ledger
  remain the only driver there.
- The relay's CPU, memory and replica settings. The 17 December outage's root cause is not proven
  from this seat; this change recovers a refused edge regardless of what refused it.
- Changing the webhook-deliveries report's counting, its green-on-findings rule, the stalled-merges
  close rule (`!305`), the duplicate-owner fix (`!312`), or any label, status or merge gate.

## Further Notes

- **No new fleet lane.** All 107 enrolled projects already have their hooks read by this one report
  with the group token; the relay's re-drive route accepts any project id, and a role's PAT is
  forwarded by the relay on create. One job in one project can therefore serve every other project.
- **Why this is not redundant with `stalled-merges`.** The stall report's second question finds a
  role that never ran on an open work merge request in the maintenance project only, after twelve
  hours, and records its attempt in issue `#6`. It cannot see another project's merge requests. The
  webhook report is the only nightly reader of every project's refused deliveries; until this
  change it read the event's `request_data` only far enough to print the merge-request numbers and
  then discarded it.
- **Priority:** P1. The 17 December window refused 21 deliveries in five projects in one day, and
  the one recovery was a different job's accident in a single project.

## Sources

- GitLab Docs, "Webhooks" — failed deliveries are kept in Recent events for two days, `internal
  error` is the failed-delivery status, a webhook that fails four consecutive times is
  temporarily disabled (extending up to 24 hours), and a request can be resent with its original
  data and Idempotency-Key. https://docs.gitlab.com/user/project/integrations/webhooks/
- GitLab Docs, "Project webhooks API" — `GET /projects/:id/hooks/:hook_id/events` filters by
  status and returns each delivery's `request_data`; `POST /projects/:id/hooks/:hook_id/events/:hook_log_id/resend`
  resends a logged event from the past seven days, cannot resend an event whose body was not
  logged, and is rate-limited to five requests per minute per user per project.
  https://docs.gitlab.com/api/project_webhooks/
- Kubernetes Documentation, "Controllers" — a control loop acts on the difference between current
  and desired state, not on an event. https://kubernetes.io/docs/concepts/architecture/controller/
- Anthropic, "Building effective agents" — start with the simplest solution that works and ground
  each step in the environment's real state. https://www.anthropic.com/research/building-effective-agents
