---
title: "Deliver every relay wake as a visible chat turn, with origin markers and a failure note"
status: "status::draft"
kind: task
epic: agent-wake-visibility
spec: agent-work-streaming
source_mr_iid: 57
split_from_mr_iid: 57
---
# Deliver every relay wake as a visible chat turn, with origin markers and a failure note

**Epic:** `.slopkit/plans/epics/agent-wake-visibility/plan.md` (task 1 of 2). Read it first — it
carries the planning notes and the reason the split is two tasks, not one.

**Goal.** Every wake this repo generates — a human note, a `status::*` transition, a merge-time
dispatch, a documenter run — delivers a chat-shaped message into the Rig UI's primary chat lane, and
says when it came from machinery. A wake expected to answer and silent past its preflight window
leaves exactly one MR note naming the role and the reason.

**Source:** `.slopkit/specs/agent-work-streaming/SPEC.md`, Item 1, plus the failure-visibility half
of "Proposed change". Item 2 is `slopkit/rig`, not here.

## Why the current behavior is invisible

`makeTrigger` POSTs to the `triggers.work` route with `x-gitlab-event: work`, so Flue receives a
`signal`. `classifySignal`'s default arm projects it as
`{ purpose: "dispatch", display: "diagnostic" }` — not the primary chat lane a first-party presenter
renders. `mrEvent`/`mrPayload` (`relay/dispatch.ts:223-253`) already send `mode` on every
dispatched payload; that value is the origin marker, not a new scheme to invent.

## Steps

1. **Confirm the payload contract before writing it.** Read the pinned `slopkit/rig`: the
   `triggers.work` route, its `contextOverrides` default, and the prompt it renders
   (`layers/agency/default.nix` renders `prompts/work.md` = `{{{payload.message}}}`). Establish
   which payload key becomes a `kind: 'user'` turn and whether a trigger can carry one at all.
   Write the answer in the MR body, with the rig revision you read. Nothing below is valid until
   this is answered.

   **Answered 2026-10-14** against the pinned rig (flake.lock kit rev `8e8d34f8`, runtime
   `0.4.141`): the prompt key is `message`, and the turn shape is not a payload key at all. The
   `agency` layer's `layers/agency/prompts/work.md` is `{{{payload.message}}}` and the route
   deep-merges the whole payload into the session context. The warm Flue session then posts
   `{ prompt, context }` to `agent.dispatch()`, whose bare-string message is shorthand for
   `{ kind: 'user' }`; that writes a canonical `user_message` record projected as
   `{ purpose: 'user', display: 'visible' }`, the primary chat lane. So the relay needs no new
   payload key to become chat, which is why the shipped change is the markers plus the tests that
   pin them, not a wire-shape change. Read the pinned tree before trusting this: `layers/` in this
   repo does not carry `agent/default.nix`, so the pre-cutover `prompts/work.md` path the original
   step named may not be the one the runtime renders.
2. **Deliver a chat-shaped message for every dispatched wake** in `mrPayload` (`relay/dispatch.ts`),
   covering note, label-update, merge-time dispatch, and document modes. No wake may rely on Flue's
   signal classification to appear.
3. **Carry the origin marker** for machine-originated wakes (wipe, split prompt, documenter run) on
   every path, using the existing `mode` value. `attributes` is a signal-only field — with the
   user-turn shape the marker rides in the payload/response metadata. Origin and expectation are
   **different axes**: `mode` says *who* sent the wake, not whether it expects a reply (a human note
   and a documenter run are both dispatched wakes). Do not overload `mode` to carry "expects a
   reply" in step 5 — if that flag is needed, add it as its own payload field and say so in the MR.
4. **Pin the delivered payload in tests.** Extend `relay/dispatch.test.ts` (and
   `relay/server.test.ts` for route wiring) so note, label-update, merge, and document payloads are
   asserted with their origin markers. A key the runtime ignores must fail here.
