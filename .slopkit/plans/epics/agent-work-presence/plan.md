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

**Outcome:** a person who mentions an MR role on an MR can tell, from the MR alone, that the mention was taken, what the agent is doing, and which sessions have worked this MR. Three surfaces carry it: 👀 on the comment that woke the bot once its prompt reached the session (❌ when it did not), one short note naming what the agent is starting, and a session index in the MR description whose lines link the runtime.

**Spec:** `.slopkit/specs/agent-work-presence/SPEC.md` (MR !200, merged).

**Delivery shape:** medium · epic + three tasks · each surface is visible and checkable on its own, so a reader can accept one without the other two; nothing waits on another repository.

**Decision that supersedes the spec's route.** The spec put the 👀/❌ pair inside runtime trigger configuration, because a trigger handler ran before delivery, had its exit code discarded, and could not see the per-request role credential. Three options were weighed against the pinned runtime and only one survives: a `command` trigger cannot deliver a prompt at all (see below); a second handler beside the prompt still runs before delivery with a shared token; so the code that sends the trigger also marks the comment, with the role's own credential, using the runtime's own answer. The requirement the spec stated is unchanged: the pair is deterministic, model-free, decided before the agent's first token, and never something a session has to remember.

## Problem and evidence

On MR !200 a mention (`@kit-scaffolder`) arrived, the webhook was accepted, and the dispatch threw `fetch failed`. The only trace was a failure note four seconds later: nothing on the comment, no session, and the human typed "retry" by hand at 10:25. A wake that works looks identical until the agent writes its first note, minutes later — so readers poll, retry, or start a session that duplicates one already running. The relay already pays for part of this blindness: it spends a 120-second window per wake on a silent-wake detector (`relay/dispatch.ts`) precisely because a wake can produce nothing observable, and that detector answers "did a reply arrive", not "was the prompt passed on".

Facts in this tree that shape the work, each with what it forces:

- **The trigger is the prompt launch, for every MR role wake.** `triggerWork` POSTs the normalized work body to the runtime's `gitlab-agency` trigger; the runtime upserts the session and injects the payload as the prompt. Every non-conversation role goes through it — there is one call, and it is the delivery. So the place that can say "the prompt was passed on" is the caller of that call, and the mark belongs there, not in the runtime.
- **The runtime already answers the question the marker asks.** A delivered trigger answers `202` with the session name — the turn is enqueued on a live session — and answers `409 "session is not running"` when it cannot deliver. So "the prompt was passed on" is not something the caller has to infer from a bare `2xx`; it is the answer the runtime gives, and the mark can be cast on it.
- **Why not a `command` trigger instead of a prompt.** Read against the pinned runtime (`slopkit/rig` `main` = `b703209b`, today): a trigger takes exactly one of `prompt` or `handler`/`command`; the turn is enqueued only from a `prompt` template, and a trigger without one is skipped by delivery, so a command-only trigger creates no session (unless it also declares a `session` template) and delivers no prompt. Handlers run before delivery, are capped at ten seconds, and their exit code is discarded, so a command cannot turn its own success into the trigger's outcome. Handlers get `PATH`/`HOME`/`TERM` plus the layer's secretspec and never the per-request env — the runtime strips that header from handlers, templates and trigger context alike. Passing the prompt *from* the command would mean the command calling back into the runtime API from inside the sandbox, while its own session is still being created, with a shared token and a runtime host that is not in the layer's network allowlist. That is a worse path to the same fact, so the trigger stays the prompt launch and the mark happens in the code that sends it.
- **One wake can make two trigger calls.** A wake the runtime accepted and left silent is retried once (`retryTriggeredWake`). The marker is a fact about the wake — the comment — not about an attempt, so a single 👀 must survive the retry, and a retry that fails must not flip it.
- **Mention detection exists; provenance does not.** Roles are resolved from the note body before dispatch (`src/dispatch/mentions.ts` via `resolveDispatchRoles`), but the result is one flat list, so it cannot say whether this role was named or woken as the previous agent or the state role. A marker on a previous-agent wake would claim a mention that never happened.
- **The description has three writers, not two.** Agents replace only their own marker block, but push sync writes the plan mirror as a whole document, so its "unchanged" comparison sees any relay block as a change and a plan-file push would erase the index.
- **Best-effort side writes already have a shape.** The failure note is fired without affecting the reported dispatch outcome. The marker and the index obey the same rule: reporting sits on top of the wake, never in front of it.

## What the epic delivers

