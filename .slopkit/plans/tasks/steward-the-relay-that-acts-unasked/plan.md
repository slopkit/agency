---
title: "The relay acts only when the event asks it to, and calls a wake silent only after a second look"
status: "status::draft"
kind: task
spec: steward-the-relay-that-acts-unasked
source_mr_iid: 168
mr_iid: 168
---
# The relay acts only when the event asks it to, and calls a wake silent only after a second look

**Outcome:** an issue written by an access-token bot starts no `main` pipeline, and a wake with no
visible reply inside 120s is checked against its session, re-dispatched once when that session is
dead, and reported on the MR only when the second attempt is silent too.
**Spec:** `.slopkit/specs/steward-the-relay-that-acts-unasked/SPEC.md`, items 1 and 2.

## Problem and evidence

The relay converts two signals into actions without checking either one.

The first conversion is in the issue branch of `mapWebhookToTriggerVars` (`relay/server.ts`): every
`object_kind: "issue"` event becomes `KIT_EVENT=issue`, and the handler posts
`/projects/:id/pipeline` on the default branch. The `note` branch directly below drops bot actors.
The issue branch has no actor rule at all. The stall report writes its own bookkeeping to issue #5
as `group_365_bot_…` at `02:03:42.027Z`, and pipeline `16931` (source `api`, 02:03:46) starts beside
schedule `16930` (02:03:08) on the same sha. Ten of the last eleven nightly `api` pipelines are red,
so `main` reads red most mornings for work the 02:03 schedule already did.

The second conversion is in `relay/dispatch.ts`: after a successful trigger the relay watches the
wake's Flue stream for assistant text only (`countTextDeltas` in
`src/tools/core/session-transcripts.ts`), and when the count stays zero it posts a failure note and
returns. A session whose first two minutes are tool calls writes no text, so it reads as silent.
Three such notes exist in the last week. Two were written while the agent was working: !155's
scaffolder posted its real pass note two minutes after the failure note, and !152's documenter
posted its real note eighteen minutes later. The third, !160's reviewer, was a real silence with
nothing behind it. Wrong two times in three, and when it is right nobody acts on it.

## In scope

- An issue event whose actor is a `group_<n>_bot` or `project_<n>_bot` access-token identity produces
  no pipeline. Human and `kit-*` issue events keep syncing exactly as today.
- Activity means any entry the digest already trusts: an assistant text delta or a tool outcome. A
  stream read that fails stays unknown and posts nothing.
- At the deadline the relay reads the wake's session as well as its stream. A session still working
  means no note and no retry. A session that is gone means one re-dispatch through the same
  transport.
- One retry, never a loop. The note names the window, the conversation id, and what the retry came
  back with, and a wake ends with at most one note.
- The relay README's silent-wake section states the new rule, including the retry.

## Out of scope

- How a pipeline is shaped once it exists. No `$CI_PIPELINE_SOURCE` guard on default-branch jobs;
  the spec rejects that fix.
- The stall report's criteria for stalling, and the `cleanup-projects` 403s
  (`deleted=0 failed=241`).
- Merge gating, the round budget, and the set of roles.
- Wakes that already owe the MR nothing: split, epic-split, document, wipe, and the
  steward/operator prompt paths keep their behaviour.
- The eleven stranded `kit::docs` MRs and !106, which belong to !75.

## Risks and unknowns

**A retry that re-enters dispatch from the top mints a new wake.** The dispatch timestamp seeds both
the stream window and the at-most-once note key (`failureNoteKey`). A retry that stamps its own
timestamp can post a second note for one wake, and it runs preflight again, which can come back
`skip` with no note at all. Check: a retry whose dispatch throws produces one note, and the note
names the original wake. Fallback: carry the original stamp and prompt into the retry instead of
calling the dispatch entry point.

**The retry can delete a session that still holds work.** The trigger transport answers 409 for an
existing session name and its retry deletes then recreates. If the deadline found the session
`idle` or `archived`, that delete throws away work in flight. Check: a retry against a runtime that
already holds a session of that name leaves exactly one live session, and the conversation id is
unchanged so the stream path being watched is the same. Fallback: wake the existing session in
place rather than trigger a new one.

**A retry window measured from the original dispatch reads the wrong interval.** Measured from the
first stamp it is either already past, so the verdict is instant, or it counts attempt one's late
work as attempt two's reply. Check: attempt one writes an entry after the verdict and attempt two
writes nothing; the test settles which way the note goes before the code does.

