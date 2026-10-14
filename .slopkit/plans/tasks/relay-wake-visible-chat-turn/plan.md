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
     transcript, or message read. So decide the definition **before** writing code, and record the
     choice in the MR body:
     - **(a) Server-side detection**, the literal reading: extend `RuntimeApi` with a read of the
       Flue stream/batches (reusing the `agents/<role>/<instanceId>` path and the delta types in
       `src/tools/core/session-transcripts.ts:35-77`) and post when the preflight window closes with
       no `assistant_text_delta`. This crosses into task 2's tree — if you take it, say so and keep
       the SQL in one place rather than duplicating the join.
     - **(b) Narrowed definition**, the honest fallback: "expects a visible reply and produced none"
       means *the session never became ready or the dispatch failed*, which is what the existing
       paths already cover. Then the work is to make the existing note fire **exactly once** and
       name the role and reason, and to say on the MR why "accepted but silent" is out of reach from
       this process.
     Do not silently pick (b) and claim (a)'s acceptance line.
   - **At-most-once.** The throw path and the create-timeout/recreate path must not both post for one
     wake — the plans' at-most-once requirement is the guard to add; the helper itself is not.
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
      role and the reason; a second failure path cannot add a second note.
- [ ] The MR body states whether "no visible reply" is detected server-side (option a) or narrowed to
      "dispatch failed / session never became ready" (option b), with the reason the other is out of
      reach from this process.
- [ ] `npm test`, `npm run check:types`, `npm run lint` pass; `flake-checks` (`agency-flue-env`) stays
      green (the pinned `FLUE_AGENT_MODULE` / `FLUE_DB_MODULE` still resolve).
- [ ] The MR body records which side won the payload question, read from the pinned rig.

## Verify

- Unit: delivered payload per mode with the origin marker; the failure note on the throw path and on
  the create-timeout path, with an at-most-once assertion.
- Manual: the UI run above, against a wake the viewer never triggered. If the companion
  `slopkit/rig` change has not landed, say so in the MR body — the reply may still need a refresh.

## Risks

- **Silent no-op is the failure mode.** An ignored payload key passes every projection we own.
- **`display` is a hint, not a contract** — the acceptance check is the real UI, not our tests.
- **Everything visible is a trade**; if the lane becomes unreadable the fallback is presenter-side
  filtering in the sibling task, never reverting to a hidden lane.
