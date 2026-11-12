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

**Delivery shape:** medium · epic + three tasks · the two comment/description surfaces ship without help; the marker needs one runtime release, and the owner has accepted that change.

**Decision: the marker is a trigger action, and the runtime change is the two things it needs.** The spec asked for a deterministic action that runs after delivery, is told the outcome, and sees the request's session env; the owner's answer on this MR is to make that change rather than move the mark into the relay. The agency side then declares the action on the same kind as the prompt, beside it, and the marker stays out of the model's hands. Everything else — the index and the announcement rule — is unchanged and lands first.

**The shape that was rejected, with its cost.** A `command` trigger *can* call back to prompt the session: the session exists before handlers run when the trigger declares a `session` template, and the runtime exposes `POST /sessions/<name>/prompt`. But that route is authenticated with the runtime's own master token, which no agent sandbox holds today, and handing it over would let any session — including one steered by model output — prompt, stop, or read every other session on the runtime. It also puts the command inside the delivery path, so a bug there means no prompt at all. A post-delivery action gets the same knowledge from the runtime without either cost.

**Hooks were evaluated too, and they cannot carry this.** Portable hooks exist and run inside the session's own harness with the session env, so the role's credential would be available: `session.start`, `prompt.submit`, `session.idle`, `tool.after`. Three facts rule them out for the pair. They fire only when something happens, so no hook exists for a delivery that failed — ❌ has no event to hang on. `prompt.submit` carries a submission id and nothing else, so a hook cannot name the comment it would mark. And the per-request env is applied at session create only (`settle_trigger_session` reuses a live session without touching it), so a wake identity pushed through env would be stale from the second mention on the same MR. A hook could at best mark "some prompt was queued in this session", which is not the claim the spec asks for.

## Problem and evidence

On MR !200 a mention (`@kit-scaffolder`) arrived, the webhook was accepted, and the dispatch threw `fetch failed`. The only trace was a failure note four seconds later: nothing on the comment, no session, and the human typed "retry" by hand at 10:25. A wake that works looks identical until the agent writes its first note, minutes later — so readers poll, retry, or start a session that duplicates one already running. The relay already pays for part of this blindness: it spends a 120-second window per wake on a silent-wake detector (`relay/dispatch.ts`) precisely because a wake can produce nothing observable, and that detector answers "did a reply arrive", not "was the prompt passed on".

Facts in this tree and in the pinned runtime (`slopkit/rig` `main` = `b703209b`, today), each with what it forces:

- **The trigger is the prompt launch, for every MR role wake.** `triggerWork` POSTs the normalized work body to the runtime's `gitlab-agency` trigger; the runtime resolves the session and enqueues the rendered prompt, answering `202` with the session name — or `409 session is not running` when it cannot deliver. That answer is the delivery fact, and it is the thing the marker must report.
- **A trigger takes exactly one of `prompt` or `handler`/`command`.** Turns are enqueued only from a `prompt` template; a handler-only trigger is skipped by delivery. So "one command that prompts and marks" cannot be a trigger with both: the runtime enqueues nothing for a command.
- **Actions run before delivery and their result is discarded.** `run_matching_handlers` is awaited, then `deliver_trigger_prompts`; a handler's exit code is logged, never returned. That is why the action cannot report the outcome today, and why the runtime change has two halves, not one.
- **Actions get `PATH`/`HOME`/`TERM` plus the layer's secretspec, never the request's env.** The runtime parses `x-kit-session-env` to seed the session record and then strips that header from what handlers, templates and trigger context see. So a mark made there today belongs to a shared account, not the role. The env is also written once, at session create: a live session is reused on the next wake without it being refreshed, so per-wake facts cannot ride there.
- **A second declaration on the same kind is the intended seam.** Handlers are selected per trigger declaration, and the same kind may match several triggers; one keeps the prompt, the other carries the action. No delivery path changes.
- **Mention detection exists; provenance does not.** Roles are resolved from the note body before dispatch (`src/dispatch/mentions.ts` via `resolveDispatchRoles`), but the result is one flat list, so it cannot say whether this role was named or woken as the previous agent or the state role. A marker on a previous-agent wake would claim a mention that never happened — and an action that fires on every wake of a role has to be told which wake it is.
- **The description has three writers, not two.** Agents replace only their own marker block, but push sync writes the plan mirror as a whole document, so its "unchanged" comparison sees any relay block as a change and a plan-file push would erase the index.
- **Best-effort side writes already have a shape.** The failure note is fired without affecting the reported dispatch outcome. The marker and the index obey the same rule: reporting sits on top of the wake, never in front of it.

## What the epic delivers

