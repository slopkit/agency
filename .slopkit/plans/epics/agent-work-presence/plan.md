---
title: "Agent work presence: a marked mention, a start note, and a session index on the MR"
status: "status::ready"
kind: epic
spec: agent-work-presence
source_mr_iid: 200
split_from_mr_iid: 200
mr_iid: 202
---
# Agent work presence: a marked mention, a start note, and a session index on the MR

**Outcome:** a person who mentions a bot on an MR can tell, from the MR alone, that the mention was taken, what the agent is doing, and which sessions have worked this MR. Three surfaces carry it: 👀 on the comment that woke the bot once its session holds the wake (❌ when the wake failed), one short note naming what the agent is starting, and a session index in the MR description whose lines link the runtime.

**Spec:** `.slopkit/specs/agent-work-presence/SPEC.md` (MR !200, merged).

**Delivery shape:** medium · epic + three tasks · each surface is visible and checkable on its own, so a reader can accept one without the other two; nothing waits on another repository.

**Decision that supersedes the spec's route.** The spec put the 👀/❌ pair in runtime trigger configuration, because a trigger handler could not see the per-request session env and ran before delivery. The owner's answer on this MR: no runtime change. Instead one command we own does both steps — wake the session, then mark the comment — with the role's own credential, which the relay already holds. The spec's requirement is unchanged and still met: the pair is deterministic, model-free, cast before the agent's first token, and never something a session has to remember to do.

## Problem and evidence

On MR !200 a mention (`@kit-scaffolder`) arrived, the webhook was accepted, and the dispatch threw `fetch failed`. The only trace was a failure note four seconds later: nothing on the comment, no session, and the human typed "retry" by hand at 10:25. A wake that works looks identical until the agent writes its first note, minutes later — so readers poll, retry, or start a session that duplicates one already running. The relay already pays for part of this blindness: it spends a 120-second window per wake on a silent-wake detector (`relay/dispatch.ts`) precisely because a wake can produce nothing observable, and that detector answers "did a reply arrive", not "was the mention taken".

Facts in this tree that shape the work, each with what it forces:

- **The wake and the comment are already in one place.** The relay holds the note id, the note body, and the role's `KIT_TOKEN_<ROLE>`, and its dispatch already decides create, prompt, or trigger for that wake. One step there can do both jobs, so the marker needs no new component — but it does need the trigger and the marker to stop being two independent paths, or a wake will sometimes be marked and sometimes not.
- **Mention detection exists; provenance does not.** Roles are resolved from the note body before dispatch (`src/dispatch/mentions.ts` via `resolveDispatchRoles`), but the result is one flat list, so it cannot say whether this role was named or woken as the previous agent or the state role. A marker on a previous-agent wake would claim a mention that never happened.
- **The description has three writers, not two.** Agents replace only their own marker block, but push sync writes the plan mirror as a whole document, so its "unchanged" comparison sees any relay block as a change and a plan-file push would erase the index.
- **One note per wake already has an identity.** The failure note keys on the note id, falling back to the dispatch timestamp, and posts at most once per wake. The marker needs the same notion of "this wake", or a retried or redelivered wake casts twice.
- **Best-effort side writes already have a shape.** The failure note is fired without affecting the reported dispatch outcome. The marker and the index obey the same rule: reporting sits on top of the wake, never in front of it.

## What the epic delivers

- A comment that names `@kit-<role>` gains 👀 when that role's wake was taken, and ❌ when it was not. The marker is cast as the role that took the work, so a comment naming two roles collects both and a comment naming none collects nothing. A wake the relay reached through the previous-agent rule, a state transition, a pipeline, or an issue earns no marker.
- One short note, posted when an agent begins work that will change something, naming the work in a sentence: "planning the epic for the session index", not "I read the note". A wake that asks nothing of that role posts no note at all, so a start note means work started.
- The MR description carries one line per session that worked the MR — role, session name, runtime link — in a block of its own beside the planning and execution blocks. Three dispatches of one session leave one line, a session wiped on merge stays as a record, and neither an agent's block write nor a plan-file push removes it.
- Nothing else changes: no extra emoji, no marker removal, no transcript text, no second place to look.

## Out of scope