**Status vocabulary already has three lists.** `LIVE_STATUSES` in `src/runtime/session.ts`,
`FAILED_STATUSES` and `isResumableStatus` in `relay/dispatch.ts`. A fourth list will drift. `idle`
is the sharp edge: live enough to prompt, but after a dispatch it can also mean the turn ended with
no visible entry. Check: a test pins `idle`'s treatment. Fallback: reuse `isLiveStatus` and say in
the README which statuses the detector treats as working.

**A failed status read is not a dead session.** The status read is a second external call that can
throw or time out. Read as dead, a runtime blip re-dispatches a working session and then reports it.
Check: a `getByName` that throws posts no note, sends nothing a second time, and logs a stand-down,
the rule the stream read already follows. A null lookup is a fact, no session, and is dead.

**The issue branch is an input path.** The webhook token check (`x-gitlab-token`) runs before
mapping, and it stays the only authentication. The actor rule is about our own bookkeeping not
starting pipelines, not a security boundary, and it has to be anchored so a human username that
happens to contain "bot" still syncs. Check: a human username and a `kit-guardian` actor both still
produce sync variables.

## Dependencies

None blocking. The status read reuses `RuntimeApi.getByName` and the live-status helper that already
exist, so no runtime route is added. The pipeline half is only observable after a deploy, so its
evidence comes from the next 02:03 schedule rather than the MR pipeline.

## Approach

Both guards land in one relay change and one deploy, which is why this is a task and not two MRs.

For issues, the access-token test is narrower than `isBotUsername`. That one also matches every
`kit-*` user, and the guardian's and janitor's own issue findings must keep syncing. The
access-token half becomes its own predicate and the issue branch uses only that; the note branch
keeps the broader rule it has, which is what stops agent notes from waking agent jobs.

For the silence verdict, activity is the two entry types the steward's digest already treats as a
turn's work. The read keeps its best-effort contract: a failure returns unknown, never zero, so a
detector outage cannot manufacture a note. The count replaces the old one rather than joining it,
because the relay is its only consumer.

The deadline becomes a two-part read, stream first and then session. The session read is what
separates "no output yet" from "nothing is running", and it is the only part of the question the
runtime can answer. The retry reuses the dispatch the check already holds: same prompt, same session
name, same conversation id, same wake stamp. That keeps one wake identity, one note, and no second
preflight decision.

## Acceptance criteria

- An issue created, edited, or labelled by a `group_<n>_bot` or `project_<n>_bot` identity starts no
  pipeline.
- The same change by a human, or by a `kit-*` role, starts the sync pipeline it starts today.
- A wake whose conversation produced a tool outcome inside the window is not called silent.
- A wake whose session is still working at the deadline is not called silent, even with an empty
  stream, and nothing is dispatched again.
- A wake whose session is gone at the deadline with an empty stream is dispatched a second time,
  once.
- A wake silent on both attempts leaves exactly one MR note, naming the window, the conversation,
  and that it was retried.
- A wake silent on the first attempt but answered on the retry leaves no note.
- A stream read or a status read that fails leaves no note and dispatches nothing again.
- A wake that owes the MR nothing, such as split, epic-split, document, or wipe, is unchanged: no
  check, no retry, no note.

## Proof

- `npm test` with the new cases: the tool-outcome entry, the running session, the dead session with
  one retry, the throwing status read, and the issue actor matrix of bot, human, and `kit-*`.
- `npm run check:types` and `npm run lint`.
- The old verdict replayed as evidence: for the !155 scaffolder conversation path, count rows inside
  its first 120s with the new predicate and show it is above zero where the text-only count was
  zero. That is the proof the two wrong notes were wrong, not an assertion that they were.
- After deploy, the next 02:03 window: `GET /projects/slopkit%2Fagency/pipelines?ref=main&updated_after=<02:00Z>&per_page=20`
  lists the schedule pipeline and no `api` sibling, while issue #5 still shows the stall report's
  02:03 bookkeeping note. The pair is the point: the write happened, the pipeline did not.
- Relay log lines from the same window, `wake visible … entries=` and `wake silent … → retry`, so
  the next genuine silence is read from the log instead of inferred from a note.

## Open decisions

- `idle` at the deadline. The spec names `running` and `creating` as working. `idle` means the turn
  ended, so no entry and no work in flight, which reads as a failed wake. It can also mean a parked
  session waiting for its next turn. The plan treats it as dead, so it earns the one retry. Say if
  you want it treated as working instead.
