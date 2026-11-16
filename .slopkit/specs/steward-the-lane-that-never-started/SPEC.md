---
mr_iid: 232
---
# The lane that never started reads as waiting its turn

Steward review, 2026-11-16 (pipeline `17872`, scheduled 02:03, sha `255d058b`). The night was clean:
`deploy` 31 s, `wait` 8 s, `kit:assert-secrets` 8 s, `default-branch` 14 s, `cleanup-projects` green
with `archived=36 failed=0` then `deleted=36 failed=0`, `publish-agents` back to green on `17771` in
2484 s after four red days. `stalled-merges` was green in 14 s and found nothing, and this spec is
about a merge request that its definition of "nothing" does not cover.

## Problem Statement

### A merge request nobody was asked to work on looks exactly like one being worked on

`!229` (janitor, `refactor: one home for the GitLab auth header, the status namespace, and the MR
prompt lines`) was opened 2026-11-15T07:21:12 with `kit::refactor,status::ready-for-review`. Its own
pipeline `17715` went red at 07:31:36, so the relay tried to wake the developer for the failure. The
attempt failed at 07:32:14 and left this on the merge request, authored as the developer:

```text
Dispatch to developer failed: trigger failed name=agency-102-229-developer status=503
```

That is the last thing that happened to it. At tonight's run (2026-11-16T02:03) the merge request had
been `status::ready-for-review` for 18 h 42 m, mergeable, with a red pipeline, and no developer or
reviewer had ever run on it: the transcript store holds no `kit-mr-3522-*` conversation at all, while
every other merge request in the group that reached review this week has one.

The relay did try, three times. [`relay/dispatch.ts`](../../../relay/dispatch.ts) retries a trigger on
status `0`, `429` or any `5xx` with `TRIGGER_RETRY_ATTEMPTS = 3` and `[5_000, 20_000]` backoff, so the
runtime answered 503 to all three attempts across about 25 seconds. After the last one the dispatch
path notes the failure and rethrows, and nothing asks again. The silence path that follows a delivered
wake does retry once. The path where the runtime refuses the wake outright does not.

Nothing on the read side disagrees. Three readers look at open merge requests:

- The nightly stall report only considers merge requests labelled `status::approved` or
  `status::deploy-approved` ([`approved-merge-latency.ts`](../../../src/integration/approved-merge-latency.ts)),
  which is the two states *after* a person has already signed off. Tonight it printed
  `read=0 approved=0 pages=2 merged-since=0 closed-since=0`, `0 approved merge request(s) with no merge
  step`, `issue: none`, and that is true.
- The relay's console classifies `status::ready-for-review` as `quiet` with the reason "Reviewing. The
  next agent will pick it up." ([`relay/console/inbox.ts`](../../../relay/console/inbox.ts)). For `!229`
  no next agent exists and none was ever asked.
- The merge request's own `updated_at` is 07:32:14, eleven minutes after it was opened, because the
  dispatch-failure note counts as activity. Any staleness rule that reads that field says the work is
  fresh.

So the only durable statement of who owes the next move is the status label, and no reader ever compares
it with the question "did that role run?". The failure note makes it worse: it is written as the role
that never ran, so even a reader who scans notes for that role finds a note from it.

### A wake lost before the merge request finds the note has nothing to read at all

The same shape costs more at merge time, where there is no note to begin with. A `split` or `epic-split`
wake owes no reply, so the failure note is suppressed by design
([`wake-delivery.ts`](../../../src/relay/wake-delivery.ts), "a wake with no MR to name (split, epic-split,
document) must never post one"). But a split does have a name to write to: the merge request the merge
webhook came from, which is the `mrIid` the session is created for.
[`relay/dispatch.ts`](../../../relay/dispatch.ts) only skips the note for a *missing reply*; a dispatch
that threw is a different fact and nothing writes it down for these three modes.

