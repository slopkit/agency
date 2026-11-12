# Allow the operator to dispatch an agent

## Problem Statement

The operator can read any project, open MRs, stop a stuck session, and watch subscriptions. It cannot start one. After `session_stop` deletes a stuck session, the session comes back only on the next relay event the preflight will honour, and the operator cannot produce one.

- The relay drops every note authored by a bot before it resolves a mention, so an operator comment naming `@kit-developer` starts nothing.
- Removing that drop alone is not enough. The loop latch unlocks only on a human label change, a human note, or a peer status handoff, and every operator write is a bot write.
- The operator's GitLab credential may be the `kit-operator` user or a group access-token bot named for the operator. The relay cannot treat every bot author as the operator, and a username check would work only for the credential that happened to be installed.
- The operator has no dispatch tool, and `session_stop` deletes without re-dispatching.

The cost is that a stopped or stalled agent waits for a person to visit the MR and type "retry". That is the "ask a human to run four things" step the operator exists to remove.

Evidence: `session_stop` deletes and never re-dispatches; the operator prompt says a stop "only lets the normal label-driven dispatch recreate the session, so do not re-dispatch it yourself"; the relay's note path ignores bot actors before it reads the note body; the preflight latch ignores bot notes and bot label changes.

## Solution

An `@kit-<role>` mention in a comment written by the operator dispatches that role, the same way a human mention does. The operator already has a comment tool, so it posts one short comment naming the role and the work, and the role wakes with the normal MR context. A stop followed by a mention is a retry.

The relay identifies the operator by the GitLab user behind `KIT_TOKEN_OPERATOR`, resolved once and cached. That covers both the `kit-operator` user and a group access-token bot, without trusting every bot note. The dispatch is otherwise the normal wake. The one exception is that an operator mention is an explicit request, so the latch that suppresses repeat wakes does not suppress it.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: one behaviour in the relay's note path, the force decision in preflight, and the operator's own instructions; no new tool, route, secret, env or network host.

## User Stories

1. As an operator, I want to dispatch a role by mentioning it in an MR comment, so I can start work without a human.
2. As an operator, I want that dispatch to reach a role that already posted on the MR, so a stopped or stalled agent actually runs again.
3. As a maintainer, I want an operator comment that names no role to dispatch nothing, so ordinary operator chatter cannot start agents.
4. As a maintainer, I want the operator to be unable to dispatch itself, so an operator mention cannot loop.
5. As a maintainer, I want an operator comment not to answer a `human::question`, so a question a person must answer stays open.

## Implementation Decisions

- Only notes authored by the operator's GitLab user get this. The relay resolves the user id behind `KIT_TOKEN_OPERATOR` once and caches it for the life of the process; it does not match on a `kit-*` username. A note from any other bot identity is dropped exactly as today.
- The check fails closed. An unset `KIT_TOKEN_OPERATOR` or a failed user lookup leaves the note dropped as today and logs it; a failed lookup is not cached as a miss, so the next note tries again.
- An operator note dispatches only the roles it mentions. Labels and the previous note's author add no roles for this note. A note with no mention dispatches nothing and writes no error note.
- The operator cannot dispatch the operator. A note that mentions only `@kit-operator` dispatches nothing; a note that names the operator alongside another role dispatches only that other role.
- An operator mention is an explicit request, so the loop latch does not skip a role because it already posted. The wake still gets the normal MR context: description, recent notes, label events, commits, and the re-run note when there is a prior success. A human mention keeps today's latch behaviour.
- The note does not clear `human::question`. The relay clears that label only on a person's reply or removal, as today.
- Dispatch is the existing one: same session name, image, clone, role credential, cold-start replay and failure note. This adds no runtime route, no new secret, no new operator tool and no new network host.
- Every other path keeps today's rules: labels, pipelines, subscriptions, split, epic-split, wipe and document-mode dispatches are unchanged, and only the operator's own identity is exempt from the bot-note drop.
- The operator's instructions change from "do not re-dispatch" to how to dispatch: post a comment naming the role, say what it should do, and expect the normal wake. The operator already has the comment tool.

## Testing Decisions

The behaviour is observed at three seams that already exist; no new one is introduced.

- The relay's inbound note handling, where the note-dispatch tests already run: an operator note and an ordinary bot note are told apart, only the mentioned roles are dispatched, an open `human::question` survives, and a human mention keeps its latch. The dispatch call is mocked at the boundary those tests already use.
- The operator identity resolver: the token's user id is cached, another bot is not the operator, and a missing token or failed lookup keeps operator dispatch off.
- The preflight decision: a forced decision builds the full context and never returns the already-posted skip; an unforced decision keeps it, so a human mention did not gain the bypass.

## Out of Scope

- An operator tool, a new relay route or a direct runtime dispatch.
- Dispatching from labels, pipelines or subscriptions as the operator.
- Letting other bot identities dispatch by mention.
- Letting the operator answer or clear a `human::question`.
- Operator notes outside an MR (issue notes, commit comments).
- Split, epic-split, wipe and document-mode dispatches.
- Any change to the latch for wakes the operator did not cause.

## Further Notes

A separate relay endpoint with an operator tool was rejected. It would duplicate the dispatch path, add a URL and an auth surface to the operator session, and hide the request from the MR. A comment is the surface people already use and is the audit record of who asked for what.

Matching the operator by token user id avoids a second problem: hard-coding `kit-operator` would silently stop working if the session carried a group access-token bot, and trusting every bot note would let any machine identity dispatch.

A retry after a stop therefore has two deliberate steps on the MR: the stop, then the mention. The operator says both in the same project, so the transcript and the MR agree on what was stopped and who was asked to run it again.
