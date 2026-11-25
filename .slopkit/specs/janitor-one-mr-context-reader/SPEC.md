---
mr_iid: 260
---
# One reader for a merge request's context

## Problem Statement

Every agent wake starts with four reads of one merge request: its label events
with the actor that wrote each one, the merge request itself, its discussions,
and its recent commits. All four live in
[the preflight module](../../../src/agent-ci/preflight.ts), the same 584-line
file that holds the decision they feed — whether to skip the wake, which notes
the prompt carries, whether a peer handed the lane over.

Three costs follow.

**The decision is reviewed beside transport.** That file takes 23 commits in the
ninety days to 2026-11-25 and its test file 20 more. Most are decision rules — a
peer handoff, an operator request, a question a person holds — and the rest are
cleanups of the duplication below. Either way the change is read next to a
request builder, a retry policy and four row mappings it does not touch.

**One endpoint, two mappings, and only one of them has the actor.** The
label-event read exists twice with the same filter and the same mapping, the
second adding the actor: [the client's](../../../src/gitlab/client.ts)
`fetchMrLabelEvents` serves the tools, the console and the relay, while the
preflight's own copy serves the wake. The actor was added to one of them. The
round budget reads the same events through the narrower row, so one field on one
stream is now two edits and two consumers that can disagree.

**Nothing owns the patience rule.** `withRetry` in
[the retry module](../../../src/gitlab/retry.ts) has exactly one production
caller: this reader, sixty attempts across ten minutes. The client never
retries. The difference is sound — a tool call should fail fast, a wake has to
outlast an instance hiccup — and it is written down nowhere, so a maintainer
changing either timing cannot see the other.

[docs/checks.md](../../../docs/checks.md) already names one home for the REST
call shape and one for the page walk. This reader builds its own request and
picks its own page size, which is how a third spelling of the same read gets
written.

## Solution

One reader answers "a merge request's context" — label events with their actor,
the snapshot, the discussions with their diff locations, the recent commits —
on the request shape and page walk the package already owns, with patience as an
explicit argument. The wake keeps its ten minutes; every other read keeps
failing fast. The preflight keeps only what it alone decides, and every consumer
of the label-event stream reads one row, with the actor optional.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: the seam is the gather step the relay already calls, so the reads
  and their row types move behind it, one mapping replaces two, and no caller's
  answer or timing changes.

## User Stories

1. As a maintainer changing a wake decision, I want the decision in a module with
   no HTTP in it, so I review the rule against the other rules.
2. As a maintainer changing what a merge request's context holds, I want one
   definition of it and one mapping per endpoint, so a new field is one edit and
   no consumer is silently behind.
3. As whoever owns the wake path, I want the wake's patience written beside the
   read that uses it, so an instance hiccup still waits ten minutes and a tool
   call still fails at once.
4. As a reader of the checks map, I want the home it names to be the only
   implementation, so a change lands where the map says it does.

## Implementation Decisions

- A reader module beside the GitLab client owns the four reads. Its interface
  takes the endpoint, the credential, the project, the merge request, a patience
  policy and an injected fetch, and returns the four shapes. It has no default
  patience: a caller that does not pass one gets a single attempt.
- The wake's policy moves with the read: sixty attempts, a ten-minute cap, the
  transient set the retry module already holds. Every other caller passes none.
  No call site's timing changes in this work. Changing the policy afterwards is
  one edit in one place.
- The label-event row is defined once, with the actor optional, and one filter
  and one mapping serve both readers. `LabelEvent` keeps its current shape: the
  tool-facing read projects the row down, so no exported type changes and the
  round budget is untouched.
- The reader builds no request of its own: it uses the shared request shape and
  the page walk the checks map already names as the one home, so the same read
  cannot grow a third spelling.
- No read grows longer. Each of the four reads stops where it stops today, and
  that bound is an argument the read is given, not a page size spelled at the
  call site: label events one page of a hundred, discussions one page of a
  hundred, commits eight. Reusing the shared walk must not turn a bounded read
  into an unbounded one; if the walk cannot carry the bound, it gains the
  argument rather than a second copy.
- Every failed read names what it read and carries the status and body, because
  the transient matcher decides a retry from that text. The shared request shape
  already produces such a line; the wake's current `GET <path> →` prefix may
  become the read's name, which no decision reads. What must hold is that a
  transient status is still classified from the message the reader throws.
- The pure decision stays where it is: role resolution, the latch, the note
  filter, the merge-request block of the prompt. It imports the shapes, never
  the reader.

## Testing Decisions

- The decision table keeps its existing seam — a pure function over notes, label
  events and labels — and gains no new fixture. Its subjects do not change.
- The reader is tested at one transport seam: an injected fetch, the same one
  the client's tests use. The wake tests stop stubbing the global and pass the
  stub in.
- Each row mapping is tested once, at the reader, not through the decision.
- The wake's read budget is tested as behaviour: one gather makes four reads,
  each bounded as today, so a shared walk cannot quietly lengthen the wake.
- Patience is tested where the policy meets the read: a transient failure is
  retried under the wake's policy and surfaced at once when a caller passes
  none, classified from the message the reader throws.
- Prior art: the client's own tests for paging and status handling, and the
  preflight's decision cases for the pure half.

## Out of Scope

- Which of `KIT_WEBHOOK_TOKEN` and `GITLAB_WEBHOOK_TOKEN` wins, and the four
  spellings of that gate (recorded on 2026-11-21). One precedence is a config
  decision and the other half is a relay edit, not this reader.
- Whether a wake needs more than one page of label events or discussions. Both
  readers stop at one page today and this work keeps that bound; raising it is a
  decision for whoever owns the round budget.
- Prompt text and where it lives: a relay task is in flight on that.
- The CI helpers' request shape (its own spec is in flight) and the console's
  per-user bearer client, which already uses the shared shape.
- Adding retry to the client's own methods. The policy is the reader's argument;
  the tools keep failing fast.

## Further Notes

The rejected alternative is to give the client a patience option and have the
preflight build a client. That makes the accept loop's read depend on the
tools' client, so a change to a tool method's wording or timing would sit in the
wake's call graph, and three of the four wake reads are not tool reads at all
(discussions with their diff locations, the actor on label events, the recent
commits of the merge request). A reader beside the client keeps one transport
and two named policies instead.

No behaviour delta is intended. The reader returns the same rows, reports a
failure the transient matcher still classifies, the wake waits exactly as long
and reads exactly as much, and every tool call keeps its single attempt.