- A comment that names `@kit-<role>` gains 👀 when the runtime delivered that role's prompt and ❌ when it did not, cast as the role whose credential the request carried. A comment naming two roles collects both; a comment naming none, a `status::*` change, a pipeline wake, or a wake the relay reached through the previous-agent rule collects nothing.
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
- A runtime credential inside an agent sandbox. The prompt API is out of reach by design, so no session gains the power to prompt or stop another.
- The conversation-scoped wakes. A steward or operator *session* is created through the runtime's create/prompt API with create-time env, not through the trigger, so this epic leaves those mentions unmarked and their sessions unindexed. That is a gap a reader will notice, and it is named here rather than half-covered.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | The MR description indexes its agent sessions | — | a session that was dispatched, prompted again, and prompted again occupies one line with a working runtime link; a line for a session wiped on merge survives the next dispatch of another role, an agent's plan or execution write, and a plan-file push |
| 2 | A wake that asks for work is announced in one line | — | a mention wake that changes something produces exactly one short start note naming the work; a wake that asks nothing produces none, and a run that starts posts before its long read rather than after it |
| 3 | A trigger action marks the comment that woke the bot | the runtime release that runs a declared action after delivery, told the outcome, with the request's session env (`slopkit/rig`) | a mention of a role shows 👀 when its wake was delivered and ❌ when delivery failed, cast as that role, once per wake, with no model in the loop |

Tasks 1 and 2 start from `main` and do not wait for the runtime change. Task 3 lands last so its absence cannot hide behind a green epic.

The runtime requirement, stated as behaviour (it is a request to `slopkit/rig`, filed by the operator):

- A trigger may declare an action that runs **after** delivery and is told the outcome of that delivery, on the same timeout and log-teeing rules as today's handlers.
- That action sees the **per-request session env** the session was created with, under the same rules the session itself gets.
- Everything else about handlers is unchanged: argv in the sandbox, JSON envelope on stdin, non-zero exit never fails the request, output teed to the session log.

What task 3 must prove on the agency side, as behaviour:

- **The marker reports the outcome the runtime hands it.** 👀 for a delivered wake, ❌ for a failed one; a failed reaction is logged and dropped and never turns a delivered wake into a failed one, nor delays it past the trigger's bound.
- **One mark per wake.** A wake the runtime retried after silence is one comment: the second delivery must not cast a second 👀 or replace the first. Keying the mark on the wake — the note id, else the dispatch stamp, the discriminator the failure note already uses — is what makes it stable.
- **Only a named role is marked.** The action fires on every wake of that role, so it marks only when the payload says this wake came from a comment that named the role; a previous-agent or state wake carries no marker. The flat role list cannot carry that today, so carrying it is part of this task.
- **The credential is the request's.** The action marks with the role's own token from the request env. No token means no marker and a log line saying why, never a shared account claiming a mention on that role's behalf.
- **The declaration is the whole agency change.** One action beside the existing prompt trigger, sharing its kind; no new wake path, no change to what is delivered.

Task 1's boundaries (one deliverable, not three):

- Every write merges into the lines the block already holds, keyed by session name. The block is the only durable record of a session the runtime later wipes; a writer that rebuilt it from the relay's live sessions would delete exactly the record the spec asks to keep.
- Push sync stops treating a block it never authored as a body change.
- With no runtime URL configured, the line records role and session name and invents no link.

Task 2's boundary is where the relay's own gate sits: preflight decides "nothing to do" before a session exists, so the rule governs the session that does run — announce once, after the agent has read enough to know the wake expects a change, before the long part of the work. It is stated once in the shared instruction block every role inherits; no role prompt restates it.

## Risks that shape the split

- **The upstream dependency is back, and it is two changes in one release.** Delivery outcome and per-request env are separate edits in the trigger path; a release with only one of them is not usable (`❌` with no credential, or a credential with no outcome). Task 3 absorbs this: no start until a pinned runtime carries both, and no other task's acceptance depends on it.
- **The action has no way to fail the wake, and must not want one.** Its exit code is discarded by design, so a broken marker is silent unless it logs. Task 3 requires the log line to name the note, the outcome and the failure, so a silently dead marker is visible in the session log rather than only as a missing emoji.
- **Mention provenance is lost in the dispatch decision.** The action fires per wake, not per comment. Without the relay saying "this wake came from a comment that named this role", a previous-agent wake would earn a marker it did not. Task 3 owns carrying that fact into the payload.
- **The silence retry is a second delivery for one wake.** Two deliveries, one comment. The action must key on the wake and only ever add, so the pair reads "taken" once and stays taken.
- **A marker write is a GitLab call under a role's credential.** The action runs where the token is in env and its stdout is teed into the session log; it must not print the token, and the log line names the note id and outcome only.
- **Three writers on one description.** The relay, `mr_update_description`, and push sync all write it, and GitLab keeps the last write. Agents already survive this because they replace only their own block; the index survives because it merges instead of rewriting, and push sync must stop treating a block it never authored as a body change. Task 1 owns both halves, because either alone still loses a wiped session's line.
- **Two concurrent dispatches on one MR.** Two roles named in one comment, or a note wake overlapping a pipeline wake, can interleave read-modify-write on the description. Accepted: a lost line reappears on the next dispatch of a role, because the merge preserves what it reads and the relay writes again on every wake. Task 1 requires the merge, not a lock.
- **A rule that fires where the relay already said no.** Preflight suppresses the no-work case before a session exists; the announcement rule has to line up with that boundary, or an agent announces work and then finds the state unchanged. Task 2 owns the alignment, and its acceptance includes the no-note case as a first-class outcome.
- **The start note moves the latch's anchor.** Preflight skips a role whose latest `kit-<role>` note has no human label, human note, or peer handoff after it. A start note is such a note, so a run that posts one and then dies leaves the anchor after the human request it was serving — and the retry would be skipped. Today the same crash leaves the anchor before the request, so the retry lands. Task 2 owns this: either the announcement never becomes the anchor for "what the human asked last", or the skip rule reads past it.
- **A failed create must not become an index line.** A dispatch that never produced a session has nothing to record. Task 1 owns listing only sessions that exist.

