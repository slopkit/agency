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
   user-turn shape the marker rides in the payload/response metadata.
4. **Pin the delivered payload in tests.** Extend `relay/dispatch.test.ts` (and
   `relay/server.test.ts` for route wiring) so note, label-update, merge, and document payloads are
   asserted with their origin markers. A key the runtime ignores must fail here.
5. **Make the silent failure visible.** Add a `notifyFailure`-style callback to `DispatchDeps`, wired
   in `relay/server.ts` where the deps object is built, authoring the note as the failing role when
   its token is present (fall back to the documenter token, then the relay token). Post it on the
   create/prompt/`triggerWork` throw path (then rethrow, keeping today's HTTP behavior) and on the
   create-ready timeout / recreate path. Wrap the note call in `try/catch` and log. Fire **at most
   once** per wake: guard the recover path so it cannot double-post with the throw path. Name the
   window used and why in the MR body.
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
