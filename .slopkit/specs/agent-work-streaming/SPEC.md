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

Worth stating because the report's own premise — "it might require looking into rig and its
internals" — rests on it, and because two artifacts disagree about what the login actually is.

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

## Proposed change

Do not try to change Flue's classification — the reporter's premise is that the runtime UI is right
and wakes are wrong, and `display: 'diagnostic'` for a dispatched signal is deliberate framework
behavior, not a bug we should patch around. Split the fix by what each half can actually see.

### 1. This repo: every human-facing wake is a user turn (`relay/`)

A webhook is an event the *application* received, which is why Flue classifies triggers as dispatch.
But a human comment that mentions `@kit-scaffolder` is genuinely a 1:1 turn addressed to that agent,
and so is a label transition that hands the MR to the next role. Those want chat semantics: the
agent's reply belongs in the visible lane and the wake belongs there with it.

Make the relay deliver a `kind: 'user'` message on the trigger payload when the wake came from a
human (a note, a label change, a mention), and keep signals for genuinely machine-to-machine
fan-out (wipe, split bookkeeping) where diagnostic is the honest lane. The payload is merged into
the session context (`contextOverrides` default), so this is a payload-shape change in
`mrPayload`/`mrEvent` (`relay/dispatch.ts`) plus a documented switch — confirm against
`slopkit/rig` what the trigger route's default `contextOverrides` does with the body before
committing to it, since a payload key the runtime ignores is a silent no-op.

Also make **the failure visible when the chat lane is expected and empty**: a relay wake that expects
a user-visible reply and produces no `display: 'visible'` message within the preflight window should
say so on the MR. Today the acceptor logs to a pod and the MR stays silent, which is why this took a
human report to find.

The catalog check in `flake.nix` (`agency-flue-env`) pins `services.flue.env.FLUE_AGENT_MODULE` and
`FLUE_DB_MODULE`, so a trigger-shape change must keep that check green.

### 2. `slopkit/rig`: a live subscription for a conversation the UI did not open (other repo)

This is the other half and it cannot land here. The constraint is not a lack of a streaming API —
Flue's wire protocol has everything needed (`?view=updates&offset=…&live=sse`, `control` events
carrying `streamNextOffset`/`upToDate`, `: heartbeat` every 15s, `POST /:id/abort`, and
`observe()`/`wait()`/`read()` in the SDK):

- **Subscribe when the conversation changes under the viewer.** When the list/history call reports a
  root conversation the UI did not create or send to, `observe()` it (resume from the snapshot's
  `offset`) instead of leaving the page as a one-shot snapshot. `@flue/react`'s `refresh()`
  re-runs history catch-up and resumes live updates, and the docs say deciding when to re-check is
  the application's responsibility — "to observe a conversation that may be created out-of-band
  after mount — by a server-side wakeup, queue worker, or webhook — call `refresh()`". This is that
  exact case.
- **Or keep a conversation warm for the session's life.** A conversation that has never received a
  message returns `stream_not_found` on every read route and is created by the first admitted
  `POST`. A session that was created but has not been prompted yet may have no stream at all.
- **Artifact from the same tarball:** the docs in `@flue/runtime` 2.0.3 still describe the removed
  `harness: true` tool contract and pre-rename paths (`docs/guide/migration.md` discusses it as
  already gone), so the docs and `dist/` in that release are out of sync. Read `dist/` when a
  behavior matters, and do not treat the packaged docs as current API.

Sequencing matters more than either fix in isolation: the visible-lane fix in this repo makes old
wakes *readable on refresh*, and the subscription fix makes new wakes *live*. The report asks for
both; a fix that only reclassifies still needs a refresh for a wake the viewer did not trigger.

### 3. Evidence tooling that can answer "was it streaming?" (this repo, optional)

The steward can already read the durable stream (`session_transcripts` →
`flue_conversation_streams` / `_batches`), and the batches carry exactly the records in question
(`assistant_text_delta`, `assistant_message_started`, `submission_settled`). A projection that says
"this turn produced N text deltas over M seconds, settled `completed`" turns this class of report
into a query. Not required to close the bug; it is what keeps the next one from being reported as
"not streaming" when the answer is "the chat lane was a diagnostic lane".

## Delivery shape

- Size: medium (one repo's relay payload path, one cross-repo runtime fix)
- Shape: epic + tasks (2) when this MR merges
- Split:
  1. **A wake a human can watch.** The relay half: deliver user turns for human-initiated wakes,
     keep signals for machine fan-out, comment on the MR when a visible reply never arrives, and
     update `relay/README.md` + `AGENTS.md`. One MR, `relay/` + `src/relay/` + docs, with the
     payload-shape tests in `relay/dispatch.test.ts` / `relay/server.test.ts`.
  2. **`slopkit/rig`: subscribe to wakes you did not send.** The runtime half, opened against
     `slopkit/rig` (not this repo): re-read and `observe()` when the active conversation changes
     under a mounted viewer, keep the session's conversation warm so a first wake has a stream, and
     a regression test that a wake with no UI-side send still renders without a page reload.
- Rationale: the two halves live in different repositories with different owners, and Task 2 is the
  one that satisfies the literal complaint ("a full page refresh is needed"). Folding them would
  make one MR that no single reviewer can run end to end. Two tasks is the floor; the evidence tool
  (Item 3) is not worth a third MR and can ride with Task 1 or be dropped.

## Acceptance

- A human note on an MR that dispatches a role produces a reply in the Rig UI's **primary chat
  lane** without a page reload, and the same is true for a `status::*` label transition.
- The agent's own transcript (`session_transcripts`) records the wake as a chat turn
  (`purpose: 'user'`, `display: 'visible'`) for human-initiated wakes, and as a dispatch signal for
  machine fan-out (wipe, split).
- `relay/dispatch.test.ts` and `relay/server.test.ts` pin the delivered payload shape for note,
  label-update, merge, and document modes; `npm test`, `npm run check:types`, `npm run lint` pass,
  and `flake-checks` (`agency-flue-env`) stays green.
- A relay wake that fails to produce a visible reply within its preflight window leaves exactly one
  MR note naming the role and the reason — not silence.
- In `slopkit/rig`: opening a session whose conversation was driven by a webhook (never by the
  viewer) renders the streaming reply in place, with no reload; the UI resumes from the snapshot
  `offset` and reconnects from the last `control` event's `streamNextOffset`.
- `relay/README.md` and `AGENTS.md` describe the wake→lane mapping and no longer imply that the
  runtime's chat lane is the only place a wake appears.

## Risks and open questions

- **Confirm before building.** The trigger-route payload handling (`contextOverrides`) and the
  session-name → conversation-id mapping both live in `slopkit/rig` and were not readable from this
  session. Task 1 must confirm the first by reading the pinned rig; Task 2 must not assume the
  second.
- **`display` is a hint, not a contract.** Nothing guarantees a first-party presenter routes strictly
  on `display`. Task 2's regression test is what pins the actual behavior, so write it against the
  UI, not the projection.
- **Signals are load-bearing.** Reclassifying everything as `user` would put machine fan-out (wipes,
  split prompts, documenter runs) in the chat lane and inflate transcripts. The split by "human
  initiated" is the design decision to review here.
- **Docs drift in the pinned Flue release.** `@flue/runtime` 2.0.3's `docs/` describe a tool
  contract (`harness: true`) its own `dist/` has already removed. An implementer who reads the docs
  instead of `dist/` will build against the wrong API.