Yesterday's spec `!228` merged at 2026-11-15T07:26:03 while the runtime was refusing wakes (the 07:32
503 above, and a 524 on `!227` at 2026-11-14T18:45:45). It never split: no plan under `.slopkit/plans/`
carries `spec: steward-the-window-that-vanishes-with-its-report`, and no merge request mentions it.
There is no note on `!228`, no failed dispatch in its history, and no trace left to read, which is why
today's review cannot say whether the wake was refused at 07:26 or never sent. `!222` (merged
2026-11-14T09:02:25, still carrying `status::draft`) is in the same position.

## Solution

Two statements, both about the same fact: a wake that never started has to leave a durable mark, and one
scheduled reader has to look for it.

The nightly report grows a third question next to the two it already asks. Besides "approved and nobody
merged" and "merged while carrying a status", it will also name every open work merge request whose
current status label has not been followed by any work from the role that label names, past a grace
period. The issue names the merge request, the label, the role that owes the move, and how long it has
owed it. Nothing is written to the merge request and no wake is sent.

And a split or epic-split dispatch that the runtime refuses will say so once, on the merge request it
came from, in the same shape the other roles already get. A lost split then has a date, a reason and a
place, from the moment it is lost rather than from the next nightly check.

## Delivery shape

- Size: small
- Shape: single-task
- Rationale: one extra question in an existing report, one widened note condition in the relay, and the
  tests both already have; the two halves are one story — a lane that never started leaves a mark, and a
  scheduled reader looks for it.

## User Stories

1. As the person who merges this project's work, I want an open work merge request that no agent has
   been asked about for half a day to appear in the nightly issue, so I do not have to open the console
   to discover it.
2. As that person, I want the issue to name the role that owes the next move, so I can mention that role
   instead of guessing which one is late.
3. As the owner of a merged spec, I want a split the relay could not deliver to say so on the merge
   request, so a lost split is visible when it happens rather than inferred from an empty plan tree
   weeks later.

## Implementation Decisions

- The candidate set is every open merge request in the project carrying a `kit::*` work label and a
  `status::*` label, read as one plain open listing and filtered locally. The approval-labelled read the
  report already does cannot answer this question, because everything it looks for is in an earlier
  state than the two labels that read asks about. The read and scan counts the report already prints
  carry over, so a narrow read still says it was narrow.
- A merge request whose labels name no role is not a finding. A spec at `status::ready` waits for a
  person to merge it; there is no agent that owes the next move, and naming one would be a guess.
- `human::question` and `status::blocked` are excluded. Both say the merge request waits on a person,
  and a question already blocks its merge.
- The role that owes the next move is the one the relay's own label-to-role rule picks for those labels,
  not any agent that happened to comment. The relay dispatches label-first, so a detour — a mention that
  sent some other role — leaves the named role unasked, which is the stall this report is about. The
  grace period and the line naming the merge request bound the noise.
- "Did that role run" is answered from notes, and from a *report* note: one authored by that role's
  identity after the newest `add` of the current status label, not a system note, and not the start note
  a run posts before the read that takes minutes. That predicate exists already for the workflow wait
  ([`workflow-wait.ts`](../../../src/integration/workflow-wait.ts)), so the report reuses it rather than
  re-deciding what authorship means.
- The dispatch-failure sentence is one exported value built where the relay writes the note and parsed
  where the report reads notes. Two string literals would drift, and the drift would hide exactly the
  merge request this spec is about.
- The session index in the merge request description cannot stand in for this: it has no timestamps and
  only records a *delivered* wake, so it cannot answer "since this label".
- The age is measured from the status label's newest `add` event, never from the merge request's
  `updated_at`, which a failure note moves by seconds.
- Grace period is twelve hours, independent of the twenty-four the approval question uses, so one
  night's run names yesterday's stall and not this morning's in-flight work.
- The split note is gated on delivery, not on whether the wake owes a reply. Those are two different
  facts: a split owes the merged merge request no reply, and a split the runtime refused is still worth
  a sentence on the merge request it came from. Only `split` and `epic-split` widen — a wipe has nothing
  to report, and widening the conversation roles is a separate decision with its own review. The
  existing once-per-wake key stays, so a merge cannot note the same failure twice, and a delivered split
  writes nothing.
