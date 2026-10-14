# Wakes nobody can watch: relayed agent runs are invisible until the page is reloaded

Reported on this MR: agents using Flue do not stream their responses. A message typed directly in
the Rig runtime frontend streams live. Every other wake — the ones this repo generates — shows
nothing until a full page refresh.

The cause is not a broken stream. It is that the two paths deliver different *kinds* of input: the
runtime UI sends a `user` message, the relay sends a `signal`, and Flue deliberately hides signal
messages from the primary chat lane. Nothing is genuinely lost; the transcript stream carries every
delta. The UI just never renders it in place.

Everything below is read from the shipped code, not inferred: `@flue/runtime` 2.0.3's published
tarball (docs **and** `dist/`) and the `rig` CLI release `0.4.141` the CI template downloads.

**Decisions taken by the human on 2026-10-14** (this MR, note after the first draft):

1. **Every wake is visible.** Not just human-initiated ones — machine fan-out (wipe, split,
   documenter) is visible in the chat lane too. The earlier "keep signals for machine-to-machine
   fan-out" split is dropped; the "guard that replaces the old split" paragraph in Item 1 carries the
   consequence.
2. **The session-name/conversation-id mismatch is a bug.** Align the two identifiers rather than
   document the assumption. That work is in the companion `slopkit/rig` spec, not here.
3. **The `slopkit/rig` half is a separate spec, tracked by the operator.** Its text is posted as a
   comment on this MR and the operator is asked to land it in `slopkit/rig` and sequence the two
   MRs.

## Root cause

Three independent facts compose into the symptom.

**1. The relay's trigger route delivers a `signal`.**

Every wake that is not the operator chat goes through `makeTrigger` (`relay/server.ts`), which POSTs
JSON to the Rig runtime's trigger endpoint with `x-gitlab-event: work`:

```ts
const url = `${runtimeUrl}/v1/agents/${encodeURIComponent(input.agent)}/webhooks/gitlab-agency/work?${params}`;
```

That endpoint is the `triggers.work` route declared in `layers/agency/default.nix`, matched by
`kinds.work = { match.headers."x-gitlab-event" = "work"; }` and rendering
`layers/agency/prompts/work.md`, which is exactly `{{{payload.message}}}`.

In Flue 2.0.3 a webhook/trigger payload is not a chat turn. `DeliveredMessage` has two shapes, and
only one of them is chat:

```ts
type DeliveredMessage =
  | { kind: 'user'; body: string; attachments?: DeliveredAttachment[] }
  | { kind: 'signal'; type: string; body: string; attributes?: Record<string,string>; tagName?: string };
```

From `@flue/runtime` `dist/dispatch-nU3cIlT-.mjs` (`projectCompletedMessage`, `encodeRecord`):
`role: 'user'` projects as `purpose: 'user', display: 'visible'`. Signals project through
`classifySignal`, whose **default arm** is:

```js
default: return { purpose: "dispatch", display: "diagnostic" };
```

`purpose: 'dispatch'` is documented as "internal dispatch/control input";
`display: 'diagnostic'` as "for an activity/diagnostics panel" rather than "primary chat"
(`docs/sdk/flue-client.md`). The rig admin UI is a first-party Flue presenter; the visible chat is
the `display: 'visible'` lane. So on a relay wake the UI has nothing new to append to the chat it is
showing.

**2. The stream itself is fine, and the UI is not live by default.**

`message-delta` chunks (`{ kind: 'text' | 'reasoning', delta }`) are emitted with headers only at
turn boundaries, and the deltas are recorded as they arrive — the client-side flush is a 1s timer
(`CANONICAL_FLUSH_DELAY_MS = 1e3`, `dist/sql-agent-execution-store-RrAtlpSL.mjs`), so worst-case
latency is about a second. A `conversation-reset` carrying a full snapshot lands both when a
conversation is created and on compaction.

