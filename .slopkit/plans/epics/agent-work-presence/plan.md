---
title: "Agent work presence: a marked mention, a start note, and a session index on the MR"
status: "status::draft"
kind: epic
spec: agent-work-presence
source_mr_iid: 200
split_from_mr_iid: 200
mr_iid: 202
---
# Agent work presence: a marked mention, a start note, and a session index on the MR

**Outcome:** a person who mentions a bot on an MR can tell, from the MR alone, that the mention was taken, what the agent is doing, and which sessions have worked this MR. Three surfaces carry it: 👀 on the comment that woke the bot once its session holds the wake (❌ when the dispatch failed), one short note naming what the agent is starting, and a session index in the MR description whose lines link the runtime.

**Spec:** `.slopkit/specs/agent-work-presence/SPEC.md` (MR !200, merged).

**Delivery shape:** medium · epic + three tasks · each surface is visible on its own and checkable on its own, so a reader can accept one without the other two; only the reaction waits on a cross-repository release.

## Problem and evidence

On MR !200 a mention (`@kit-scaffolder`) arrived, the webhook was accepted, and the dispatch threw `fetch failed`. The only trace was a failure note four seconds later: nothing on the comment, no session, and the human typed "retry" by hand at 10:25. A wake that works looks identical to that one until the agent writes its first note, minutes later — so readers poll, retry, or start a session that duplicates one already running. The relay already pays for part of this blindness: it spends a 120-second window per wake on a silent-wake detector (`relay/dispatch.ts`) precisely because a wake can produce nothing observable, and that detector answers "did a reply arrive", not "was the mention taken".

Facts in this tree that shape the work, each with what it forces:

- **Mention detection already exists.** Roles are resolved from the note body before dispatch (`src/dispatch/mentions.ts` via `resolveDispatchRoles`), so "which comment, which role, which note id" is already known at dispatch time. What is missing is not detection but *provenance*: the resolver returns one flat role list, so it cannot say whether this role was named or was woken as the previous agent or the state role. A marker that fires on a previous-agent wake would claim a mention that never happened.
- **The description already has owned blocks, and one writer ignores them.** `mr_update_description` replaces only its own marker block, so the plan and execution blocks are safe. But push sync rewrites an MR description from the `.slopkit/` plan mirror as a whole document, and its "unchanged" comparison would see any relay-written block as a change — a plan-file push would erase the index.
- **Best-effort side writes already have a shape.** The failure note on an undelivered wake (`notifyFailure`) is fired without affecting the reported dispatch outcome. The index and the reaction must obey the same rule: reporting is a courtesy on top of the wake, never a precondition of it.
- **The reaction's credential is the request's, and the runtime strips it from actions today.** The role's own PAT reaches the session as per-request session env; a trigger handler does not see it, and its exit code is discarded. That is the one gap the runtime must close, and the reason the reaction is the last task.

## What the epic delivers

- A comment that names `@kit-<role>` gains 👀 as soon as that role's session has the wake, and ❌ when the dispatch failed. The marker is cast as the role that took the work, so a comment naming two roles collects both and a comment naming none collects nothing. A wake that came from the previous-agent rule, a state transition, a pipeline, or an issue earns no marker.
- One short note, posted when an agent begins work that will change something, naming the work in a sentence: "planning the epic for the session index", not "I read the note". A wake that asks nothing of that role posts no note at all, so a start note means work started.
- The MR description carries one line per session that worked the MR — role, session name, runtime link — in a block of its own beside the planning and execution blocks. Three dispatches of one session leave one line, a session wiped on merge stays as a record, and neither an agent's block write nor a plan-file push removes it.
- Nothing else changes: no extra emoji, no marker removal, no transcript text, no second place to look.

## Out of scope

- Emoji other than 👀 and ❌, and any removal or replacement of a marker once cast.
- Markers on issue notes, plain notes, label-only transitions, or pipeline wakes.
- Any change to the silent-wake detector, its window, or its retry.
- A new datastore, dashboard, or console view: the MR description is the index.
- Transcript text or excerpts in the description: links only.
- Per-role announcement wording beyond the one shared line; conversation-scoped operator sessions in the index (the first cut indexes MR-named role sessions).

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | The MR description indexes its agent sessions | — | a session that was dispatched, prompted again, and prompted again occupies one line with a working runtime link; a line for a session wiped on merge survives the next dispatch of another role, an agent's plan or execution write, and a plan-file push |
| 2 | A wake that asks for work is announced in one line | — | a mention wake that changes something produces exactly one short start note naming the work; a wake that asks nothing produces none, and a run that starts posts before its long read rather than after it |
| 3 | The comment that woke a bot carries its outcome | the runtime release that adds a post-delivery trigger action carrying the request's session env (`slopkit/rig`) | a mentioning comment shows 👀 once its session accepted the wake and ❌ when the dispatch failed, cast as that role; a comment that named no bot, or woke a role through the previous-agent rule, shows neither |

Tasks 1 and 2 start from `main` and do not wait for the runtime change. Task 3 lands last so its absence cannot hide behind a green epic.

Task boundaries inside task 1 (they are one deliverable, not three):

- The line is written by the relay for every session it creates or prompts, keyed by session name, and a rewrite **merges** into the lines already in the block. The block is the only durable record of a session the runtime later wipes; a writer that rebuilt the block from the relay's live registry would delete exactly the record the spec asks for.
- When the runtime URL is not configured, the line still records role and session name, and invents no link.

Task 2's boundary is where the relay's own gate sits: preflight decides "nothing to do" before a session exists, so the rule governs the session that *does* run — announce once, after the agent has read enough to know the wake expects a change, before the long part of the work. It is stated once in the shared instruction block every role inherits; no role prompt restates it.

## Risks that shape the split

