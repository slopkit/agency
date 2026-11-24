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

**Outcome:** a lane finding that names a role gets one re-drive for its waiting period, the ledger in
the staleness issue records what that attempt did, and a second night on the same clock names the merge
request for a person instead of dispatching again.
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
none. The scheduled dispatchers that do exist (`dispatchDailySession`) each carry one role's own create
environment for one long-lived session, a shape that does not generalise to ten roles and ten merge
requests.

The relay already answers a CI job on one token-gated route (`/api/events`, which fails closed when
`KIT_WEBHOOK_TOKEN` is unset), so the job has a way to talk to the relay today. Nothing on that route can
ask for a wake.

## In scope

- A finding the report already produces (a status label naming a role, an age past the lane horizon, no
  `human::question`, no `status::blocked`) yields at most one re-drive request per waiting period per UTC
  night. The waiting period is the project, the merge request, the role, and the newest `add` of the status
  label the merge request still carries. The age is not part of it.
- A finding whose key already carries an accepted attempt from an earlier night sends nothing and gets a
  line saying the merge request needs a person. Nothing is attempted for that key until the clock moves.
- A clock that moves starts a new wait: a re-driven role that writes and hands the merge request on (the
  status label removed and re-added, or a later status added) produces a new key, which may be driven once
  in its own right. The old key's record is not reused.
- A second run of the job on the same UTC night sends nothing for a key it already handled that night,
  whatever the first run's outcome was.
- The ledger in the staleness issue carries the attempts beside the lane list: for each key, the clock, the
  night it was attempted and the outcome. A description written before this ships reads as no attempts, not
  as unjudged.
- The ledger keeps only the attempts whose keys tonight's findings still hold. A key that no longer appears
  is dropped, so the description does not grow for months on merge requests nobody reads any more. Dropping
  a key can cost it one further drive later; it can never cause an escalation.
- A finding whose role has a live session (`running`, `creating`) for that merge request is skipped for the
  night with a line saying so, and the skip is not an attempt: the next night tries again.
- A request the relay refuses is a line in the trace and in the ledger, and it burns no escalation: the next
  night tries again. A relay that does not answer at all is the same case, bounded so the night cannot hang
  on it.
- A candidate nobody could judge (unreadable label history, unreadable notes, a status with no recorded
  `add`) is never re-driven and records nothing. It keeps counting in the night's unjudged total.
- The night's batch is capped, and findings past the cap get a line saying they were deferred. A deferral is
  not an attempt.
- The relay accepts a re-drive request naming project, merge request and role, gated by the same webhook
  token the CI jobs already carry, builds the wake through the context path a label-driven wake uses with
  the explicit-request latch unlocked, re-checks on arrival that no person holds the merge request and no
  session for that role and merge request is live, and answers a refusal with its reason.
- The re-drive's prompt names the status label, when it was set, and that the wake comes from the nightly
  re-drive rather than from a person. Its markers land on the merge request, since no comment carries them.
- The re-drive writes no status label, merges nothing, undrafts nothing, and applies no `human::question`.
- When the relay's URL or the webhook token is unset, or the URL does not carry a hook path to derive the
  base from, the report still reads and files its ledger, exits 0, and says in the trace and in the ledger
  that it cannot act.
- The night's line reports how many findings were driven, skipped, escalated and deferred, and how many of
  the driven were refused.

## Out of scope

- Merging or fixing `!239` and `!244` by hand. The first night after this ships re-drives them like any
  other finding.
- The lane rule itself: the horizon, what counts as a role, the age arithmetic.
- `!244`'s own change, waking a docs merge request's owner on a red pipeline.
- The publish lane's trace cap and the current run of timed-out publishes.
- Any label write from the scheduled job, including `human::question`.
- The preflight's own-note rule, the existing `/api/events` route, and the console's session.
- Re-driving a `kit::spec` at `status::ready`, which waits on a person by rule.
- Why `test-integration` failed on `!239` and `!246`.

