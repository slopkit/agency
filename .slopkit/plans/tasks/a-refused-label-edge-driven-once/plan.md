---
title: A refused label edge is driven once the next night
status: "status::draft"
kind: task
spec: steward-a-refused-delivery-never-re-driven
source_mr_iid: 316
split_from_mr_iid: 316
mr_iid: 323
---
# A refused label edge is driven once the next night

**Outcome:** the nightly webhook-deliveries report turns a refused merge-request label edge in any enrolled project other than the maintenance project into one guarded re-drive through the relay's existing re-drive route, bounded to three per night. Every refusal is still counted and printed exactly as today, and each candidate's outcome appears beside the counts.
**Spec:** `.slopkit/specs/steward-a-refused-delivery-never-re-driven/SPEC.md`, user stories 1 to 4 and the implementation decisions.

## Problem and evidence

The nightly [webhook-deliveries report](../../../scripts/report-webhook-deliveries.ts) reads every relay hook's failed deliveries from GitLab's hook history, counts them by status, kind and merge request, prints one line per project, and exits zero. Nothing acts on any of them: `summarizeHook` reduces failed events to counts and up to eight merge-request numbers and discards the rest of `request_data`.

On 17 December between 02:17 and 02:26 UTC the relay answered `503 no available server` for nine minutes; the 18 December report (job `104434`) counted 17 refused deliveries in `slopkit/agency` and 21 across five projects. One was a real wake: merge request `!314` moved to `status::ready-for-review` at 02:23:03Z and GitLab recorded that delivery as failed event `85531`. No reviewer ran for 23 hours; the review started only because the maintenance project's `stalled-merges` job has its own twelve-hour re-drive and ledger for that one project. The other 106 projects have nothing.

GitLab's own resend endpoint is not the recovery: it replays the logged body with the old labels, and the relay's ordinary delivery path resolves the role from that snapshot and can delete and recreate an existing session on a 409. The safe action already exists as the relay's `POST /api/redrive` route, which re-reads the merge request, its labels, history and live session before it dispatches anything.

## In scope

- A refused delivery from a relay hook is a candidate only when its event is a merge-request update that changed a `kit::*` or `status::*` label. Pipeline, note, push, merge and close refusals stay counted only.
- The role comes from the event's label list after the change, through the same label rule the relay and the nightly stall report use. A label set that names no agent role, or that carries `human::question` or `status::blocked`, is not a candidate and is named in the trace as skipped with that reason.
- The maintenance project — the report's own CI project (`CI_PROJECT_ID`), the one whose open work merge requests `stalled-merges` owns — is excluded by numeric id: its candidates are printed as left to `stalled-merges`, never driven. When that id is absent or names a project the group listing does not contain, no project is treated as excluded, the report drives nothing and says it cannot tell which project is its own.
- A candidate whose role has already written a report note on that merge request at or after the refused event is skipped and named. The report-note test is the one the nightly lane question uses (`roleDidWorkSince`), so a note from another role or the relay's own dispatch-failure note does not count and a relay failure note after the event does not suppress the drive.
- A candidate whose merge request notes cannot be read is skipped and named as unreadable, and the run continues.
- Candidates are deduplicated by project, merge request and role, newest event first. A run drives at most three, the same ceiling as the nightly re-drive; candidates past the cap are printed as deferred rather than dropped.
- Each driven candidate sends one request to the relay's existing re-drive route naming only project, merge request and role, using the relay URL and group webhook token the stall report already reads. The route's current-state, person and live-session guards remain the final refusals; a refused, skipped or unavailable relay answer is a traced outcome line, not a failed job.
- When the relay URL, token or maintenance project id is absent the report still reads and counts every project as today and prints that it cannot act, naming the missing variable. Nothing is driven. That line appears only when there is at least one candidate to drive, so a quiet night prints nothing new.
- Each candidate outcome line is one line naming project, merge request, role, event and outcome or reason; whitespace in a relay reason is folded so a multi-line answer cannot split the trace. The webhook token never appears in any line.
- The existing per-project count lines, the summary line, the exit-zero-on-findings rule and the unread-hook lines stay byte-for-byte unchanged. Candidate outcome lines are additional lines.

## Out of scope

- Resending the original webhook body through GitLab's resend endpoint.
- Re-driving refused pipeline, note, push, merge or close deliveries.
- The maintenance project's own open work merge requests, its ledger and its three-wake cap.
- Any change to the relay's re-drive route, its guards, the relay's recovery or its resource settings.
- Any label, status, merge, draft or description write on a merge request by this report.
- Changing the stalled-merges close rule (`!305`), the duplicate-owner push fix (`!312`), or any other CI job.

## Risks and unknowns