- **The upstream dependency is the whole risk of task 3, and it is two gaps, not one.** Today a handler runs before prompt delivery with its exit code discarded, and per-request session env is stripped from handlers, so a shared layer token would make every role react as one account. Task 3 absorbs this: no start until a pinned runtime carries the action, and no other task's acceptance depends on it.
- **Mention provenance is lost in the dispatch decision.** A flat role list cannot distinguish a mention from a previous-agent or state wake, and a marker cast on the wrong wake is worse than none. Task 3 owns carrying that fact through, and its acceptance names the previous-agent case explicitly.
- **Three writers on one description.** The relay, `mr_update_description`, and push sync all write it, and GitLab keeps the last write. Agents already survive this because they replace only their own block; the index survives because it merges instead of rewriting, and push sync must stop treating a block it never authored as a body change. Task 1 owns both halves — the merge and the push-sync preservation — because either one alone still loses a wiped session's line.
- **Two concurrent dispatches on one MR.** Two roles named in one comment, or a note wake overlapping a pipeline wake, can interleave read-modify-write. Accepted: a lost line reappears on the next dispatch of a role, because the merge preserves what it reads and the relay writes again on every wake. Task 1's acceptance requires the merge, not a lock.
- **A rule that fires where the relay already said no.** Preflight suppresses the no-work case before a session exists; the announcement rule has to line up with that boundary, or an agent announces work and then finds the state unchanged. Task 2 owns the alignment, and its acceptance includes the no-note case as a first-class outcome.
- **The start note moves the latch's anchor.** Preflight skips a role whose latest `kit-<role>` note has no human label, human note, or peer handoff after it. A start note is such a note, so a run that posts one and then dies leaves the anchor *after* the human request it was serving — and the retry of that request would be skipped. Today the same crash leaves the anchor before the request, so the retry lands. Task 2 owns this: either the announcement never becomes the anchor for "what the human asked last", or the skip rule reads past it. The acceptance criterion is behavioural — an interrupted run that posted only a start note does not swallow the human's earlier request on the next wake.
- **A failed create must not become an index line.** A dispatch that never produced a session has nothing to record. Task 1 owns listing only sessions that exist.
- **The credential sits next to a log.** The reaction handler runs with the role's PAT in its environment and its stdout teed into the session log. It must use the payload's note id and that PAT and print neither; a reaction write that fails is logged and dropped. Task 3 owns this, and the epic's proof reads the session log of a failed reaction for the absence of a token.

## Acceptance criteria

- A comment naming `@kit-<role>` on an MR is marked 👀 after that role's session accepts the wake, and ❌ when the dispatch fails; the marker's author is that role's identity, not a shared bot.
- A comment naming two roles collects both markers; a comment naming none, a `status::*` change, a pipeline wake, and a wake the relay dispatched through the previous-agent rule carry no marker.
- A failed or slow reaction write leaves the wake's reported outcome unchanged and does not delay it past the trigger's own bound.
- After any number of dispatches, the MR description lists one line per session that worked the MR, each line carrying the role, the session name, and a link to that session's runtime page that opens.
- A session wiped on close or merge still appears in the index after another role's session is dispatched, after an agent writes its plan or execution block, and after a plan mirror is pushed.
- With no runtime URL configured, the index still names every session and shows no broken link.
- An agent that begins work that will change something posts one short note naming it, before the long read; a wake that asks nothing of that role posts none, and no run posts two start notes.
- A run that posted only a start note and then stopped does not cause the next wake for that role to be skipped: the human request it was serving is still acted on.
- The announcement rule exists once in the shared instruction block, and no role prompt restates it.

## Proof

- **Live MR.** Mention a bot: read 👀 on that comment once its session holds the wake, exactly one start note, and one index line whose runtime link opens the session page. Comment again on the same MR and re-read the index for one changed line, not two. Force a failed dispatch (a rejected trigger token, or a runtime the relay cannot reach) and read ❌ on that comment with no index line added. On a merged MR, open the description and confirm the wiped role's line is still there.
- **Description block behaviour, unit level.** The marker-preserving replace is already a pure function with tests; the index reuses it, so those tests extend rather than replace: a missing block, a foreign block present, a repeated write, a merge that keeps a line this write did not produce, and three dispatches of one session leaving one line. Push sync gets the case that would otherwise lose the line: a description carrying an index block and a file body without one keeps the block, and its "unchanged" comparison does not see the block as a change.
- **Dispatch behaviour.** With a fake runtime, a delivered create and a delivered prompt each produce exactly one index write, a failed create produces none, and an index write that throws still reports the wake as delivered.
- **Mention provenance.** A note body that names one role while the previous agent is another resolves to two dispatches; only the named one carries a marker request.
- **The shared rule.** One assertion that the announcement line appears once in the shared instruction block and that no role blurb duplicates it.
- **The start note and the latch.** A preflight case where the role's latest note is a start note and the only event is a human note older than it: the wake still runs, so an interrupted run does not swallow the request it was serving.
- **Runtime side of task 3.** "Delivered wake runs the action, failed wake runs the other" is proved in `slopkit/rig`'s trigger tests, which ship with the release the task pins; this repository proves the declaration — the materialized agent root carries the trigger entry and its handler, and the existing eval check still refuses a trigger declaring two actions or none.
- **Credential hygiene.** The failed-reaction path logs the failure without the token: the assertion is that the logged line and the handler's teed stdout contain the note id and the status, and no part of the PAT.

## Open decisions

One external fact decides when task 3 starts: which `slopkit/rig` release carries a trigger action that runs after delivery, sees the outcome, and receives the request's session env. Its first step is to read the pinned runtime's trigger surface and confirm the field names against a real release; if the pin does not carry it, the epic records the marker as waiting instead of declaring it done. Nothing else blocks the split.
