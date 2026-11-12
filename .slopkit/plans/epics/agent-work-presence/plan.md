---
title: "Agent work presence: three markers, a start note, and a session index on the MR"
status: "status::ready"
kind: epic
spec: agent-work-presence
source_mr_iid: 200
split_from_mr_iid: 200
mr_iid: 202
---
# Agent work presence: three markers, a start note, and a session index on the MR

**Outcome:** a person who mentions a bot on an MR, or whose label change wakes one, can tell from the MR alone that the wake was taken, that the work finished, or that it never arrived: 👀 when a run for that wake starts, ✅ when it ends, ❌ when the relay could not deliver it. A mention's markers sit on the comment that was mentioned; a wake with no comment carries them on the MR itself. One short note says what an agent is starting, and the description lists every session that worked the MR with a link to its runtime page.

**Spec:** `.slopkit/specs/agent-work-presence/SPEC.md` (MR !200, merged).

**Delivery shape:** medium · epic + three tasks · each surface is visible and checkable on its own, and none waits on another repository.

**Decision: three markers, two casters, no runtime change.** 👀 and ✅ come from the agent process itself — a run hook, deterministic code that fires at run start and run end for the wake the session is running, with the role's own credential already in that process. ❌ comes from the relay, the only component that observes a delivery that never happened. The trio is one lifecycle: started, finished, never arrived.

Three earlier readings are settled here, and the record matters because two of them were wrong:

- **Not a `command` trigger.** A trigger takes one of `prompt` or `handler`, and turns are enqueued only from a prompt, so a command cannot both prompt and mark; prompting itself would put the runtime's master token inside every agent sandbox.
- **Not the portable harness hooks.** Those fire only on success (`prompt.submit` carries a submission id and nothing else), so they can carry neither ❌ nor the identity of the comment. That finding was right about *those* hooks.
- **The agent run hooks can, and that is what changed.** `useAgentStart` and `useAgentFinish` run inside the session with its env — the role's own token — and the runtime hands the Flue server the turn's merged context as `initialData` (`body.context`), which is deep-merged from the trigger payload and therefore carries this wake's note id, origin and reply expectation. Wake identity was the blocker for the harness hooks; here it is in `initial` on every turn.

The spec feared "asking each agent to award the emoji itself". That objection was about a *model* choosing to react; a run hook is deterministic code that fires whether or not the model mentions it, so the spec's requirement — no model in the loop — still holds.

## Problem and evidence

On MR !200 a mention (`@kit-scaffolder`) arrived, the webhook was accepted, and the dispatch threw `fetch failed`. The only trace was a failure note four seconds later: nothing on the comment, no session, and the human typed "retry" by hand at 10:25. A wake that works looks identical until the agent writes its first note, minutes later — so readers poll, retry, or start a session that duplicates one already running. The relay already pays for part of this blindness: it spends a 120-second window per wake on a silent-wake detector (`relay/dispatch.ts`) precisely because a wake can produce nothing observable.

Facts in this tree that shape the work:

- **Every role already mounts both hooks, once.** `src/agents/shared.ts` mounts `useAgentStart` (round counter, session notes) and `useAgentFinish` (run timeline) for every role, and the finish hook already awaits a network write that must never cost the run. One shared implementation, no per-role copy — the same rule the announcement line follows.
- **The turn carries its wake.** The trigger payload is deep-merged into the session context and passed to Flue as `initialData` per turn; `mrPayload` already includes `noteId`, `noteBody`, `author`, `wakeOrigin` and `wakeExpectsReply`. So a hook can know which comment it is marking, on which MR, for which role, and whether this wake expects a reply at all.
- **Who owes a marker already has a predicate.** `wakeExpectsReply` excludes the split fan-out, the documenter's default-branch run, the wipe and the conversation roles. The marker decision reuses it instead of inventing a second list.
- **There is no approval wake.** The relay dispatches on note, label/status, pipeline, merge and push events; an approval reaches an agent as a `status::approved` / `status::deploy-approved` transition, so it is a label wake with no comment. The MR-level marker covers it without a new event source.
- **An award is per user, per name, per target.** Re-awarding does not stack, which makes the MR-level marker a bounded state rather than a log — and makes a repeated wake harmless.
- **No marker write exists yet.** Neither the client nor the relay has an emoji call; one shared implementation will serve the run hooks and the relay's failure path, so the three markers cannot disagree about identity or target.
- **The description has three writers, not two.** Agents replace only their own marker block, but push sync writes the plan mirror as a whole document, so its "unchanged" comparison sees any relay block as a change and a plan-file push would erase the index.
- **The start note moves preflight's latch anchor, and the index is the only durable record of a wiped session.** Both are named under their tasks below; neither is new to this revision.