- The event body's shape varies with the GitLab version and with whether the event is a merge-request hook or a note hook that embeds a merge request. The check must read the label change from the event's own payload and skip anything it cannot read rather than guess; the check is a fake-event test for each shape the report sees today, plus a real failed-event payload from hook history as the fallback fixture.
- Reading merge-request notes for every candidate can fan out into many API reads on a busy night. Candidates are bounded by the dedupe and the cap before any note read, and the check that exposes a fan-out is a night with many candidates counting the requested URLs. Fallback: read notes only for candidates inside the cap.
- The maintenance project can be absent from the group listing or the report can run outside CI. When the maintenance project identity is unreadable, no project is silently treated as excluded and the report says it cannot tell which project is its own; the fallback is to drive nothing that night rather than double-drive the stalled-merges lane.
- The relay route answers refusals in its response body rather than as an HTTP error. A test that only checks the status code would miss a refusal; the check is a refused-answer fixture whose reason must reach the trace.
- The relay request carries the group webhook token and the trace prints the relay's reason text. The request body stays limited to project, merge request and role; the token never reaches a trace line, and a reason is folded to one line before printing so a relay answer cannot forge a second outcome line or split the output.

## Dependencies

None. `POST /api/redrive`, its request shape, the endpoint derivation (`redriveEndpoint`) and the report-note test (`roleDidWorkSince`) all exist on `main`; the group variables `KIT_WEBHOOK_URL` and `KIT_WEBHOOK_TOKEN` and `CI_PROJECT_ID` already reach the scheduled `webhook-deliveries` job, so no new secret or CI variable is needed. The open `!312` push-sync spec touches a different refused-delivery kind and does not gate this.

## Approach

Keep the report's two halves apart: reading and counting stays as it is, and recovery is a second step that collects candidates while the existing read runs, then decides and sends after every project is counted. The pure decision (which failed events are candidates, which are excluded, skipped or deferred, in what order) is a small module that takes failed events and answers candidate keys and skip reasons, so each rule is a unit test rather than a live query; the report shell composes it with the relay request helper the stall report already uses and the label and note rules the relay already exports. Candidate outcome lines share one prefix and name project, merge request, role, event and outcome so a night that drove an edge reads differently from one that only counted it. The summary line is untouched; the candidate lines follow the per-project counts and precede the summary.

Rejected: driving while each project is read. The dedupe and the three-request cap are fleet-wide, and a decision made per project could spend the night's three requests on the first project alphabetically.

## Acceptance criteria

- A refused merge-request label update in another project that names a role through its post-change labels produces one request to the relay's re-drive route for that project, merge request and role, and one outcome line naming the project, merge request, role, event and answer.
- A refused delivery that is not a `kit::*` or `status::*` label change, or whose labels name no agent role, or one whose labels carry `human::question` or `status::blocked`, produces no request and one trace line naming the skip reason.
- A candidate in the maintenance project produces no request and a trace line naming it as left to the stalled-merges job.
- A candidate whose role already wrote a report note at or after the refused event produces no request and a trace line naming the skip; a note from another role, or the relay's dispatch-failure note, does not suppress the drive.
- A candidate whose merge-request notes cannot be read produces no request and a trace line naming the skip; the remaining candidates are still decided and the job still exits zero.
- Two refused events for the same project, merge request and role produce at most one request, and the newest event is the one named.
- With four or more candidates a night, at most three requests are sent, the newest first, and the rest are each printed as deferred with no request.
- A relay answer refusing or skipping the re-drive, or an unreachable relay, produces one trace line with its reason folded to a single line and the job still exits zero; the webhook token appears in no line.
- With no relay URL, no webhook token or no maintenance project id, every existing count and unread line still prints unchanged, a line says the report cannot act and names the missing variable, and no request is sent. A night with no candidates prints no candidate, cannot-act or cannot-tell line.
- When the maintenance project id is absent from the group listing, no request is sent and a line says the report cannot tell which project is its own.
- On a night with refused deliveries, the existing hook lines, the totals line and the exit code are identical to today's output with the candidate lines removed.

## Proof

- The report's existing fake-GitLab harness covers every acceptance criterion above: a refused label update in another project producing one re-drive request and its outcome line; each non-candidate reason; the maintenance-project exclusion and the unidentifiable-maintenance-project case; the already-reported note and the two notes that do not count; an unreadable notes read; duplicate events collapsing to the newest; four candidates capped to three with one deferred; a refused response (including a multi-line reason), an unreachable relay, and the missing URL, token or project-id case; and a quiet night whose output is byte-for-byte today's. Extend that harness rather than adding a new one, and assert the token never appears in captured output.
- The existing `summarizeHook` and output tests and the summary-line assertions pass unchanged, proving tonight's counting line is byte-for-byte the same.
- The next scheduled webhook-deliveries job on `main` prints only the same count lines, plus any candidate lines for that night.
- The relay's re-drive route tests still cover its own current-state, person and live-session guards; no route test is added or changed.

## Open decisions

None.