Hiding is therefore not the only reason a refresh "works": `observe()` is the only live mode. A
plain `GET` is a one-shot snapshot (`?view=history`), and `?view=updates&live=sse` must be opted
into. The UI only has an open stream when *it* was the one that sent the message. On a wake it did
not send, there may be no subscription at all, which is why a refresh is what makes the reply appear.

**3. A refresh also *looks* like it works because the wake is visible through a different door.**

`flue run` — the local/CLI path — presents the raw chunk stream to stderr and prints `assistant`
text from `message-delta` events (`dist/flue.js`, `createLineEventPresenter`). It is not chat-only,
so an operator running `flue run` sees text the browser UI does not. Anyone testing with the CLI
would report the opposite of what the report says.

## Secondary finding: the session name and the conversation id are different things

Confirmed as a **bug** by the human on 2026-10-14 — "Align them." Fixing it is part of the
companion `slopkit/rig` spec (Item 2 below), not this repo: the mapping is runtime code.

- Flue keys a conversation by `(agent identity, conversation id)` → stream path
  `agents/<identity>/<conversationId>` (`agentStreamPath`). The conversation id is the `<id>` the
  caller chose, passed as the URL's last segment.
- The relay passes the trigger's `session` query parameter (`input.sessionName`) into
  `/v1/agents/<agent>/webhooks/...`, so the runtime maps Rig session name → Flue conversation id
  somewhere in `slopkit/rig`. That mapping lives in the runtime, which is **not** in this repo —
  `runOn (workdir)`, no `copy (workspace)` — and the `rig` CLI only speaks `/v1/sessions`,
  `/v1/sessions/by-name/`, `/attach`, `/shell`, `/healthz`, `/version`.
- So `agency-<projectId>-<mrIid>-<role>` **names** the wake, and `kit-mr-<mrId>-<role>` is the Flue
  conversation id the transcripts SQL reads (`src/tools/core/session-transcripts.ts` — it matches
  `agents/<role>/<instanceId>` against `flue_agent_submissions.session_key`). Nothing in this repo
  sends `kit-mr-…` to the runtime, and nothing asserts the two strings correspond. AGENTS.md
  ("named sessions `agency-{projectId}-{mrIid}-{role}`") and the transcripts design doc
  (`docs/superpowers/specs/2026-10-03-steward-agent-design.md` §4) both describe a link that is
  currently assumed, not verified. What the transcripts really join on is the **agent identity**
  (`agents/<role>/…`, which *is* `Scaffolder.agentName = "scaffolder"`), so the digest is
  trustworthy; only the "which MR" half is unverified.
- Human decision: one identifier, or a checked bijection. The companion spec proposes the latter
  (a runtime assertion plus a relay-side test), because the session name is a Rig API surface that
  operators and dashboards already use, while the conversation id is baked into the durable
  transcript paths and the steward's SQL. Renaming either is a data migration; proving they agree is
  a test.

## Proposed change

Do not try to change Flue's classification — the reporter's premise is that the runtime UI is right
and wakes are wrong, and `display: 'diagnostic'` for a dispatched signal is deliberate framework
behavior, not a bug we should patch around. Instead: deliver wakes as chat, and make the runtime
that renders them live. Everything delivered is visible (decision 1).

### 1. This repo: relay wakes are user turns (`relay/`)

A webhook is an event the *application* received, which is why Flue classifies triggers as dispatch.
But from the agent's point of view every wake on this MR is a turn addressed to it — a human note, a
`status::*` transition, a split prompt, a documenter run. All of them belong in the primary chat
lane, and decision 1 says put them there.

Make the relay deliver a `kind: 'user'` message on the trigger payload for every dispatched wake.
The payload is merged into the session context (`contextOverrides` default), so this is a
payload-shape change in `mrPayload`/`mrEvent` (`relay/dispatch.ts`) plus a documented switch —
confirm against `slopkit/rig` what the trigger route's default `contextOverrides` does with the body
before committing to it, since a payload key the runtime ignores is a silent no-op. If the runtime
can only render a trigger as a signal, the fallback is the client-side classification in the
companion spec (Item 2), and Task 1 must record which side won.