## What the epic delivers

- **A mention is marked where it was made.** A comment naming `@kit-<role>` collects 👀 when that role's run for the wake starts, ✅ when it ends, and ❌ if the relay could not deliver the wake at all. Each marker is cast as that role. A comment naming two roles collects both roles' marks; a comment that names no bot collects nothing.
- **A wake with no comment is marked on the MR.** A status or label transition — including an approval, which arrives as one — and a pipeline wake carry 👀/✅/❌ on the MR itself, per role. Repeated wakes do not stack: one of each per role, because an award is per user and name.
- **A started run that never finishes is visible as exactly that.** 👀 without ✅ means the run began and did not end; the existing silent-wake note still names the stall. ✅ means the run ended, not that the work is correct — the note and the question carry that.
- **One short start note** when an agent begins work that will change something, and none when the wake asks nothing of that role.
- **A session index in the description:** one line per session that worked the MR — role, session name, runtime link — beside the planning and execution blocks. Three dispatches of one session leave one line, a wiped session stays as a record, and neither an agent's block write nor a plan-file push removes it.

## Out of scope

- Emoji other than 👀 (`eyes`), ✅ (`white_check_mark`) and ❌ (`x`), and any removal or replacement of a marker once cast.
- Markers on issue notes or issue-level wakes.
- Any new wake source: no approval webhook, no new event kind. Approvals are covered because they arrive as status transitions.
- Markers for the conversation roles, the split fan-out, the wipe, or the documenter's default-branch run — the existing "this wake expects a reply" predicate already excludes them.
- Any change to the silent-wake detector, its window, or its retry.
- A new datastore, dashboard, or console view: the MR description is the index.
- Transcript text or excerpts in the description: links only.
- Per-role announcement wording beyond the one shared line.
- A runtime credential inside an agent sandbox. The prompt API stays out of reach.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | The MR description indexes its agent sessions | — | a session that was dispatched, prompted again, and prompted again occupies one line with a working runtime link; a line for a session wiped on merge survives the next dispatch of another role, an agent's plan or execution write, and a plan-file push |
| 2 | A wake that asks for work is announced in one line | — | a mention wake that changes something produces exactly one short start note naming the work; a wake that asks nothing produces none, and a run that starts posts before its long read rather than after it |
| 3 | A wake's three markers land on the surface that carries it | — | a mentioning comment collects 👀 and ✅ from its run and ❌ from a failed dispatch; a commentless wake collects the same three on the MR; repeated or retried wakes add nothing and never downgrade a ✅ |

Task 3's boundaries, as behaviour:

- **One implementation of "cast a marker".** Both casters — the run hooks and the relay's failure path — use it, so the target rule, the emoji names, idempotency and the "never throw" rule cannot drift apart.
- **Target from the wake, not from a setting.** A wake carrying a note id marks that comment; a wake with no note id marks the MR it belongs to; a wake with neither casts nothing.
- **Never downgrade, never duplicate.** 👀 only when no ✅ exists; ✅ once; a second run for the same wake (the silence retry) adds nothing. An "already awarded" answer from GitLab is success, not an error.
- **The run is never at the marker's mercy.** Both hooks are bounded and swallow their own failures; a slow or failing GitLab must not delay the run's start or its end, and a marker failure must never make a run look failed.
- **The relay's ❌ is a report, not a condition.** A failed award on the failure path leaves the dispatch failure exactly as it is reported today, and the failure note unchanged.
- **The role's own credential, or nothing.** A hook without the role's token casts nothing and says so in the log; the relay uses the token it already forwards to that role's session. No marker is ever cast by a shared account.