## Risks and unknowns

**The attempt is written after the request, so a crash costs one more night.** The ledger is written once,
at the end of the night, with the findings. A job that dies between an accepted request and that write
leaves no attempt, and the next night drives the same key again. Check: a case where the ledger write
throws after the relay accepted leaves no attempt recorded, and the next night's decision is a drive, not an
escalation. Fallback: none needed, since the failure mode costs a night and never a burnt attempt.

**The relay's URL is a hook URL, not a base.** The group value is
`https://relay.slopkit.dev/hooks/gitlab`, and a child project may override it. The base is that value up to
`/hooks/`, and a value with no `/hooks/` segment is "cannot act" rather than a guess at the host. Check: a
run with the value unset, a run with a hook-shaped value and a run with a host-only value; each sends
nothing, and the first and third print the cannot-act line.

**A route that creates sessions is the widest thing the relay exposes to a CI token.** The webhook token
already authorises forged webhook payloads that dispatch sessions, so the re-drive adds no new authority to
its holder. It does bypass the preflight latch, which means the route's own re-check (a person holds the
merge request, a session for that role and merge request is live) is the brake. The request carries project,
merge request and role only and the relay composes the prompt, so a token holder cannot put words in a
role's mouth. Check: a missing header, a wrong token and an unset token all refuse and dispatch nothing; a
body carrying extra prompt or status text is refused rather than merged into the wake; a second request for
a key with a live session answers with the session's state and creates none.

**Where the live-session fact is read changes nothing for the job.** The job holds the webhook token, not a
runtime credential, so it cannot ask the runtime; the relay can, and its dispatch path already knows a
session's state. The skip is therefore the relay's answer, and the job records a skip when the answer says
so. Check: a night whose finding has a live session sends one request, records a skip, and records no
attempt, whichever component answers. Fallback: if the relay cannot read session state for the role, it
answers "unverified" and the job treats that as a refusal, which also tries again tomorrow.

**A night that only escalates must not comment on the issue.** The attempts marker joins the description
harness that already holds the lane list and `merged-with-status`, both of which sit outside the digest that
decides a comment. Check: two consecutive nights with identical findings, the second escalating, rewrite the
description and add no note.

**A re-drive that reuses `requestedByOperator` puts the operator's name on a nightly wake.** The preflight
logs why a run was unlocked. Check: the trace names which explicit request unlocked the run and the prompt
says nightly. Fallback: a separate field on `AgentWork` that maps to the same preflight unlock.

**Findings sort by age, and age moves.** A night's ordering therefore cannot honour the cap; the decision
reads the ledger's night for the key, not a position in a list. Check: a manual run later the same night
sends nothing even though the order changed.

## Dependencies

None blocking. `KIT_WEBHOOK_URL` and `KIT_WEBHOOK_TOKEN` already reach the maintenance jobs; the relay base
is derived from the former, so there is no new variable and no new secret. The attempt record is the tracker
description, so there is no migration and no new store. One merge request on purpose: a job that names
intents with no sender is dead code, and a relay route no reader calls is unreachable.

## Approach

The decision sits beside the lane rule as a second pure pass over the same findings plus last night's
attempts, returning intents, escalations, skips and deferrals. The fixtures that already build lane
candidates answer the new questions, so the cases the spec names extend the existing suite instead of
opening a new one.

Attempts are one more HTML-comment marker in the family the tracker description already carries, read once
at the start of the night and written once with the ledger. That single read and single write is what keeps
the decision consistent with itself: the same description the night read is the one it rewrites, and the
marker stays outside the digest that decides whether the issue gets a comment.

The relay side is one more token-gated route on the HTTP surface the job can already reach, following the
one CI-readable route's gate exactly, including the fail-closed answer when the token is unset. The route
resolves the project, re-checks the guards, builds an `AgentWork` with the explicit request set and a
prompt prefix naming the waiting period, then enters the dispatch path that already exists, so the trigger,
the session environment, cold start and the wake markers are the code that is already proven. The guard
re-check belongs in the route, before dispatch, because dispatch holds no label or session policy.