## Acceptance criteria

- A comment naming `@kit-<role>` shows 👀 once that role's wake was delivered, and ❌ when delivery failed; the marker's author is that role's identity, not a shared bot.
- A comment naming two roles collects both markers; a comment naming none, a `status::*` change, a pipeline wake, and a wake the relay reached through the previous-agent rule carry no marker.
- A wake the runtime retried after silence, then delivered, carries one 👀 and no second marker.
- A wake delivered without a role token carries no marker and names why in the log; no marker is ever cast by another identity.
- A failed or slow reaction leaves the delivered wake delivered: the session still has its prompt, the failure note still describes what failed, and the trigger's timing is unchanged.
- After any number of dispatches, the MR description lists one line per session that worked the MR, each line carrying the role, the session name, and a link to that session's runtime page that opens.
- A session wiped on close or merge still appears in the index after another role's session is dispatched, after an agent writes its plan or execution block, and after a plan mirror is pushed.
- With no runtime URL configured, the index still names every session and shows no broken link.
- An agent that begins work that will change something posts one short note naming it, before the long read; a wake that asks nothing of that role posts none, and no run posts two start notes.
- A run that posted only a start note and then stopped does not cause the next wake for that role to be skipped: the human request it was serving is still acted on.
- The announcement rule exists once in the shared instruction block, and no role prompt restates it.

## Proof

- **Live MR.** Mention a bot: read 👀 on that comment, exactly one start note, and one index line whose runtime link opens the session page. Comment again and read one 👀 on the new comment and one changed index line, not two. Force a failing delivery — a wrong webhook token so the runtime rejects the trigger, or a runtime the relay cannot reach — and read ❌ on that comment with no index line added. On a merged MR, open the description and confirm the wiped role's line is still there.
- **Runtime side of the marker, in `slopkit/rig`'s own tests.** "Delivered → the action runs with the delivered outcome", "failed → the action runs with the failure", "the action sees the request's session env", "the timeout still kills and logs", and "a non-zero action exit never fails the request". Those ship with the release task 3 pins.
- **Agency side of the declaration.** The existing check that materializes a fixture agent's triggers shows the second entry beside the prompt and the handler copy it points at; the eval refusal for a trigger declaring two actions or none still holds.
- **The action's own behaviour, unit level.** Given a payload and an outcome: a delivered mention casts 👀 once; a failure casts ❌ once; a wake without a mention casts nothing; a repeat for the same wake id adds nothing and replaces nothing; a missing role token casts nothing and logs why; a failing GitLab call logs and exits without changing the reported outcome; the log line contains the note id and outcome and no part of the token.
- **Description block behaviour.** The marker-preserving replace is already a pure function with tests; the index reuses it, so those tests extend rather than replace: a missing block, a foreign block present, a repeated write, a merge that keeps a line this write did not produce, and three dispatches of one session leaving one line. Push sync gets the case that would otherwise lose the line: a description carrying an index block and a file body without one keeps the block, and its "unchanged" comparison does not see the block as a change.
- **The shared rule.** One assertion that the announcement line appears once in the shared instruction block and that no role blurb duplicates it.
- **The start note and the latch.** A preflight case where the role's latest note is a start note and the only event is a human note older than it: the wake still runs, so an interrupted run does not swallow the request it was serving.
- **Mention provenance.** A note body that names one role while the previous agent is another resolves to two wakes, and only the named one carries the marker flag.

## Open decisions

One external fact decides when task 3 starts: which `slopkit/rig` release carries the post-delivery action with the request's session env. The operator files and owns that change; its first step is to read the pinned runtime's trigger surface and confirm the field names against a real release. If the pin does not carry it when tasks 1 and 2 land, the epic reports the marker as waiting instead of declaring it done. Nothing else blocks the split.