Task 1's boundaries (one deliverable, not three):

- Every write merges into the lines the block already holds, keyed by session name. The block is the only durable record of a session the runtime later wipes; a writer that rebuilt it from the relay's live sessions would delete exactly the record the spec asks to keep.
- Push sync stops treating a block it never authored as a body change.
- With no runtime URL configured, the line records role and session name and invents no link.

Task 2's boundary is where the relay's own gate sits: preflight decides "nothing to do" before a session exists, so the rule governs the session that does run — announce once, after the agent has read enough to know the wake expects a change, before the long part of the work. It is stated once in the shared instruction block every role inherits; no role prompt restates it. Task 3 gives that same run its 👀 and ✅, so the announcement and the markers describe one moment from two sides: the note says what, the markers say that it started and ended.

## Risks that shape the split

- **Two marker lifecycle events live in the agent, one in the relay.** They must not disagree about the same wake. They cannot: the relay only marks a wake it failed to deliver, and the hooks only run for a wake that was delivered. A wake can therefore show ❌ or the 👀/✅ pair, never both — and the proof checks that.
- **The identity comes from a deep-merged context.** Two wakes queueing on one session could, in principle, merge their payloads close enough together to borrow each other's note id. The requirement is behavioural: two mentions on one MR must each mark their own comment, which is a live check on the same MR rather than a claim about the merge order. The marker helper tags what it marks with the note id it read, so a wrong target is visible in the log rather than silent.
- **A run can die before the finish hook.** Then the comment keeps 👀 and gains no ✅, which is the honest reading ("started, never finished") and is already accompanied by the silent-wake note. Nothing retries a missing ✅, by design: a marker that appears late would be a guess.
- **The MR-level marker is a state, not a history.** One award per role and name means only the first wake of a role is visible there; later wakes on the same MR change nothing. The per-wake record lives on the comment and in the session index, and the plan says so instead of implying the MR marker enumerates wakes.
- **A hook is a network call inside the agent's critical path.** Both markers go through the shared helper with a bound and a swallowed failure; a GitLab outage must cost neither the run nor its second token of latency beyond that bound.
- **Mention provenance for markers is the payload's, not a fresh decision.** The relay already resolves the role from the comment body and ships `wakeExpectsReply`; the hooks reuse those fields, so a previous-agent or state wake cannot be mistaken for a mention — it has no note id and marks the MR, which is what it is.
- **The start note moves the latch's anchor.** Preflight skips a role whose latest `kit-<role>` note has no human label, human note, or peer handoff after it. A start note becomes that note, so a run that posts one and dies leaves the anchor after the human request it was serving and the retry would be skipped. Task 2 owns this: either the announcement never becomes the anchor, or the skip rule reads past it.
- **Three writers on one description.** The relay, `mr_update_description`, and push sync all write it, and GitLab keeps the last write. Agents already survive this because they replace only their own block; the index survives because it merges instead of rewriting, and push sync must stop treating a block it never authored as a body change. Task 1 owns both halves, because either alone still loses a wiped session's line.
- **Two concurrent dispatches on one MR.** Two roles named in one comment can interleave read-modify-write on the description. Accepted: a lost line reappears on the next dispatch of a role, because the merge preserves what it reads. Task 1 requires the merge, not a lock.
- **A rule that fires where the relay already said no.** Preflight suppresses the no-work case before a session exists; the announcement rule has to line up with that boundary, or an agent announces work and then finds the state unchanged. Task 2 owns the alignment.

## Acceptance criteria