The request carries no note, so the wake's markers land on the merge request the way any commentless wake
already does.

Rejected, as the spec argues: re-adding the status label so the webhook wakes the role (a scheduled job
faking a human handoff, and a write the preflight skips as a bot's), relaxing the preflight's own-note rule
(a nightly loop), the job prompting sessions with each role's PAT (it would need all ten credentials and
each role's clone rules), and a scheduler inside the relay (the relay has no clock).

## Acceptance criteria

- A night with one unmoved finding whose key has no attempt produces one request, and the ledger records
  that key's clock, night and outcome.
- The same finding the next night, with that attempt on the same clock, produces no request and one line
  naming the merge request as needing a person.
- A re-driven role that moves the status clock before the next night is driven once for the new key, and the
  old key's record does not stand in the way.
- A second run of the job the same night produces no request for that key, whether the first run sent,
  skipped, was refused or got no answer.
- A finding a person holds (`human::question`, `status::blocked`) or one whose status label names no role
  produces no request and no ledger line.
- A finding whose role has a live session produces no request, a line saying it was skipped, and no attempt,
  and the next night drives it.
- A request the relay refuses produces a line naming the refusal, no attempt, and the next night drives it
  again instead of escalating.
- A night with more findings than the cap drives the cap, names the rest as deferred, records no attempt for
  them, and the next night treats a deferred finding as untried.
- A finding nobody could judge produces no request, no ledger line, and still counts as unjudged.
- A description written before this ships, carrying a lane list and no attempts marker, reads as no attempts:
  the first night after it ships drives every finding once.
- The ledger drops the attempts of keys tonight's findings no longer hold and keeps the rest unchanged.
- With the relay URL unset, the token unset, or a URL with no hook path, the report files its ledger, exits
  0, and says in the trace and in the ledger that it cannot act.
- A relay that never answers ends the night with a line for that key, the ledger filed, and exit 0.
- A re-driven wake names the status label, when it was set and that it came from the nightly, and its
  👀/✅ markers appear on the merge request.
- A re-driven wake writes no label, merges nothing, undrafts nothing and applies no `human::question`.
- A night's trace line reports driven, skipped, escalated and deferred counts, and how many drivers were
  refused.

## Proof

- `npm test` with the new cases in the lane report, the stall-issue ledger and the relay suites: the intent
  matrix (no attempt, earlier-night attempt, same-night attempt, moved clock, person-held, roleless,
  unjudged), the live-session skip, the refused request, the unanswered request, the cap and its deferrals,
  the attempts marker surviving a description rewrite while adding no comment, the prune, and a description
  written before this ships reading as no attempts.
- One case where the ledger write throws after an accepted request, showing no attempt is recorded and the
  next decision is a drive.
- `npm run check:types` and `npm run lint`.
- The relay route replayed against the stubbed trigger: a live session, a person-held merge request, an
  unknown project, a body carrying extra prompt text, and a bad token each answer with their reason, and no
  label, description or draft write happens on any of those paths; an unset token refuses.
- After deploy, the next 02:03 schedule's trace: `redrive: driven=… skipped=… escalated=… deferred=…`, and
  the staleness issue's description carrying an attempts marker for the keys it drove.
- A manual run of the same job later that night shows `driven=0` plus a line per key saying it was already
  attempted.
- A local run with the relay URL unset files its ledger and prints the cannot-act line.

## Open decisions

None. Two numbers the spec left to this plan are settled here. The cap is 3 per night, a single digit that
still lets a bad label rule be visible in the trace without turning a night into a fleet; a reviewer who
wants another number moves the constant. An escalation lives in the description and the trace, not in a new
issue comment, because the finding set did not change and the thread's rule is that a comment means news.
