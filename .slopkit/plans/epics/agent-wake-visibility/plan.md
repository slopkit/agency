---
mr_iid: 58
---

# Wakes the chat lane can show: user-turn deliveries, origin markers, and presenters that agree

**What to build:** Every relay wake lands in the Rig UI's primary chat lane as a chat turn, and the
turns we generate mechanically say so instead of reading as a person's question. A wake that is
expected to answer and does not leaves one MR note naming the role and the reason, not silence.

**Blocked by:** the companion `slopkit/rig` spec (SPEC Item 2, operator-owned). The UI half is what
makes a wake the viewer did not trigger render *live*; without it, a wake is only visible after a
refresh. Land the two halves close together — the SPEC says sequencing matters more than either fix
alone. Confirm the runtime payoff before declaring done; fall back to presenter-side filtering, not
to a hidden lane.

**Source:** `.slopkit/specs/agent-work-streaming/SPEC.md`, Items 1 and 3. Item 2 (the live
subscription and the session-name/conversation-id alignment) is **not** work here — it is a comment
on the spec MR, owned by the operator in `slopkit/rig`.

## Delivery shape

- Size: medium
- Shape: epic + tasks (2 when this MR merges)
- Rationale: two coherent changes in different trees — the relay payload path and the presenters
  that read it. One MR would mix a wire-shape change with its consumers, and the consumers are what
  make the "everything visible" decision safe. Land both before re-testing the UI: the visibility
  change without the origin marker makes the chat lane unreadable.

**Hard constraint on the split.** The spec MR posted both tasks into the chat lane itself, so the
first task's output lands in the thread the scaffolder reads. Do **not** run `mode=epic-split` on
this epic after it merges — the tasks already exist; a second split would re-mint them and open
duplicate task MRs. If sequencing says the payload work must move first, the human says so on the
epic, not via a mechanical split.

## Root cause (from the spec, confirmed against the pinned releases)

1. `makeTrigger` (`relay/server.ts`) POSTs to the `triggers.work` route with `x-gitlab-event: work`,
   so Flue receives a `signal`, not a `user` message. `classifySignal`'s default arm yields
   `{ purpose: "dispatch", display: "diagnostic" }` — not the primary chat lane a first-party
   presenter renders.
2. The stream is intact (`message-delta` chunks, ~1s flush); a plain `GET` is a one-shot snapshot
   and `?view=updates&live=sse` must be opted into. The UI only holds a live stream for a message it
   sent, which is why a reload is what makes the reply appear. That half is the `slopkit/rig` spec.
3. `flue run`'s presenter prints `message-delta` text regardless of lane, so CLI testing reports the
   opposite of the browser and proves nothing about the chat lane.

## Planning pass 2026-10-14 — what these tasks must not assume

Read from this tree at `b6cef98` and the pinned releases in the spec. Line numbers are starting
points and may have moved; re-locate before editing.

1. **The payload key is unverified, and that is the whole risk.** `mrPayload`/`mrEvent`
   (`relay/dispatch.ts:223-253`) currently send `message`, `noteId`, `noteBody`, `author`,
   `mrTitle`, `mrUrl`, plus conversation/project/mr/role/mode ids. Whether the `triggers.work`
   route turns `payload.message` into a `kind: 'user'` turn is settled in `slopkit/rig`
   (`layers/agency/default.nix` renders `prompts/work.md` = `{{{payload.message}}}`), which is not
   readable from this repo. Task 1 must read the pinned rig and confirm what `contextOverrides`
   does with the body **before** committing to a key. A key the runtime ignores is a silent no-op,
   and that is the most likely way this ships looking done while doing nothing. Record in the MR
   body which side won (payload shape vs. client-side classification).