5. **Make the silent failure visible — the seam already exists, the semantics do not.** Do **not**
   add a `notifyFailure` callback: `DispatchDeps.notifyFailure` (`relay/dispatch.ts:268`), the
   `notifyDispatchFailure` helper (`:300-321`), and both call sites — the dispatch throw path
   (`:927`, "Dispatch to \<role\> failed: …") and the create-ready timeout (`:511`) — already exist.
   Read them first; the gap is semantic, not structural, and this step is where task 1 is most
   likely to ship something unverifiable.
   - **The existing note means "could not dispatch".** A wake the runtime *accepted* but that
     produced no visible reply posts nothing today. That is the acceptance item.
   - **The relay cannot observe "a visible reply arrived."** `RuntimeApi` (`relay/dispatch.ts:56`)
     exposes only `getByName` / `list` / `create` / `prompt` / `delete` / `trigger` — no stream,
     transcript, or message read. The human decided how to close that gap (below); the MR body must
     record that the delivered note is (a), not the narrowing shipped at `479dd6e`.
   - **Decided: option (a), server-side detection** (human, MR !58, "1.a."). The relay must observe
     that a dispatched wake produced no visible reply, not merely that the dispatch call failed.
     Extend `RuntimeApi` (`relay/dispatch.ts:56`) with a read of the Flue stream/batches — reuse the
     `agents/<role>/<instanceId>` path and the `assistant_text_delta` type in
     `src/tools/core/session-transcripts.ts:35-77`, but keep the join in one place rather than
     duplicating it (that module is task 2's tree; a shared helper or an exported query is fine,
     a copy is not). Post the note when the preflight window closes with no text delta for the wake's
     conversation path.
   - **(b) is not the end state.** The commit at `479dd6e` narrowed "silent" to "dispatch failed /
     session never became ready" and said so in `relay/README.md` because `RuntimeApi` had no stream
     read. That narrowing was the fallback the plan allowed *while the question was open*; the human
     chose (a), so replace the narrowed wording instead of leaving it standing.
   - **Keep what `479dd6e` got right.** The at-most-once guard (the throw path and the
     create-timeout/recreate path must not both post for one wake) and the "never for a wake that
     owes the MR nothing" rule (split / epic-split / document / wipe / conversation-scoped mentions)
     both survive the move to (a).
   - Author as the failing role when its token is present (fall back to documenter token, then relay
     token), wrap the note call in `try/catch` and log, and name the window used and why in the MR
     body.
6. **Docs.** `relay/README.md`: the trigger payload shape, what a wake delivers, the origin marker.
   `AGENTS.md`: replace any "signals are hidden from the chat lane" wording with the "every wake is
   visible" decision; leave the named-session `agency-{projectId}-{mrIid}-{role}` text as is.

## Acceptance

- [ ] A human note, a `status::*` transition, a merge-time dispatch, and a documenter run each
      produce their reply in the real Rig UI's primary chat lane without a page reload.
- [ ] Machine-originated wakes carry the origin marker in the delivered turn.
- [ ] `relay/dispatch.test.ts` and `relay/server.test.ts` pin the payload for all four modes.
- [ ] A wake with no visible reply inside its preflight window leaves exactly one MR note naming the
      role and the reason; a second failure path cannot add a second note. The note fires for a wake
      the runtime **accepted but left silent**, not only for one whose dispatch call failed.
- [ ] The relay observes "no visible reply" from the runtime itself (option a: a stream/batch read on
      `RuntimeApi`), with the join shared with `src/tools/core/session-transcripts.ts` rather than
      copied; the narrowed (b) wording is gone from `relay/README.md`.
- [ ] `npm test`, `npm run check:types`, `npm run lint` pass; `flake-checks` (`agency-flue-env`) stays
      green (the pinned `FLUE_AGENT_MODULE` / `FLUE_DB_MODULE` still resolve).
- [ ] The MR body records which side won the payload question, read from the pinned rig.

## Verify

- Unit: delivered payload per mode with the origin marker; the failure note on the throw path and on
  the create-timeout path, with an at-most-once assertion; the server-side detector (a) posting when
  the window closes with no text delta for the wake's conversation path, and staying silent when a
  delta arrived.
- Manual: the UI run above, against a wake the viewer never triggered. If the companion
  `slopkit/rig` change has not landed, say so in the MR body — the reply may still need a refresh.

## Risks

- **Silent no-op is the failure mode.** An ignored payload key passes every projection we own.
- **`display` is a hint, not a contract** — the acceptance check is the real UI, not our tests.
- **Everything visible is a trade**; if the lane becomes unreadable the fallback is presenter-side
  filtering in the sibling task, never reverting to a hidden lane.