**The guard that replaces the old split.** Sending fan-out into the chat lane has a cost: a wipe or a
split prompt becomes a visible turn, and `flue run`-style presenters and the transcripts will show
machinery as conversation. Keep it honest instead of hidden — mark machine-originated turns in the
delivered metadata (the `attributes` map on a signal, or response metadata on the relay side) and
have the presenter render them as system/activity entries rather than as a human's question. The
wake is visible; it is not pretending to be a person.

Also make **the failure visible when the chat lane is expected and empty**: a relay wake that expects
a user-visible reply and produces no `display: 'visible'` message within the preflight window should
say so on the MR. Today the acceptor logs to a pod and the MR stays silent, which is why this took a
human report to find.

The catalog check in `flake.nix` (`agency-flue-env`) pins `services.flue.env.FLUE_AGENT_MODULE` and
`FLUE_DB_MODULE`, so a trigger-shape change must keep that check green.

### 2. Cross-repo: the live subscription and the identifier alignment

Both halves are `slopkit/rig` work and are specified separately, as a comment on this MR (decision
3). The operator is asked to land that spec in `slopkit/rig` and orchestrate the sequencing with
this repo's Task 1. Summary:

- **A live subscription for a conversation the UI did not open.** The streaming API is complete
  already (`?view=updates&offset=…&live=sse`, `control` events carrying
  `streamNextOffset`/`upToDate`, `: heartbeat` every 15s, `POST /:id/abort`, and
  `observe()`/`wait()`/`read()` in the SDK). What is missing is the decision to *use* it: when the
  active conversation changes under a mounted viewer, `observe()` it (resume from the snapshot's
  `offset`) instead of leaving the page as a one-shot snapshot. `@flue/react`'s `refresh()`
  re-runs history catch-up and resumes live updates; the docs say deciding when to re-check is the
  application's responsibility — "to observe a conversation that may be created out-of-band after
  mount — by a server-side wakeup, queue worker, or webhook — call `refresh()`". This is that case.
- **Keep a conversation warm for the session's life.** A conversation that has never received a
  message returns `stream_not_found` on every read route and is created by the first admitted
  `POST`. A session that was created but not yet prompted may have no stream at all, so the first
  wake has nothing to subscribe to.
- **Align the session name and the conversation id** (decision 2, "Sounds like a bug"). The runtime
  maps the trigger's `session` to a Flue conversation id; nothing asserts the two agree with the
  `kit-mr-…` spelling the transcripts SQL assumes. Prove the bijection (or make one identifier the
  only one), rather than leaving it inferred.
- **Artifact from the same tarball:** the docs in `@flue/runtime` 2.0.3 still describe the removed
  `harness: true` tool contract (`docs/guide/migration.md` calls it already gone), so `docs/` and
  `dist/` in that release disagree. Read `dist/` when a behavior matters.

Sequencing matters more than either fix in isolation: Task 1 makes a wake land in a lane the UI
*can* render, and the companion spec makes the UI render it *live*. A fix that only reclassifies
still needs a refresh for a wake the viewer did not trigger — which is the literal complaint.

### 3. Evidence tooling that can answer "was it streaming?" (this repo, optional)

The steward can already read the durable stream (`session_transcripts` →
`flue_conversation_streams` / `_batches`), and the batches carry exactly the records in question
(`assistant_text_delta`, `assistant_message_started`, `submission_settled`). A projection that says
"this turn produced N text deltas over M seconds, settled `completed`" turns this class of report
into a query. Not required to close the bug; it is what keeps the next one from being reported as
"not streaming" when the answer is "the chat lane was a diagnostic lane".

## Delivery shape