- Emoji other than 👀 and ❌, and any removal or replacement of a marker once cast.
- Markers on issue notes, plain notes, label-only transitions, or pipeline wakes.
- Any change to the silent-wake detector, its window, or its retry.
- A new datastore, dashboard, or console view: the MR description is the index.
- Transcript text or excerpts in the description: links only.
- Per-role announcement wording beyond the one shared line.
- Wakes that have no comment behind them: the steward's daily review, the documenter's default-branch push, the wipe, and a pipeline wake keep their own path and are never marked. A mention of the steward or the operator *does* go through the command that marks, because that comment is exactly what a reader is waiting on; their sessions are still not indexed, since the index lists MR-named role sessions.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | One command wakes a mention and marks its comment | — | a comment naming a role gains 👀 exactly once its wake was taken and ❌ when no attempt was, cast as that role; the command is the only path that serves a comment-named wake, and the failure note, the silent-wake window, and the create-timeout recovery behave exactly as before |
| 2 | The MR description indexes its agent sessions | — | a session that was dispatched, prompted again, and prompted again occupies one line with a working runtime link; a line for a session wiped on merge survives the next dispatch of another role, an agent's plan or execution write, and a plan-file push |
| 3 | A wake that asks for work is announced in one line | — | a mention wake that changes something produces exactly one short start note naming the work; a wake that asks nothing produces none, and a run that starts posts before its long read rather than after it |

Task 1 lands first because it takes over the one path every comment-named wake uses: a regression there is visible on the next mention and cheap to revert, while the same regression hidden under two later tasks would read as "the marker is unreliable". Tasks 2 and 3 touch nothing task 1 owns.

What task 1 must settle, as behaviour:

- **The command owns the wake, not just the mark.** It performs whatever the dispatch decided — create a session, prompt an existing one, or trigger an upsert, including the steward's and operator's mention creates — and reports the outcome; the relay has no second way to serve a comment-named wake. Otherwise a future caller wakes a session that nobody can mark, and the hole reappears the first time someone adds a wake path.
- **One mark per wake.** The marker is cast after the retries settle, so two transient failures and a success leave one 👀 and no ❌; a redelivered webhook for the same note leaves the marker that exists instead of adding another or flipping it.
- **The marker reports acceptance, not readiness.** 👀 means the runtime accepted the wake; a session that is accepted and then never becomes ready is reported by the existing failure note, and a marker already cast is not rewritten. That limit is stated so nobody reads 👀 as "the agent is running".
- **No credential, no marker.** Without `KIT_TOKEN_<ROLE>` the wake still happens, the marker is skipped, and the log says why: a marker cast as a shared bot would claim a mention that role never took.
- **A failed marker never fails a wake.** The marker call is bounded and its failure is logged and dropped; the command's exit reports the wake, not the reaction.

Task 2's boundaries (one deliverable, not three):

- Every write merges into the lines the block already holds, keyed by session name. The block is the only durable record of a session the runtime later wipes; a writer that rebuilt it from the relay's live sessions would delete exactly the record the spec asks to keep.
- Push sync stops treating a block it never authored as a body change.
- With no runtime URL configured, the line records role and session name and invents no link.

Task 3's boundary is where the relay's own gate sits: preflight decides "nothing to do" before a session exists, so the rule governs the session that does run — announce once, after the agent has read enough to know the wake expects a change, before the long part of the work. It is stated once in the shared instruction block every role inherits; no role prompt restates it.

## Risks that shape the split

- **One command now sits in front of every comment-named wake.** It performs the runtime call, so its errors are everyone's errors. Mitigation is ordering plus preservation: task 1 lands alone, keeps today's transient retry with the same backoff, the 409 delete-and-retry-once, the create-ready wait, and the clone resolution, and adds the mark without changing what the relay reports. Its tests are the existing dispatch cases with the marker asserted on top.
- **Two producers of "what happened to this wake" can disagree.** The failure note and the marker describe the same event from different observations (a thrown error, a non-accepted result, a session that never becomes ready). The note keeps its role — it carries the reason — and the marker carries the state; a wake may show both, which is the honest reading: accepted, then failed.
- **Mention provenance is lost in the dispatch decision.** A flat role list cannot distinguish a mention from a previous-agent or state wake, and a marker cast on the wrong wake is worse than none. Task 1 owns carrying that fact to the command, and its acceptance names the previous-agent case.
- **The marker is a write with a role's credential.** It runs where the PAT is already present, so the command must not log the token or echo the request; the log names the note id and the status. A missing token skips the marker rather than borrowing another identity.
- **Three writers on one description.** The relay, `mr_update_description`, and push sync all write it, and GitLab keeps the last write. Agents already survive this because they replace only their own block; the index survives because it merges instead of rewriting, and push sync must stop treating a block it never authored as a body change. Task 2 owns both halves, because either alone still loses a wiped session's line.
- **Two concurrent dispatches on one MR.** Two roles named in one comment, or a note wake overlapping a pipeline wake, can interleave read-modify-write on the description. Accepted: a lost line reappears on the next dispatch of a role, because the merge preserves what it reads and the relay writes again on every wake. Task 2 requires the merge, not a lock.
- **A rule that fires where the relay already said no.** Preflight suppresses the no-work case before a session exists; the announcement rule has to line up with that boundary, or an agent announces work and then finds the state unchanged. Task 3 owns the alignment, and its acceptance includes the no-note case as a first-class outcome.
- **The start note moves the latch's anchor.** Preflight skips a role whose latest `kit-<role>` note has no human label, human note, or peer handoff after it. A start note is such a note, so a run that posts one and then dies leaves the anchor after the human request it was serving — and the retry would be skipped. Today the same crash leaves the anchor before the request, so the retry lands. Task 3 owns this: either the announcement never becomes the anchor for "what the human asked last", or the skip rule reads past it.
- **A failed create must not become an index line.** A dispatch that never produced a session has nothing to record. Task 2 owns listing only sessions that exist.

