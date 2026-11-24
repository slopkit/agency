---
title: A stall the nightly names gets one re-drive, then a person
status: "status::draft"
kind: task
spec: steward-a-stall-nobody-re-drives
source_mr_iid: 250
split_from_mr_iid: 250
mr_iid: 251
---
# One re-drive for a stall the nightly names, then a person

**Outcome:** a lane finding that names a role gets one re-drive wake for its waiting period, the ledger records what that attempt did, and a second night on the same clock names the merge request as needing a person instead of dispatching again.
**Spec:** `.slopkit/specs/steward-a-stall-nobody-re-drives/SPEC.md`.

## Problem and evidence

The nightly report reads the board and writes it down. Its own header says so: "It never touches merge
requests: no merge, no MR comment, no relabel. The only writes are the issue it owns." On 2026-11-24 the
same two merge requests appear in issue #6 for the fourth consecutive night, and only the age moves:

```text
lane !239 status::approved documenter 115h
lane !244 status::ready developer 71h
```

Both sessions ended after their last event with work left on the branch, so the relay has nothing to react
to: it wakes on a label move, a human comment or a pipeline result. `!239`'s documenter wrote "Merging !239
once its pipeline is green" at 06:36:57 on 2026-11-19, pushed `a2823abb` sixteen minutes later and stopped;
the pipeline it waited on had failed 54 seconds before the note. `!244`'s branch is finished and its status
never left `status::ready`.

Asking again by hand does not help either. The dispatch preflight (`src/agent-ci/preflight.ts`) finds the
role's own note with no human write since and skips, which is the loop guard doing its job. The one unlock
that exists is an explicit request (`requestedByOperator` in `src/relay/types.ts`); the report can produce
none, and no scheduled job holds a role's credential to prompt a session itself — the documentation sweep
`dispatchDailySession` carries the documenter's own create env, a shape that does not generalise to ten roles.

## In scope

- A finding the report already produces — a status label naming a role, an age, no `human::question`, no
  `status::blocked` — yields at most one re-drive request per waiting period per UTC night. The waiting
  period is the project, the merge request, the role and the newest `add` of the status label the merge
  request still carries. The age is not part of it.
- A finding whose key already carries an accepted attempt from an earlier night sends nothing and gets a
  line saying the merge request needs a person. Nothing is attempted for that key until the clock moves.
- A second run of the job on the same UTC night sends nothing for a key it already handled that night,
  whatever the first run's outcome was.
- The ledger in the staleness issue carries the attempts beside the lane list: for each key, the clock, the
  night and the outcome. A description written before this ships reads as no attempts, not as unjudged.
- A key whose role has a live session (`running`, `creating`) for that merge request is skipped for the
  night with a line saying so, and the skip is not an attempt: the next night tries again.
- A request the relay refuses is a line in the trace and in the ledger, and it burns no escalation: the
  next night tries again.
- The night's batch is capped, and findings past the cap get a line saying they were deferred.
- The relay accepts a re-drive request naming project, merge request and role, gated by the same webhook
  token the CI jobs already carry, builds the wake through the context path a label-driven wake uses with
  the already-posted latch unlocked, re-checks on arrival that nobody holds the merge request and no
  session is live, and answers a refusal with its reason.
- The re-drive's prompt names the status label, when it was set, and that the wake comes from the nightly
  re-drive rather than from a person. Its markers land on the merge request, since no comment carries them.
- The re-drive writes no status label, merges nothing, undrafts nothing, and applies no `human::question`.
- When the relay's URL or the webhook token is unset, the report still reads and files its ledger, exits 0,
  and says in the trace and in the ledger that it cannot act.
- The night's line reports how many findings were driven, skipped, escalated and deferred.

## Out of scope

- Merging or fixing `!239` and `!244` by hand. The first night after this ships re-drives them like any
  other finding.
- The lane rule itself: the horizon, what counts as a role, the age arithmetic.
- `!244`'s own change, waking a docs merge request's owner on a red pipeline.
- The publish lane's trace cap and the current run of timed-out publishes.
- Any label write from the scheduled job, including `human::question`.
- Re-driving a `kit::spec` at `status::ready`, which waits on a person by rule.
- Why `test-integration` failed on `!239` and `!246`.

## Risks and unknowns

**The skip needs a live-session fact the job may not be able to read.** The job holds the webhook token,
not a runtime credential, so it cannot ask the runtime which sessions are busy. Check: a night whose
finding has a live session sends nothing and records no attempt, whichever component answers. Fallback:
let the relay's refusal carry the fact ("session running") and record it as a skip rather than an attempt,
so the behaviour is the same and the job needs no new credential.

**A night that only escalates must not comment on the issue.** `syncStallIssue` comments when the finding
set changes and rewrites the description when only the markers differ. Check: two consecutive nights with
identical findings, the second escalating, update the description and add no note. Fallback: keep the
attempts marker out of the comparison that decides a comment, the way `merged-with-status` and `lanes`
already sit beside the stall key.

