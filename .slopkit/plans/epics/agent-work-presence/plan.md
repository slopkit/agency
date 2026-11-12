---
title: "Agent work presence: a marked mention, a start note, and a session index on the MR"
status: "status::draft"
kind: epic
spec: agent-work-presence
source_mr_iid: 200
split_from_mr_iid: 200
mr_iid: 202
---
# Agent work presence: a marked mention, a start note, and a session index on the MR

**Outcome:** a person who mentions a bot on an MR can see, from the MR alone, that the wake landed, what the agent is doing, and which sessions have worked it. Three surfaces carry that: a reaction on the mentioning comment, one short start note, and a session index in the MR description.

**Spec:** `.slopkit/specs/agent-work-presence/SPEC.md` (MR !200, merged).

**Delivery shape:** medium · epic + tasks · three independently verifiable surfaces that share one intent but ship and get checked separately; the reaction carries a cross-repository dependency recorded below.

## Problem and evidence

On MR !200 a mention (`@kit-scaffolder`) arrived, the webhook was accepted, and the dispatch then threw `fetch failed`. The only trace was a failure note four seconds later: no session, nothing on the comment, and the human typed "retry" by hand at 10:25. A successful wake looks the same as that one until the agent has done enough work to write its first note, which is minutes later.

The relay already spends a 120-second window per wake on a silent-wake detector (`relay/dispatch.ts`, `SILENT_WAKE_WINDOW_MS`) precisely because a wake can produce nothing observable. That detector answers a different question — did a reply arrive — and it cannot tell a reader at the comment whether the mention was taken.

## What the epic delivers

- **The mentioning comment carries the outcome.** A comment that names a bot and gets a session for that role is marked 👀 once the wake is accepted, ❌ when the dispatch fails. The marker is cast by the role that took the work, so a comment naming two roles collects both. A plain comment that wakes the state role, a `status::*` change, and a pipeline wake are never marked.
- **The MR description lists the sessions that worked it.** One line per session, keyed by session name, linking the runtime's session page. Three dispatches of one session leave one line; a session wiped on close or merge stays as a record. The planning and execution blocks agents write are untouched.
- **An agent says what it is starting.** One short note naming the work, posted before a long read rather than after it, and no note at all when the wake asked nothing (state unchanged, another role's lane, nothing to do).

## Out of scope

- Any emoji other than 👀 and ❌, and any removal or replacement of a marker once cast.
- Markers on issue notes, plain notes, label-only transitions, or pipeline wakes.
- Any change to the silent-wake detector, its window, or its retry.
- A new datastore, dashboard, or console view. The MR description is the index.
- Transcript text or excerpts in the description. Links only.
- Per-role announcement wording beyond the one shared line.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | The MR description indexes its agent sessions | — | after a role has been woken three times, the description holds exactly one line for that session with a working runtime link, and an agent's plan or execution write leaves it intact |
| 2 | A wake that asks for work is announced in one line | — | a mention wake produces one short start note naming the work; a wake with nothing to do produces none |
| 3 | The comment that woke a bot carries its outcome | the runtime release that adds a post-delivery trigger action with the request's session env (`slopkit/rig`, requested by the operator) | a mentioning comment shows 👀 once its session accepted the wake and ❌ when the dispatch failed, cast as that role, and a failed reaction never changes the reported outcome |

Tasks 1 and 2 start from `main` and do not wait for the runtime change. Task 3 is the only one that does, and it lands last so its absence cannot hide behind a green epic.

## Risks that shape the split

- **The upstream dependency is the whole risk of task 3.** With today's trigger engine a handler runs *before* prompt delivery and its exit code is discarded, and the per-request session env is stripped from handlers, so a shared layer token would make every role react as one account. Both gaps are the reason the marker cannot be configuration yet. The task absorbs this: it does not start until a pinned runtime carries the action, and no other task's acceptance depends on it.
- **Two writers on one description.** The relay and `mr_update_description` both write it, and GitLab keeps the last write. Accepted: the index is rewritten on the next dispatch, and the agent tool replaces only its own block, so a lost index line reappears instead of corrupting a block.
- **A rule that fires where the relay already said no.** The relay decides "nothing to do" before any session exists. The announcement rule has to line up with that boundary, or an agent announces work and then finds the state unchanged. Task 2 owns that alignment.
- **A failed create must not become an index line.** A dispatch that never produced a session has nothing to record; only a session that exists is listed. Task 1 owns that distinction.

## Acceptance criteria

- A comment naming `@kit-<role>` on an MR is marked 👀 after that role's session accepts the wake, and ❌ when the dispatch fails; the author of the marker is that role's identity, not a shared bot.
- No marker appears on a note with no bot mention, on a `status::*` change, or on a pipeline wake.
- A failing reaction write leaves the wake's reported outcome unchanged and does not delay it past the trigger's own bound.
- After any number of dispatches, the MR description lists one line per session that worked the MR, each with a link to that session's runtime page, and every line survives a relay restart and an agent's own description write.
- A session that has been wiped on close or merge still appears in the index.
- An agent that begins meaningful work posts one short note naming it; a wake that asks nothing of that role posts none.
- The announcement rule appears exactly once in the shared instruction block, and no role prompt restates it.

## Proof

- A live MR: mention a bot, then read the comment for 👀 once its session holds the wake, one start note, and one index line linking a session page that opens. Force a dispatch failure (an unreachable runtime or a rejected trigger) and read ❌ on the same comment.
- The description block replace is a pure function with unit tests; the index reuses it, so the cases that matter are asserted there: a missing block, a foreign block present, a repeated write, and three dispatches of one session leaving one line.
- The shared instruction block: one assertion that the rule appears once and that no role prompt duplicates it.
- The runtime side of task 3 — delivered wake runs the action, failed wake runs the other — is proved in `slopkit/rig`'s own trigger tests, which ship with the release the task pins.
- The agency-side declaration is proved by evaluating the agent root and reading the trigger entry it materializes, and by the runtime's existing eval refusal for a trigger that declares two actions or none.

## Open decisions

None block the split. Task 3's start depends on one external fact: which `slopkit/rig` release carries the post-delivery action. If that release is not pinned when tasks 1 and 2 land, the epic reports it as an open item instead of declaring the marker done.