- A comment that names `@kit-<role>` gains 👀 once the runtime reports the prompt enqueued on a live session, and ❌ when it does not. The marker is cast as the role that took the work, so a comment naming two roles collects both and a comment naming none collects nothing. A wake the relay reached through the previous-agent rule, a state transition, a pipeline, or an issue earns no marker.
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
- The conversation-scoped wakes. A steward or operator *session* is created through the runtime's create/prompt API with create-time env, not through the trigger, so this epic leaves those mentions unmarked and their sessions unindexed. That is a gap a reader will notice, and it is named here rather than half-covered: closing it is a second wake path, not a runtime change.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | The trigger caller also marks the comment | — | a comment naming a role gains 👀 once the runtime reports the prompt enqueued on a live session and ❌ when no attempt or no session did, cast as that role, once per wake; the failure note, the silent-wake window, and the 409 delete-and-retry-once behave exactly as before |
| 2 | The MR description indexes its agent sessions | — | a session that was dispatched, prompted again, and prompted again occupies one line with a working runtime link; a line for a session wiped on merge survives the next dispatch of another role, an agent's plan or execution write, and a plan-file push |
| 3 | A wake that asks for work is announced in one line | — | a mention wake that changes something produces exactly one short start note naming the work; a wake that asks nothing produces none, and a run that starts posts before its long read rather than after it |

Task 1 lands first because it takes over the one call every MR role wake uses: a regression there is visible on the next mention and cheap to revert, while the same regression hidden under two later tasks would read as "the marker is unreliable".

What task 1 must prove before it casts 👀, as behaviour:

- **Delivery, as the runtime reports it.** 👀 requires the trigger's answer to say the turn was enqueued on a live session — a successful result that names the session. A success with no session named is a contradiction: ❌ plus a log line, not a guess in either direction. No extra readiness probe is invented; the runtime's own answer is the evidence, and it is the same answer the silent-wake window and the recovery path already consume.
- **❌ covers every way a prompt fails to arrive.** A thrown error, a non-2xx after the transient retries, the 409 delete-and-retry-once ending unrecovered (the runtime's "session is not running"), and any success that names no session. It is cast before the command's failure propagates, so the comment is marked by the time the failure note appears.
- **One mark per wake.** The marker is cast after the attempts settle, and the silence retry is the same wake: a successful retry after a silent first attempt leaves one 👀, not two, and a wake that was delivered never gains ❌ afterwards.
- **No credential, no marker.** Without `KIT_TOKEN_<ROLE>` the wake still happens, the marker is skipped, and the log says why: a marker cast as a shared bot would claim a mention that role never took.
- **A failed marker never fails a wake.** The marker call is bounded and its failure is logged and dropped; what the command reports is the wake, not the reaction.
- **Only a named role.** The command marks when the relay resolved this role from the comment's own text, and stays silent when the wake came from the previous-agent rule or the state label. The flat role list cannot carry that today, so carrying it is part of this task.

Task 2's boundaries (one deliverable, not three):

- Every write merges into the lines the block already holds, keyed by session name. The block is the only durable record of a session the runtime later wipes; a writer that rebuilt it from the relay's live sessions would delete exactly the record the spec asks to keep.
- Push sync stops treating a block it never authored as a body change.
- With no runtime URL configured, the line records role and session name and invents no link.

Task 3's boundary is where the relay's own gate sits: preflight decides "nothing to do" before a session exists, so the rule governs the session that does run — announce once, after the agent has read enough to know the wake expects a change, before the long part of the work. It is stated once in the shared instruction block every role inherits; no role prompt restates it.

## Risks that shape the split

- **The mark now shares a path with delivery.** It is added to the one call every MR wake depends on, so its errors are everyone's errors. Mitigation is ordering and preservation: task 1 lands alone, keeps the payload, render context, session-env header, clone resolution, transient retry with the same backoff, and the 409 delete-and-retry-once unchanged, and adds one bounded read of the answer and one mark after the outcome is known. Its tests are the existing dispatch cases with the marker asserted on top, and the trigger request asserted byte-identical.
- **What 👀 can and cannot mean.** It means "the runtime enqueued the prompt on a live session", which is stronger than "the webhook was accepted" and weaker than "the model read it". A delivered prompt that produces silence is the silent-wake note's job; the marker is not rewritten to ❌ when an agent never speaks, or the pair would report mood rather than delivery. Stating the limit keeps the mark honest.
- **Two producers of "what happened to this wake".** The failure note and the marker observe the same wake from different places (a thrown error, a non-accepted result, a silent window). They agree on the failure case because the mark is cast before the failure propagates; they may both appear, which reads correctly: tried, failed, here is why.
- **The silence retry is a second trigger for one wake.** A retry keyed per trigger call would mark twice, and a retry that fails would try to flip a delivered wake. Keying the mark on the wake — the note id, else the dispatch stamp, the discriminator the failure note already uses — is what keeps the pair stable.
- **Mention provenance is lost in the dispatch decision.** A flat role list cannot distinguish a mention from a previous-agent or state wake, and a marker cast on the wrong wake is worse than none. Task 1 owns carrying that fact, and its acceptance names the previous-agent case.
- **The marker is a write with a role's credential.** It runs where the PAT is already present, so the command must not log the token; the log names the note id and the status. A missing token skips the marker rather than borrowing another identity.
- **Three writers on one description.** The relay, `mr_update_description`, and push sync all write it, and GitLab keeps the last write. Agents already survive this because they replace only their own block; the index survives because it merges instead of rewriting, and push sync must stop treating a block it never authored as a body change. Task 2 owns both halves, because either alone still loses a wiped session's line.
- **Two concurrent dispatches on one MR.** Two roles named in one comment, or a note wake overlapping a pipeline wake, can interleave read-modify-write on the description. Accepted: a lost line reappears on the next dispatch of a role, because the merge preserves what it reads and the relay writes again on every wake. Task 2 requires the merge, not a lock.
- **A rule that fires where the relay already said no.** Preflight suppresses the no-work case before a session exists; the announcement rule has to line up with that boundary, or an agent announces work and then finds the state unchanged. Task 3 owns the alignment, and its acceptance includes the no-note case as a first-class outcome.
- **The start note moves the latch's anchor.** Preflight skips a role whose latest `kit-<role>` note has no human label, human note, or peer handoff after it. A start note is such a note, so a run that posts one and then dies leaves the anchor after the human request it was serving — and the retry would be skipped. Today the same crash leaves the anchor before the request, so the retry lands. Task 3 owns this: either the announcement never becomes the anchor for "what the human asked last", or the skip rule reads past it.
- **A failed create must not become an index line.** A dispatch that never produced a session has nothing to record. Task 2 owns listing only sessions that exist.

## Acceptance criteria

- A comment naming `@kit-<role>` shows 👀 once the runtime reports the prompt enqueued on a live session for that role, and ❌ when it does not; the marker's author is that role's identity, not a shared bot.
- A comment naming two roles collects both markers; a comment naming none, a `status::*` change, a pipeline wake, and a wake the relay reached through the previous-agent rule carry no marker.
- A trigger answer that reports success but names no session produces ❌ and a log line naming the contradiction; an unaccepted wake — a throw, a non-2xx after the retries, or the runtime's `409 session is not running` surviving the delete-and-retry — produces ❌ too.
- A wake that fails transiently twice and succeeds on the third attempt carries one 👀 and no ❌; the silence retry for one wake adds no second marker and replaces none.
- A wake with no role token is still delivered, and no marker appears as any identity.
- A failed or slow marker write leaves the wake's reported outcome, its failure note, its silent-wake window, and the request's own timing unchanged.
- After any number of dispatches, the MR description lists one line per session that worked the MR, each line carrying the role, the session name, and a link to that session's runtime page that opens.
- A session wiped on close or merge still appears in the index after another role's session is dispatched, after an agent writes its plan or execution block, and after a plan mirror is pushed.
- With no runtime URL configured, the index still names every session and shows no broken link.
- An agent that begins work that will change something posts one short note naming it, before the long read; a wake that asks nothing of that role posts none, and no run posts two start notes.
- A run that posted only a start note and then stopped does not cause the next wake for that role to be skipped: the human request it was serving is still acted on.
- The announcement rule exists once in the shared instruction block, and no role prompt restates it.

## Proof

- **Live MR.** Mention a bot: read 👀 on that comment, exactly one start note, and one index line whose runtime link opens the session page. Comment again and read one 👀 on the new comment and one changed index line, not two. Force a failing wake — a wrong webhook token so the runtime rejects the trigger, or a runtime the relay cannot reach — and read ❌ on that comment with no index line added. On a merged MR, open the description and confirm the wiped role's line is still there.
- **Delivery evidence, at the unit level.** The existing dispatch tests keep their cases and gain the marker assertion, with a fake runtime whose trigger answers can be scripted. `202` naming the session marks 👀 once; success with no session name marks ❌ and logs the contradiction; a `409` that survives the delete-and-retry marks ❌; two transient failures then a success mark once; a retry after a silent wake adds no second 👀; a marker that throws leaves the result unchanged; no role token means no marker call. The trigger request itself is asserted unchanged — payload, render context, clone ref, and the session-env header — because the mark must not alter delivery.
- **Mention provenance.** A note body that names one role while the previous agent is another resolves to two wakes, and only the named one is marked.
- **Description block behaviour.** The marker-preserving replace is already a pure function with tests; the index reuses it, so those tests extend rather than replace: a missing block, a foreign block present, a repeated write, a merge that keeps a line this write did not produce, and three dispatches of one session leaving one line. Push sync gets the case that would otherwise lose the line: a description carrying an index block and a file body without one keeps the block, and its "unchanged" comparison does not see the block as a change.
- **The shared rule.** One assertion that the announcement line appears once in the shared instruction block and that no role blurb duplicates it.
- **The start note and the latch.** A preflight case where the role's latest note is a start note and the only event is a human note older than it: the wake still runs, so an interrupted run does not swallow the request it was serving.
- **Credential hygiene.** The failed-marker log line names the note id and the status and contains no part of the role token, asserted on the captured log.

## Open decisions

None for the split. One boundary is stated rather than decided: a steward or operator mention does not go through the trigger, so it stays unmarked in this epic. If the owner wants those marked too, it is a second wake path in a later task — not a runtime change.