- The new findings join the same one-issue ledger and the same comparison key as the two questions
  already there, so a project keeps one tracker, gets one comment per change of findings, and closes it
  on the first clean night.
- Ownership against the merged-but-never-split `durable-split-intents` epic (`!70`, from `!68`): that
  plan owns the retry, the durable intent and the dashboard row for a lost split, and it lists the
  refusal note as a step of its own first task. This spec delivers only the note at the moment of
  refusal. Whichever lands second reuses the seam: the epic's note step becomes the abandonment note
  after its retries, not a second sentence for a refusal this already reports. The project owner
  confirmed on this merge request (2026-11-16) that the note is delivered here rather than waiting for
  that epic, so both halves of this spec ship together.

## Testing Decisions

- Candidate selection and the "never ran" judgement are decided from the client's answers, so they are
  tested where the report's other decisions are tested: a fake client that answers the open listing,
  the label events and the notes. The prior art is the existing report suite, which already proves the
  behaviour when a read fails, e.g. an unreadable event list counting as age zero rather than dropping
  the merge request.
- The failure sentence and its parser are a pure pair and get one test each: the text the relay writes
  is the text the report ignores, and a report note from the role that is not that sentence still counts
  as work. The start-note case gets one too — a role that announced and then died is still a stall.
- The split-dispatcher note is asserted in the dispatch suite that already covers the failure note,
  adding the split mode, the epic-split mode, and the delivered case that must write nothing. No test
  reads the real runtime or GitLab.

## Out of Scope

- Re-driving a lost wake automatically. That needs a decision this spec does not own: a scheduled job
  would have to hold a role's credential, and the supervisor offers no idempotency key for `prompt`, so
  a second send is a second request. Naming the stall is the step that costs nothing if the answer is
  no.
- The nightly detection of a merged spec or epic with no successor. `!228` merged that spec and never
  split it; its SPEC is on `main` and owns that half. This spec's merge-time note covers a refusal at
  the moment it happens, not a ledger of merges that produced nothing.
- Why the runtime answered 503 for 25 seconds on 11-15 07:32 and 524 on 11-14 18:45. That is the
  runtime's availability, not the relay's bookkeeping.
- The 30 second timeout in `src/ci/publish-agents.test.ts` that reddened `!229`'s pipeline while the
  test itself took 47.8 s. It is a flake worth its own small fix, and it is not this problem.
- The relay console's "the next agent will pick it up" sentence for a ready-for-review merge request. It
  reads live sessions, a different read from this report's; the sentence is wrong exactly when the
  session list is empty, which is a separate small item.
- The documenter's default-branch wake when it is refused. It does have a surface to write to (the
  commit comment), but no lost one has been observed.
- The docs merge requests sitting at `status::approved` in other projects (skills `!3` and `!6` since
  11-09, rig `!89` and `!90` at `human::question`). They are approved, so the report already considers
  them and the reason they stay is outside this repository's reads.

## Further Notes

The shape of the fix follows from a rule this repository already applies to its own CI guards: read the
state, do not trust the event. Kubernetes states it as a control requirement ("Functionality must be
level-based ... regardless of how many intermediate state updates may have been missed. Edge-triggered
behavior must be just an optimization") and its controller runtime ships a periodic resync as insurance
"against a bug in the controller that causes an object to not be requeued". Temporal reaches the same
place from the delivery side: activity retries are at-least-once by default, and the docs push the
burden onto making the retried action idempotent, which is the reason a re-drive is out of scope here
until the runtime can tell a duplicate wake from a new one. Sources and quotes are in
[`RESEARCH.md`](RESEARCH.md).

A noise risk worth stating before a plan is written: a person may be deliberately leaving a merge
request alone for a day. The grace period and the one-issue-per-project ledger bound that, and a wrong
line in a report nobody must act on is cheaper than a lost lane that nobody can see. If the first nights
prove noisy, the fix is a longer horizon, not a quieter report.