**Where the attempt is recorded decides whether a crash burns an escalation.** Recorded before the request,
a job that dies mid-flight escalates a stall nobody drove. Check: a request that throws after the relay
accepted it leaves no attempt, so the next night drives it again. Fallback: record only accepted answers;
an unrecorded night costs one more night, never a burnt attempt.

**The re-drive reuses a flag that means "the operator said so".** Reusing it puts the operator's name on
a nightly wake in the preflight log. Check: the trace names which explicit request unlocked the run and
the prompt says nightly. Fallback: a separate field on `AgentWork` that maps to the same preflight unlock.

**The report writes its own issue, and bot writes must wake nothing.** The access-token rule already stops
an issue write from starting a pipeline; the wake half is new surface. Check: a run that rewrites the
description and adds a note starts no pipeline and dispatches no session.

**A second run in one night sees a different finding order.** Findings sort by age, which moves, so the
cap cannot be honoured by ordering alone. Check: a manual run later the same night sends nothing, because
the decision reads the ledger's night for the key rather than a position in a list.

## Dependencies

None blocking. `KIT_WEBHOOK_URL` and `KIT_WEBHOOK_TOKEN` already reach the group's CI jobs, so no new
credential and no relay secret. The attempt record is the tracker description, so there is no migration.

One merge request on purpose: a job that names intents with no sender is dead code, and a relay route no
reader calls is unreachable.

## Approach

The decision joins the lane module's existing shape. `unstartedLanes` already returns findings plus the
records it could not judge; the re-drive is a second pure pass over the same findings and last night's
attempts, returning intents, escalations, skips and deferrals. Keeping it beside the rule means the
fixtures that already build lane candidates answer the new questions, and the cases the spec names are the
existing suite's next tests rather than a new seam.

Attempts live in the tracker description as their own marker in the family that already holds
`<!-- stalls:… -->`, `<!-- lanes:… -->` and `<!-- merged-with-status:… -->`. A night reads them from the
description it already reads and writes them with the ledger it already writes: no new store, and a
description with no attempts marker reads as "no attempts" — the same rule the lane marker needed when it
shipped.

The relay side is one new request on the HTTP surface it already serves CI on, gated like `/api/events`
with the webhook token. It builds an `AgentWork` with the explicit request set and a prompt prefix naming
the waiting period, then enters the existing dispatch path, so the trigger, session env, cold-start and
wake markers are the code that already exists. The guard re-check belongs in the route, before dispatch,
because dispatch itself holds no label or session policy.

Rejected, as the spec argues: re-adding the status label so the webhook wakes the role (a scheduled job
faking a human handoff, and a write the preflight skips as a bot's), relaxing the preflight's own-note
rule (a nightly loop), and the job prompting sessions with each role's PAT.

## Acceptance criteria

- A night with one unmoved finding whose key has no attempt produces one request, and the ledger records
  that key's clock, night and outcome.
- The same finding the next night, with that attempt on the same clock, produces no request and one line
  naming the merge request as needing a person.
- A second run of the job the same night produces no request for that key, whether the first run sent,
  skipped or was refused.
- A finding a person holds (`human::question`, `status::blocked`) or one whose status label names no role
  produces no request and no ledger line.
- A finding whose role has a live session produces no request and a line saying it was skipped, and the
  next night tries it again.
- A request the relay refuses produces a line naming the refusal, and the next night tries again instead
  of escalating.
- A night with more findings than the cap drives the cap, names the rest as deferred, and the next night
  treats a deferred finding as untried.
- A description written before this ships, carrying a lane list and no attempts, reads as no attempts: the
  first night after it ships drives every finding once.
- With the relay URL or the token unset the report files its ledger, exits 0, and says in the trace and in
  the ledger that it cannot act.
- A re-driven wake names the status label, when it was set and that it came from the nightly, and its
  👀/✅ markers appear on the merge request.
- A re-driven wake writes no label, merges nothing, undrafts nothing and applies no `human::question`.
- A night's trace line reports driven, skipped, escalated and deferred counts.

## Proof

- `npm test` with the new cases in the lane report, the stall-issue ledger and the relay suites: the intent
  matrix (no attempt, earlier-night attempt, same-night attempt, person-held, roleless), the live-session
  skip, the refused request, the cap and its deferrals, the attempts marker surviving a description
  rewrite, and a description written before this ships reading as no attempts.
- `npm run check:types` and `npm run lint`.
- The relay's refusal path replayed against the stubbed trigger: a live session and a bad token each answer
  with their reason and leave labels, description and draft state untouched.
- After deploy, the next 02:03 schedule's trace: `redrive: driven=… skipped=… escalated=… deferred=…`, and
  the staleness issue's description carrying an attempts marker for the keys it drove.
- A manual run of the same job later that night shows `driven=0` plus a line per key saying it was already
  attempted.

## Open decisions

- The cap. The spec says a small single-digit number; this plan takes 3. Say if you want another number.
- Whether an escalation also adds a note to the issue or only lives in the description and the trace. The
  plan keeps it out of the thread, because the finding set did not change.