- A comment naming `@kit-<role>` shows 👀 when that role's run for the wake starts, ✅ when it ends, and ❌ when the relay could not deliver the wake; each marker's author is that role's identity.
- A comment naming two roles collects both roles' markers; a comment naming none collects nothing, and a previous-agent wake marks no comment.
- A wake with no comment — a status or label transition (including an approval) or a pipeline wake — shows 👀 and ✅ on the MR itself, and ❌ there when the relay could not deliver it.
- Two mentions on one MR each collect their own markers, on their own comment, in the order they ran.
- A wake that is delivered and retried after silence adds no second 👀 or ✅ and never replaces a ✅ with 👀.
- A run that ends before its finish hook leaves 👀 and no ✅ on that comment or MR.
- A failed or slow marker write changes nothing else: the run still completes, the dispatch failure is reported as before, and the failure note is unchanged.
- A role without its own token casts no marker and logs why; no marker appears from a shared account.
- A wake that expects no reply — conversation roles, the split fan-out, the wipe, the documenter's push — casts nothing.
- After any number of dispatches, the MR description lists one line per session that worked the MR, each with a link to that session's runtime page that opens; a wiped session's line survives another role's dispatch, an agent's block write, and a plan-file push.
- With no runtime URL configured, the index still names every session and shows no broken link.
- An agent that begins work that will change something posts one short note naming it, before the long read; a wake that asks nothing posts none, and no run posts two start notes.
- A run that posted only a start note and then stopped does not cause the next wake for that role to be skipped: the human request it was serving is still acted on.
- The announcement rule exists once in the shared instruction block, and no role prompt restates it.

## Proof

- **Live MR.** Mention a bot: read 👀 on that comment once its run starts, then ✅ when the run ends, and one index line whose runtime link opens. Mention a second role in the same comment: each role's markers appear, on that comment. Comment twice, and read each comment carrying its own pair — no crossed note ids. Then a label-only wake (`status::ready` → `status::in-progress` on a role that owns it) and read 👀/✅ on the MR, with the same bounded set after a second such wake. Force a failing delivery — a wrong webhook token, or a runtime the relay cannot reach — and read ❌ on that comment (or the MR, for a label wake) with no 👀. On a merged MR, open the description and confirm the wiped role's line is still there.
- **Marker helper, unit level.** With a fake GitLab: a payload with a note id marks that comment; a payload without one marks the MR; a payload with neither casts nothing; a wake that expects no reply casts nothing; no token casts nothing and logs; an "already awarded" answer is success; a failing award returns quietly; a call aimed at a wake whose ✅ already exists issues no 👀. The helper reports the note id it targeted, so the log can be asserted.
- **Relay failure path, unit level.** The existing dispatch failure cases gain the marker: ❌ is cast on the comment when the wake had a note, on the MR when it did not, and a marker that throws changes neither the thrown error nor the failure note.
- **Run hooks, unit level.** The marker body is a pure function of the turn's initial data plus the environment, so the cases above are asserted there; the mount test keeps both hooks installed for every role, and a hook body that throws does not propagate.
- **Two wakes, one session.** A live second mention on the same MR is the case that matters: its markers land on the second comment, not the first. The payload-to-target mapping is asserted in the helper tests, and the live check confirms the runtime hands each turn its own context.
- **Description block behaviour.** The marker-preserving replace is already a pure function with tests; the index reuses it, so those tests extend rather than replace: a missing block, a foreign block present, a repeated write, a merge that keeps a line this write did not produce, and three dispatches of one session leaving one line. Push sync gets the case that would otherwise lose the line: a description carrying an index block and a file body without one keeps the block, and its "unchanged" comparison does not see the block as a change.
- **The shared rule.** One assertion that the announcement line appears once in the shared instruction block and that no role blurb duplicates it.
- **The start note and the latch.** A preflight case where the role's latest note is a start note and the only event is a human note older than it: the wake still runs, so an interrupted run does not swallow the request it was serving.
- **Credential hygiene.** The marker's log line names the target and the outcome and contains no part of the token.

## Open decisions

None. Nothing here waits on another repository: the hooks are the ones every role already mounts, and the relay already holds what ❌ needs.