- Size: medium (one repo's relay payload path; the runtime half is a separate spec)
- Shape: epic + tasks (2) when this MR merges
- Split:
  1. **Every relay wake is a visible chat turn.** The relay work: deliver `kind: 'user'` for all
     dispatched wakes, mark machine-originated turns in metadata so presenters and transcripts do not
     show machinery as a person's question, comment on the MR when a visible reply never arrives,
     and update `relay/README.md` + `AGENTS.md`. One MR, `relay/` + `src/relay/` + docs, with the
     payload-shape tests in `relay/dispatch.test.ts` / `relay/server.test.ts`.
  2. **Hook the CLI/transcript presenters up to the new lane.** `flue run`'s presenter and the
     `session_transcripts` projection both key off the chunk stream; once wakes are user turns they
     must render machine-originated turns as activity, not as conversation, and the transcripts SQL
     should carry the origin so the steward's digest stays readable. Small, but it is a different
     tree from Task 1 and it is the difference between "visible" and "noisy".
- The companion `slopkit/rig` spec (Item 2) is **not** a task MR here — it is posted as a comment and
  owned by the operator (decision 3).
- Rationale: the remaining work after the runtime half is split out is two coherent changes in
  different trees — the relay payload path and the presenters that read it. Pooling them into one MR
  would mix a wire-shape change with its consumers, and the consumers are what make the visibility
  decision safe. Two is the floor; the evidence tool (Item 3) folds into whichever task needs it.

## Acceptance

Task 1 — relay wakes are visible chat turns.

- A human note, a `status::*` label transition, a merge-time dispatch, and a documenter run each
  produce their reply in the Rig UI's **primary chat lane** without a page reload.
- The relay's trigger payload delivers a chat-shaped message for every dispatched wake; no wake
  depends on Flue's signal classification to appear.
- Machine-originated wakes are still distinguishable: the delivered turn carries an origin marker,
  and a presenter that wants the old compact rendering can find it.
- `relay/dispatch.test.ts` and `relay/server.test.ts` pin the delivered payload shape for note,
  label-update, merge, and document modes; `npm test`, `npm run check:types`, `npm run lint` pass;
  `flake-checks` (`agency-flue-env`) stays green.
- A relay wake that fails to produce a visible reply within its preflight window leaves exactly one
  MR note naming the role and the reason — not silence.

Task 2 — the presenters agree with the new lane.

- `session_transcripts` reports the origin of a turn, so a mechanical wake no longer reads as a
  human question in the steward's digest.
- The `flue run` / CLI-style presenter renders machine-originated turns as activity entries rather
  than as an assistant reply to a person.
- `npm test` passes with the projection changes covered by `src/tools/session-transcripts.test.ts`.

Companion spec (`slopkit/rig`, operator-owned — proved there, not here).

- Opening a session whose conversation was driven by a webhook (never by the viewer) renders the
  streaming reply in place, with no reload; the UI resumes from the snapshot `offset` and reconnects
  from the last `control` event's `streamNextOffset`.
- A newly created, not-yet-prompted session has a conversation to subscribe to.
- The Rig session name and the Flue conversation id are provably the same wake — asserted in the
  runtime and covered by a test — so `kit-mr-<mrId>-<role>` in the transcripts is trustworthy.

## Risks and open questions

- **Confirm before building.** The trigger route's payload handling (`contextOverrides`) lives in
  `slopkit/rig` and was not readable from this session. Task 1 must confirm it by reading the pinned
  rig before committing to a payload key; a key the runtime ignores is a silent no-op, and that is
  the most likely way this fix ships looking done while doing nothing.
- **`display` is a hint, not a contract.** Nothing guarantees a first-party presenter routes strictly
  on `display`, and we are now asking it to show things it was built to hide. Task 1's acceptance
  run must be against the real UI, not against the projection.
- **Everything visible is a real trade.** Decision 1 puts wipes, split prompts, and documenter runs
  in the chat lane. The origin marker in Task 1 and the presenter work in Task 2 are what keep that
  from becoming noise; if the UI ends up unreadable, the fallback is presenter-side filtering, not
  reverting to a hidden lane.
- **Docs drift in the pinned Flue release.** `@flue/runtime` 2.0.3's `docs/` describe a tool
  contract (`harness: true`) its own `dist/` has already removed. An implementer who reads the docs
  instead of `dist/` will build against the wrong API.