## Acceptance criteria

- A comment naming `@kit-<role>` on an MR shows 👀 once that role's wake was taken, and ❌ when no attempt was; the marker's author is that role's identity, not a shared bot.
- A comment naming two roles collects both markers; a comment naming none, a `status::*` change, a pipeline wake, and a wake the relay reached through the previous-agent rule carry no marker.
- A mention of the steward or the operator on an MR is marked the same way, as that identity; the steward's daily run and a default-branch push are not.
- A wake that fails transiently twice and succeeds on the third attempt carries one 👀 and no ❌; a redelivered webhook for the same note adds no second marker and replaces none.
- A wake with no role token is still delivered, and no marker appears as any identity.
- A failed or slow marker write leaves the wake's reported outcome, its failure note, its silent-wake window, and its create-timeout recovery unchanged.
- After any number of dispatches, the MR description lists one line per session that worked the MR, each line carrying the role, the session name, and a link to that session's runtime page that opens.
- A session wiped on close or merge still appears in the index after another role's session is dispatched, after an agent writes its plan or execution block, and after a plan mirror is pushed.
- With no runtime URL configured, the index still names every session and shows no broken link.
- An agent that begins work that will change something posts one short note naming it, before the long read; a wake that asks nothing of that role posts none, and no run posts two start notes.
- A run that posted only a start note and then stopped does not cause the next wake for that role to be skipped: the human request it was serving is still acted on.
- The announcement rule exists once in the shared instruction block, and no role prompt restates it.

## Proof

- **Live MR.** Mention a bot: read 👀 on that comment, exactly one start note, and one index line whose runtime link opens the session page. Comment again and re-read the index for one changed line, not two, and read one 👀 on each comment. Force a failing wake — a wrong webhook token so the runtime rejects the trigger, or a runtime the relay cannot reach — and read ❌ on that comment with no index line added. On a merged MR, open the description and confirm the wiped role's line is still there.
- **The command, at the unit level.** The existing dispatch tests keep their cases and gain the marker assertion: a delivered create and a delivered prompt each mark exactly once; two transient failures and a success leave one 👀 and no ❌; a failed wake marks ❌ and still throws the same error the failure note keys on; a marker that throws leaves the result and the log unchanged; no role token means no marker call; the 409 delete-and-retry-once path marks once; a steward mention creates its session and marks once, and a steward daily run marks nothing.
- **Mention provenance.** A note body that names one role while the previous agent is another resolves to two wakes, and only the named one is marked.
- **Description block behaviour.** The marker-preserving replace is already a pure function with tests; the index reuses it, so those tests extend rather than replace: a missing block, a foreign block present, a repeated write, a merge that keeps a line this write did not produce, and three dispatches of one session leaving one line. Push sync gets the case that would otherwise lose the line: a description carrying an index block and a file body without one keeps the block, and its "unchanged" comparison does not see the block as a change.
- **The shared rule.** One assertion that the announcement line appears once in the shared instruction block and that no role blurb duplicates it.
- **The start note and the latch.** A preflight case where the role's latest note is a start note and the only event is a human note older than it: the wake still runs, so an interrupted run does not swallow the request it was serving.
- **Credential hygiene.** The failed-marker log line names the note id and the status and contains no part of the role token, asserted on the captured log.

## Open decisions

None. The marker no longer waits on an external release: the command that does both steps lives in this repository, so the three tasks can land in any order and none depends on `slopkit/rig`.
