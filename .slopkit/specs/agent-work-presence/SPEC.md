---
mr_iid: 200
---

## Problem Statement

A person who comments `@kit-scaffolder` cannot tell whether anything heard them. On this merge
request the webhook did arrive, the dispatch threw (`fetch failed`), and the only trace afterwards
was a failure note four seconds later — no marker on the comment, no session, and the human typed
"retry" by hand at 10:25. When dispatch does work, the MR looks the same: nothing appears until the
agent has finished enough work to write a note, which is minutes later.

Three separate silences add up to that:

- **The comment that started a wake is unmarked.** The relay accepts a note, routes a role, and
  creates or prompts a Rig session, but the note itself never changes. A reader cannot distinguish
  "not picked up" from "picked up, working".
- **A working agent says nothing until it is done.** Today's instructions ask for summaries and for
  a note when blocked; nothing asks the agent to say what it is doing when it starts. A run that
  spends ten minutes reading code is indistinguishable from a run that died.
- **Sessions are invisible on the MR.** Sessions are named
  `agency-{projectId}-{mrIid}-{role}` and live only in the Rig runtime; the only index of them is
  the relay's in-memory dashboard, which clears on every pod restart. Tracing what worked on an MR
  means knowing the naming scheme and searching the runtime by hand.

The cost is visible in behaviour, not only in feelings: humans poll, retry, or start a second
session that duplicates one already running. The relay already pays for part of this — it runs a
120-second silent-wake detector precisely because a wake can produce nothing observable.

## Solution

Every MR shows, in the place the human is already looking, that an agent took the work and which
agent sessions exist: a 👀 reaction on the comment that woke a bot, one short "starting X" note when
an agent begins meaningful work, and a session index in the MR description that links each role's
session for that MR. The reaction and the index are written by the relay in the same path that
dispatches the wake, so they do not depend on a model choosing to mention them.

## Delivery shape

- Size: medium
- Shape: epic+tasks
- Rationale: three independently verifiable surfaces — a relay-side reaction on note wakes, a
  relay-maintained session index in the MR description, and one instruction rule for when an agent
  announces itself — that share one intent but ship and get checked separately.

## User Stories

1. As a person who mentions a bot on an MR, I want that comment reacted to with 👀 as soon as the
   relay dispatches a session, so I know it was received before any agent text exists.
2. As a reviewer watching an MR, I want one short note saying what an agent is about to do when it
   starts meaningful work, so a long silent run reads as work rather than death.
3. As a reviewer, I want no note when the wake asked nothing of that agent, so a "starting" note
   means work actually started.
4. As an operator, I want the MR description to list every agent session that worked this MR with a
   link to the runtime, so I can open the right transcript after a restart without knowing session
   naming.

## Implementation Decisions

- **Determinism lives in the relay, not in a prompt.** The reaction and the index are GitLab writes
  made by the relay on the dispatch path — after the event is accepted and a role is resolved, at
  the moment the session is created, prompted or triggered — so they land before the model's first
  token and land even when the dispatch then fails. No instruction text asks an agent to add either.
- **The reaction is cast by the dispatching role's own identity.** The relay already holds
  `KIT_TOKEN_<ROLE>` and forwards it to the session; the same token awards the reaction, so the
  marker is the bot that took the work, and a comment naming two roles collects two reactions. A
  single shared token would attribute every role to one account.
- **Only note-borne wakes can be marked.** A reaction needs a comment; a `status::*` transition or a
  pipeline wake has none, so it is not marked. A wake the preflight skips creates no session and
  earns no marker — the marker means "a session was dispatched", not "a webhook arrived".
- **The marker is best-effort and never changes the dispatch outcome.** A failed award is logged and
  ignored: presence must not be able to break a wake.
- **The session index is a third description block, owned by the relay.** The description already
  carries two marker-delimited blocks (planning, execution); the index is a third, alongside them
  and outside both. It lists one line per session — role, session name, runtime link — and is
  append-only keyed by session name, so a session that was wiped on close or merge stays visible as
  a record of who worked the MR. The link is the runtime's session page
  (`RIG_RUNTIME_URL/sessions/<name>`), the shape the operator start API already returns.
- **Agents keep their block ownership.** `mr_update_description` replaces only its own marker block,
  so a relay-written index survives an agent's plan or execution write, and an agent never needs to
  know the index exists.
- **One instruction rule, stated once.** The announcement rule goes into the shared instruction
  block every role inherits, in one line and with the human's own contrast: post a short note naming
  what you are starting; do not post when the wake asks nothing of you (state unchanged, another
  role's lane, nothing to do). Model-facing runs announce *meaningful work*, not "I read a note".
- **Prompts stay minimal.** The new rules add no per-role prompt text, no relay prompt lines, and no
  session-index hints: the two deterministic markers need no model participation, and the
  announcement is one line in the shared block. Where a role prompt already restates a rule, the
  shared line is the single copy.
- **Preflight and the announcement rule agree.** The relay already decides "nothing to do" before a
  session exists; the rule must line up with that boundary so an agent never announces work and then
  finds the state unchanged.

## Testing Decisions

- **Relay dispatch seam.** The existing relay tests drive the dispatch entry point with a fake
  runtime and a fake GitLab API; the reaction and the index write are observed there — one award to
  the note id that woke the role, cast with that role's token, and an index block that gains a row
  per dispatched session. The failure case (GitLab write errors) is asserted to leave the dispatch
  result and the runtime calls unchanged. Prior art: the silent-wake and notify-failure tests, which
  already treat an external write as a side effect to be proved, not assumed.
- **Description block seam.** The marker-preserving replace is a pure function with its own unit
  tests today; the index reuses it, so the interesting cases (missing block, foreign block present,
  repeated write) are asserted there rather than through a live MR.
- **Instruction text.** One assertion that the rule appears once in the shared block and that no
  role prompt duplicates it. Prose that a reader judges, not a per-role snapshot suite.
- The tester's proof is a live MR: mention a bot, see the reaction on the note before any agent
  text, see the one-line start note, and see the index block list that session with a working link.

## Out of Scope

- No other emoji, no removal or replacement of the 👀 once cast, and no reaction on label-only
  events, pipeline wakes, or issue notes.
- No change to the silent-wake detector, its window, or its retry.
- No new datastore, dashboard, or console surface: the MR description is the index.
- No embedding of transcripts or excerpts — links only.
- No per-role announcement wording beyond the shared line.
- No change inside `slopkit/rig`; the marker is cast through GitLab's API by the relay.

## Further Notes

- Rejected: asking each agent to award the emoji itself. Model output is not deterministic and
  arrives after the model's first token, so it cannot mean "received".
- The eyes marker lands even when the dispatch then fails, which is the honest reading: the webhook
  was received. A failed dispatch still gets its existing failure note, so the MR shows both.
- Accepted race: the relay and `mr_update_description` both write the description; GitLab keeps the
  last write. The index is rewritten on the next dispatch and the agent tool only replaces its own
  block, so a lost row reappears rather than corrupting either block.
- Open question carried to plan time: whether the index should also list operator conversation
  sessions that touched the MR. Those sessions are conversation-scoped, not MR-scoped, so the first
  cut links only the MR-named role sessions.
