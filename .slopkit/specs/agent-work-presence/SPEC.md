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
agent sessions exist: a 👀 reaction on the comment that woke a bot once the wake was accepted, ❌ on
the same comment when the dispatch failed, one short "starting X" note when an agent begins
meaningful work, and a session index in the MR description that links each role's session for that
MR. The two comments-side markers are outcomes the trigger reports, not things a model chooses to
mention.

## Delivery shape

- Size: medium
- Shape: epic+tasks
- Rationale: three independently verifiable surfaces — an outcome marker on the comment that woke a
  bot, a relay-maintained session index in the MR description, and one instruction rule for when an
  agent announces itself — that share one intent but ship and get checked separately.

## User Stories

1. As a person who mentions a bot on an MR, I want that comment marked 👀 once its session actually
   accepted the wake, and marked ❌ when the dispatch failed, so one glance tells me whether the
   work started or the wake died.
2. As a reviewer watching an MR, I want one short note saying what an agent is about to do when it
   starts meaningful work, so a long silent run reads as work rather than death.
3. As a reviewer, I want no note when the wake asked nothing of that agent, so a "starting" note
   means work actually started.
4. As an operator, I want the MR description to list every agent session that worked this MR with a
   link to the runtime, so I can open the right transcript after a restart without knowing session
   naming.

## Implementation Decisions

- **The outcome marker belongs to the trigger, not to a prompt and not to pre-dispatch glue.**
  Two emoji carry the outcome on the comment that woke the bot: 👀 once the wake is accepted by the
  session, ❌ when the dispatch fails. The trigger configuration declares this — the same place that
  declares the provider, the work kind, and the prompt — so the marker is a property of a trigger
  succeeding or failing, identical for every trigger that opts in, and impossible for a session to
  forget. Nothing is written before the outcome is known, and no instruction text asks an agent to
  add either.
- **Only a direct mention is marked.** A comment earns a marker when its body names the bot
  (`@kit-<role>`) and a session for that role is dispatched. A plain comment that wakes the state
  role, a `status::*` transition, and a pipeline wake are not marked: there is either no comment or
  no mention, and the marker's meaning is "this mention was taken".
- **The marker is cast by the role that took the work.** Each role already has its own credential
  for its session, and the same identity casts its reaction, so a comment naming two roles collects
  the reactions of both, and the marker never reads as a shared bot noticing everything.
- **A marker failure never changes the outcome it reports.** If the reaction write fails, that is
  logged and dropped; a failed reaction cannot turn a delivered wake into a failed one.
- **The session index is a third description block, owned by the relay.** The description already
  carries two marker-delimited blocks (planning, execution); the index is a third, alongside them
  and outside both. It lists one line per session — role, session name, runtime link — keyed by
  session name so a session that is dispatched again, created after a prompt, or woken by three
  separate notes still occupies exactly one line. Re-dispatches update that line rather than adding
  one, and a session wiped on close or merge stays as a record of who worked the MR. The link is the
  runtime's session page (`RIG_RUNTIME_URL/sessions/<name>`), the shape the operator start API
  already returns.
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

- **The trigger seam.** Whatever carries the outcome — the trigger path in the runtime, or the relay
  that posts to it — is exercised where the dispatch decision is already tested today, with a fake
  runtime and a fake GitLab API. Both outcomes are observed there: an accepted wake awards 👀 to the
  mention's note id with that role's token, and a dispatch that throws awards ❌ instead, leaving the
  failure note and the runtime calls otherwise unchanged. Prior art: the silent-wake and
  notify-failure tests, which already treat an external write as a side effect to be proved.
- **A marker that cannot be written proves nothing changes.** When the reaction call itself fails,
  the dispatch result is identical to the same dispatch without the marker, so presence can never
  become a second way for a wake to fail.
- **Description block seam.** The marker-preserving replace is a pure function with its own unit
  tests today; the index reuses it, so the interesting cases (missing block, foreign block present,
  repeated write) are asserted there rather than through a live MR — including the case that matters
  most here: three dispatches of one session leave one line, not three.
- **Instruction text.** One assertion that the rule appears once in the shared block and that no
  role prompt duplicates it. Prose that a reader judges, not a per-role snapshot suite.
- The tester's proof is a live MR: mention a bot and see 👀 once its session has the wake, see the
  one-line start note, and see the index list that session once with a working link; break a dispatch
  and see ❌ on the comment.

## Out of Scope

- No other emoji: 👀 and ❌ only, never removed or replaced once cast, and no reaction on a plain
  note, a label-only transition, a pipeline wake, or an issue note.
- No change to the silent-wake detector, its window, or its retry.
- No new datastore, dashboard, or console surface: the MR description is the index.
- No embedding of transcripts or excerpts — links only.
- No per-role announcement wording beyond the shared line.

## Further Notes

- Rejected: asking each agent to award the emoji itself. Model output is not deterministic and
  arrives after the model's first token, so it cannot mean "received".
- Rejected: marking the comment the moment the webhook is accepted. A 👀 that can precede a failed
  dispatch reports arrival, not work; the pair 👀/❌ reports the outcome, which is what a reader
  needs.
- Open at plan time — the one fact this repository cannot answer: whether the runtime's trigger
  configuration already declares an outcome action it can execute itself, or whether the agency layer
  configures it and the runtime has to gain that ability first. If the runtime has it, the marker is
  pure configuration; if it does not, this epic carries a dependency on `slopkit/rig` and only the
  configuration lands here. The question is on the merge request; the answer decides nothing else in
  this spec.
- Accepted race: the relay and `mr_update_description` both write the description; GitLab keeps the
  last write. The index is rewritten on the next dispatch and the agent tool only replaces its own
  block, so a lost line reappears rather than corrupting either block.
- Operator conversation sessions are conversation-scoped rather than MR-scoped, so the first cut
  indexes only the MR-named role sessions.