2. **The delivered `mode` is the origin marker, and it is already on the wire.** `mrEvent` sends
   `mode` (default `"agent"`; `"document"` for the documenter path; `split`/`epic-split` are the
   scaffolder's own modes and do not re-enter through this trigger). Do not invent a second origin
   scheme — extend or keep `mode` and make the consumers read it. `attributes` exist only on
   signals; if Task 1 settles on the user-turn shape, the marker rides in the payload/response
   metadata, not in `attributes`.
3. **The failure note seam exists; the *meaning* is what is missing.** `notifyFailure` is already in
   `DispatchDeps` (`relay/dispatch.ts:268`), with the `notifyDispatchFailure` helper (`:300`) and
   call sites on the dispatch throw path (`:927`) and the create-ready timeout (`:511`). Do **not**
   re-add it. The open problem is that the relay's `RuntimeApi` (`:56`) can read only sessions
   (`getByName`/`list`/`create`/`prompt`/`delete`/`trigger`) — it cannot see that a dispatched wake
   produced no *visible* reply. Two readings were on the table: (a) add a server-side
   stream/transcript read (crosses into Task 2's `session-transcripts` tree — keep the join in one
   place), or (b) narrow "expects a reply and got none" to "dispatch failed / session never became
   ready", which the existing paths already cover.
   **Human decision 2026-10-14 (MR !58 note, "1.a."): option (a).** "Accepted but silently empty"
   must be observable from the relay; the narrowed definition is not acceptable as the end state.
   The note fires **at most once** per wake and is wrapped in `try/catch` so a note failure never
   replaces the real error — those parts of `479dd6e` stand.
   **State at 2026-10-14, `479dd6e`:** the developer shipped option **(b)** and documented it in
   `relay/README.md` as the narrowed definition. The plan now records **(a)** as the target; the
   remaining work is the server-side read, and the (b) wording in `relay/README.md` must be replaced,
   not left standing beside it.
4. **`flue run` is not a live presenter in this repo.** No production presenter here reads the
   chunk stream — `flue run` is mentioned only in `README.md:18` and old design docs. Task 2's
   presenter half is therefore either a small module that renders the chunk stream (and is used by
   the evidence path) or, if there is genuinely nothing to hook, an explicit "no CLI presenter
   exists — nothing to change" with the evidence. Do not build a CLI nobody runs to make the
   checkbox green.
5. **`session_transcripts` has no origin column and its consumers hardcode `type: body` strings.**
   `AGG_SQL`/`EXCERPTS_SQL` (`src/tools/core/session-transcripts.ts:35-77`) join
   `flue_conversation_streams`/`_batches` and select `assistant_text_delta` / `tool_outcome`.
   `TranscriptSession.excerpts` is `string[]`, and the test asserts `"tool_outcome: boom error"`
   (`src/tools/session-transcripts.test.ts:323-326`). Carrying origin means a field on
   `TranscriptSession` and an explicit format decision — extending the `type: body` string keeps
   the steward contract intact and needs no consumer change. The SQL must not break on batch rows
   that lack the marker (old streams): capture is best-effort, absence means `"human"`/unknown, never
   a thrown query.
6. **`session_transcripts` is steward-gated** (`assertAllowed(ctx, "session.transcripts")`,
   `acl.ts`). Do not widen the ACL to make a test convenient.
7. **Item 3 (the evidence projection) folds in here.** A projection that says "this turn produced
   N text deltas over M seconds, settled `completed`" turns this bug class into a query. It is
   optional per the spec; fold it into the transcript work in Task 2, do not open a third MR for it.

## Suggested tasks (scaffolder: follow this, do not fan out)

### 1. Every relay wake is delivered as a visible chat turn

**SPEC Item 1. Files:** `relay/dispatch.ts` (`mrPayload`/`mrEvent`, `triggerWork`, `DispatchDeps`),
`relay/dispatch.test.ts`, `relay/server.ts`, `relay/server.test.ts`, `relay/README.md`, `AGENTS.md`.

**1a. Confirm first, then change the payload.** Read the pinned `slopkit/rig` (the
`triggers.work` route and its `contextOverrides` / prompt rendering) and write down what a trigger
payload key must be called to become a `kind: 'user'` turn. Then make `mrPayload` deliver it for
**every** dispatched wake — note, label transition, merge-time split/document dispatch, documenter
run. No wake may depend on Flue's signal classification to appear. If the runtime can only render a
trigger as a signal, stop and say so on the MR: the fallback is the companion spec's client-side
classification, and this task records which side won.

**1b. Keep the origin marker honest.** Machine-originated wakes (wipe, split, documenter) are
visible **and** marked, so a presenter that wants the compact rendering can still find them. Use the
existing `mode` value rather than a parallel scheme (see planning note 2). Emit the same marker on
every path so consumers can rely on it.

**1c. Tests pin the delivered shape.** Extend `relay/dispatch.test.ts` (and `relay/server.test.ts`
where the route wiring is asserted) so the delivered payload for note, label-update, merge, and
document modes is pinned, with the origin marker asserted per mode. A payload key the runtime
ignores must fail a test here, not in the UI.

**1d. Failure is visible when the chat lane is expected and silent.** Use the existing
`DispatchDeps.notifyFailure` seam (`relay/dispatch.ts:268`; helper `:300`, call sites `:927` and
`:511`) — do not re-add it — and make it fire **at most once** per wake even when the throw path and
the recover-timeout path both run. Then resolve the part that is genuinely open: `RuntimeApi` (`:56`)
cannot see that an accepted wake produced no visible reply, so pick and record (a) a server-side
stream/transcript read, or (b) a narrowed definition ("dispatch failed / session never became
ready"), and say on the MR which and why (planning note 3).

**1e. Docs.** Update `relay/README.md` (trigger payload shape, what a wake delivers, the origin
marker) and `AGENTS.md` (the "every wake is visible" decision replaces any "signals are hidden"
wording; keep the existing named-session `agency-{projectId}-{mrIid}-{role}` text).

**Acceptance:** a human note, a `status::*` transition, a merge-time dispatch, and a documenter run
each deliver a chat-shaped message that the primary chat lane renders — verified against the **real
UI**, not against a projection; the delivered turn carries the origin marker for machine-originated
wakes; `npm test`, `npm run check:types`, `npm run lint` pass; `flake-checks` (`agency-flue-env`)
stays green so the pinned `FLUE_AGENT_MODULE`/`FLUE_DB_MODULE` still resolve; a wake that produces
no visible reply within its preflight window leaves exactly one MR note naming the role and the
reason.

### 2. The presenters and the transcript projection agree with the new lane

**SPEC Items 2 (presenter half) and 3. Files:** `src/tools/core/session-transcripts.ts`,
`src/tools/session-transcripts.ts`, `src/tools/session-transcripts.test.ts`, plus the presenter
module if 2c lands, and whichever steward-facing doc describes the digest.

**2a. Carry origin through `session_transcripts`.** Surface the origin of a turn so a mechanical
wake no longer reads as a human question in the steward's digest. Prefer extending the existing
`type: body` excerpt string (keeps `TranscriptSession` consumers and the ACL unchanged); add a field
only if the excerpt form cannot express it. Handle batch rows without the marker: old streams stay
readable, absence means human/unknown. Do **not** widen `assertAllowed`.

**2b. Cover it in `src/tools/session-transcripts.test.ts`.** The fixtures currently join on
`assistant_text_delta` / `tool_outcome` only; add rows carrying a machine origin and assert the
human/machine split in output. Keep the existing excerpt-shape assertions green or update them
deliberately — do not silently rewrite them.

**2c. The presenter.** Make the thing that reads the chunk stream render machine-originated turns as
activity, not as an assistant reply to a person. If, after reading the tree, there is no CLI
presenter in this repo to hook (planning note 4), say so on the MR with the evidence instead of
building one — and name what the deterministic check is (for example a rendering helper the tests
call), so "the presenters agree" is testable without a live UI.

**2d. Evidence projection (optional, folds in here).** If it fits without widening scope: a
projection that reports "this turn produced N text deltas over M seconds, settled `completed`",
built from the batches the transcript SQL already reads. Not required to close the bug; it is what
keeps the next report from being "not streaming" when the answer is "the lane was diagnostic".

**Acceptance:** a machine-originated wake is distinguishable from a human note in
`session_transcripts` output, with a test that pins it; machine-originated turns render as activity
rather than as a reply to a person in whatever presenter this repo actually ships (or the absence
of one is stated on the MR with evidence and a testable deterministic check named instead);
`npm test`, `npm run check:types`, `npm run lint` pass.

## Out of scope

- The `slopkit/rig` half: the live subscription on a conversation the UI did not open, the warm
  conversation for an unprompted session, and the session-name ↔ conversation-id bijection. That is
  the companion spec, posted as a comment on the spec MR and owned by the operator.
- Changing Flue's signal classification. `display: 'diagnostic'` for a dispatched signal is
  deliberate framework behavior, and the runtime is a pinned dependency.
- Any rename of rig session names or Flue conversation ids — a data migration, not a fix here.
- Reading `@flue/runtime` docs instead of `dist/` when a behavior matters; the pinned 2.0.3 docs
  still describe the removed `harness: true` tool contract.

## Files (starting points)

- `relay/dispatch.ts` (`:223` `mrEvent`, `:246` `mrPayload`, `:559` `triggerWork`, `:258`
  `DispatchDeps`), `relay/dispatch.test.ts`
- `relay/server.ts` (trigger route + deps wiring), `relay/server.test.ts`, `relay/README.md`
- `src/tools/core/session-transcripts.ts` (`AGG_SQL`, `SUBMISSIONS_SQL`, `EXCERPTS_SQL`, excerpt
  assembly), `src/tools/session-transcripts.ts`, `src/tools/session-transcripts.test.ts`
- `src/agent-ci/conversation-id.ts` (`flueConversationId`, the `kit-mr-…` spelling the transcripts
  actually join on — read it, do not change it here)
- `flake.nix` (`agency-flue-env` catalog check), `AGENTS.md`
- Pinned `slopkit/rig` (read-only from this repo — the trigger route's payload handling)

## Acceptance

- [ ] Every dispatched wake — human note, `status::*` transition, merge-time dispatch, documenter
      run — lands in the primary chat lane without a reload, verified against the real UI.
- [ ] The delivered turn carries an origin marker for machine-originated wakes; a presenter that
      wants the old compact rendering can find it.
- [ ] `relay/dispatch.test.ts` / `relay/server.test.ts` pin the payload for note, label-update,
      merge, and document modes.
- [ ] A wake that produces no visible reply within its preflight window leaves exactly one MR note
      naming the role and the reason — never silence and never two notes. Detection is server-side
      (option a, human decision 2026-10-14): the relay reads the runtime's stream/batches and notices
      a wake the runtime *accepted* but left silent, not only a dispatch call that failed. The
      narrowed (b) wording in `relay/README.md` at `479dd6e` is replaced.
- [ ] `session_transcripts` reports the origin of a turn; a mechanical wake does not read as a human
      question in the steward digest, and old streams without the marker still query cleanly.
- [ ] A machine-originated turn renders as activity rather than a reply to a person in the shipped
      presenter (or the absence of a CLI presenter is stated on the MR with a testable deterministic
      check named).
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass; `flake-checks` (`agency-flue-env`)
      stays green.
- [ ] The MR body records which side won the payload question (relay payload shape vs. companion
      spec client-side classification), read from the pinned rig.

## Verify

- Unit: the delivered payload per mode with the origin marker; the failure note on the throw path
  and on the create-timeout path, with an at-most-once assertion; the transcript projection with
  human and machine rows, and with a batch row missing the marker.
- Integration: a relay wake reaches a session and the MR shows the reply path end to end; a
  deliberately undeliverable dispatch (bad runtime URL in a scratch environment) leaves one note.
- Manual: open an MR session in the Rig UI whose wake was a webhook the viewer never sent and
  confirm the reply appears in place. Record the result in the MR body, including the case where the
  companion `slopkit/rig` change has not landed yet.

## Risks / open questions

- **The payload key risk is retired for the relay half.** `479dd6e` read the pinned rig (kit rev
  `8e8d34f8`, runtime `0.4.141`) and recorded the chain: payload key `message` → `prompts/work.md` →
  `agent.dispatch()` → `user_message` → `display: 'visible'`. What is still unproven is the **UI**
  rendering without the companion `slopkit/rig` subscription; the real-UI run is the check.
- **"No visible reply" needed a new read, and it is decided.** `RuntimeApi` reads sessions only. The
  human chose (a) — a server-side stream/batch read — over the (b) narrowing the developer shipped at
  `479dd6e`. Until (a) lands, the shipped note still means "dispatch failed / never became ready",
  and the acceptance line cannot be checked.
- **`display` is a hint, not a contract.** Nothing guarantees a first-party presenter routes
  strictly on `display`, and we are asking it to show what it was built to hide. The acceptance run
  is the real UI.
- **Everything visible is a real trade.** Wipes, split prompts, and documenter runs now sit in the
  chat lane. The origin marker (Task 1) and the presenter work (Task 2) are what keep it from
  becoming noise; if the UI ends up unreadable the fallback is presenter-side filtering, never a
  return to a hidden lane.
- **Half a fix still needs a refresh.** Reclassifying a wake without the `slopkit/rig` subscription
  leaves the literal complaint standing; do not close the bug on the relay half alone.
- **Old transcript rows.** Marker capture is best-effort on batches that predate it; state the
  fallback in the MR body so the steward's digest does not start reporting unknowns as machine
  wakes.
