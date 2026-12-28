---
title: Agent webhook dispatch reads as one handler per event kind
kind: spec
---
# Agent webhook dispatch reads as one handler per event kind

## Problem Statement

The relay turns a forge event into agent wakes through one dispatch function of
566 lines in [relay/server.ts](../../../relay/server.ts), in a 2,016-line file on
main `779a165e`. It handles three event kinds in one body:

- `note` (about 160 lines): bot and operator identity checks, previous-note
  read, role resolution, GitHub lane adoption, and the dispatch loop.
- `ci` (about 50 lines): merge request and pipeline reads, the consecutive
  failure cap, and the wake decision.
- `change` (about 290 lines across reopen, close, merge, open and update): label
  writes, lane issue close, split wake, session wipes, the janitor sweep after
  a refactor merge, GitHub per-label coalescing, and the own-working-state skip.

Six helpers beside it (the per-label delivery check, settled labels, issue
summon, human-opened merge request dispatch, merged-label clearing, question
clearing) add about 250 lines.

Every branch reads one context object of 20 fields: connection, project path and
id, GitLab URL and token, dispatch deps, previous-note reader, operator identity
check, cold-start marker, four optional readers, label-writing callbacks,
issue-lane hooks, the label-wake gate, the settle delay and the environment. A
note-only callback is built for CI and change events; a CI-only reader sits
beside merge-only hooks.

The file's history shows the cost. [relay/server.ts](../../../relay/server.ts)
took 119 commits in the ninety days to 2026-12-28, and recent ones touched this
dispatch repeatedly: the subscription prompt line on a subscribed merge request,
GitHub issue-lane open and close, the janitor sweep after a refactor merge, the
label-wake gate, and merged-label clearing. Each change was reviewed against
three unrelated event kinds in one 566-line diff. The webhook transaction around
it is already a list of named stages ([relay/webhook.ts](../../../relay/webhook.ts)),
and the route groups were split in earlier specs; this dispatch body is the
largest piece those specs left behind.

The suite reaches dispatch only through HTTP: [relay/webhook.test.ts](../../../relay/webhook.test.ts)
is 4,188 lines and reaches a dispatch rule after parsing a signed request,
resolving a project and recording a response. A rule such as the pipeline
failure cap or the GitHub per-label coalescing has no seam of its own.

## Solution

The agent dispatch keeps one entry, its inputs and its result shape, and hands
each event kind (note, ci, change) and each change action (reopen, close, merge,
open, update) to a handler that receives only the context it reads. Adding an
event kind adds one handler and one dispatcher case. Every message, reason, log
line, dispatched count and side-effect order stays as today, so the existing
webhook suite remains the behavior pin.

## Delivery shape

- Size: medium
- Shape: single-epic
- Rationale: one 566-line dispatch body split by event kind, with the existing
  webhook suite pinning behavior and each kind reviewable on its own. The epic
  plan decides the task split.

## User Stories

1. As a maintainer changing a wake for one merge request action (open, update,
   merge, close, reopen), I want that action's decision and dispatch in one
   place, so I review the rule beside that action alone.
2. As a maintainer changing note dispatch (operator requests, previous-author
   resolution, lane adoption), I want that path separate from merge request
   lifecycle and CI decisions, so a note rule change does not need the unrelated
   branches in view.
3. As a maintainer changing when a failed pipeline wakes a role, I want the CI
   path to own its pipeline reads, failure cap and wake decision, so the rule is
   testable without a signed webhook envelope.
4. As a reviewer, I want every branch to keep its current messages, reasons, log
   lines and dispatched counts, so I can compare the restructure against the
   existing suite without hunting for behavior deltas.
5. As whoever adds a forge event kind, I want one dispatcher that maps a kind to
   its handler and returns null for the rest, so a new kind does not enlarge an
   existing branch chain.

## Implementation Decisions

- The dispatch entry keeps its current input contract and result shape (`null`,
  or a dispatched count with an optional error), and stays injected into the
  webhook wiring from the server module. No route, authentication, ack, status,
  header or header set changes.
- The event kinds become note, CI and change handlers, and the change kind
  becomes action handlers for reopen, close, merge, open and update. An unknown
  action returns null, as today.
- The dispatcher builds each handler's context from the shared inputs and passes
  only what that handler reads. The note handler gets the previous-note reader,
  operator identity check, label writer, lane adoption and label-wake gate. The
  CI handler gets the merge request and pipeline readers and the failure cap.
  The merge handler gets label clearing, lane issue close, split message inputs,
  session wipe and janitor sweep hooks. Open and update get identity mapping,
  the label-wake gate, the settled-label reader and state messages.
- The subscription-line enrichment and project fallback stay in one shared
  dispatch closure that every event handler calls. Event handlers do not
  reimplement that closure.
- Branch ordering and guards stay as they are: merge clears terminal labels and
  closes a task's lane issue above the runtime guard, so a relay with no Rig
  still records a merge; a person's note clears an open question before
  dispatch; a GitHub label update reads the settled label set; an own working
  state skips only for a machine actor.
- State keeps its lifetime. The GitHub failure cap set and the janitor sweep
  key stay process-lifetime module sets that the wiring passes in and every
  handler instance shares, including one handler per hosted connection; only
  the label-wake gate is created once per handler instance, shared across
  deliveries and by the note, open and update handlers. The server still
  exports `resetJanitorSweeps`, which the unchanged webhook suite imports to
  reset the sweep set.
- Rules that already have a home stay there: role resolution, label predicates,
  the pure pipeline wake decision, lane label mapping and the identity catalog.
  Dispatch modules import them and do not restate them.
- Dispatch modules do not import the server module at runtime; the server wires
  them, the same one-way rule as the route groups. The runtime-import test that
  guards the route groups covers the new modules, checking both the same
  directory (`./server.ts`) and a subdirectory (`../server.ts`). Any module the
  server reaches is on the image copy list that the Dockerfile test walks.

## Migration order

Each step ships with the full suite green and no behavior delta.

1. Pin the behavior: keep the existing webhook suite unchanged and add direct
   characterization cases for the decision tables that have no seam yet.
2. Move the CI event branch and its failure cap into its own handler with direct
   tests, then delete the branch from the dispatch body.
3. Move the note branch, including operator and bot gates, previous-note lookup
   and GitHub lane adoption, with direct tests, then delete it.
4. Move the change actions one at a time in this order: reopen, close, open,
   update, merge (the largest last), each with the suite green before the next.
5. Shrink the shared context to the common inputs and per-kind slices, move the
   six helper functions beside the handler that uses each, and update any
   table or doc that names a new home.

## Risks

- Log lines, wake reasons and messages are contracts for operators, reports and
  tests. Keep exact wording and order, including the subscription line prepended
  before dispatch and the state-tailored message on label updates. Each step
  compares log output and dispatch calls in tests.
- The failure cap set and janitor sweep set hold state for the process, and the
  label-wake gate holds state for one handler instance. Rebuilding the cap or
  sweep set per handler instance would re-arm a cap or a sweep, and the HTTP
  suite would not catch it because its tests use the module set; a direct case
  must show two handler instances sharing one cap set. Rebuilding the gate
  inside a handler call would re-arm the coalesce window; a shared instance must
  serve two deliveries and the note handler's lane adoption.
- A branch's guard order is behavior. Merge label clearing above the runtime
  guard, note question clearing before dispatch, and the GitHub per-label
  settled read all decide whether a side effect or an error answer happens.
- Moving a handler that returns `null` versus `{ dispatched: 0 }` versus
  `missingRuntime()` changes the webhook stage's error response. Keep the exact
  return at each branch.
- The webhook suite exercises behavior through HTTP. A move that adds a second
  dispatch path beside the old one leaves the old path untested; delete each old
  branch in the same step that moves it.

## Testing Decisions

- The existing webhook HTTP suite is the characterization suite and stays
  unchanged through every step. It is the proof that request parsing, ack order,
  failure answers and dispatch effects still agree.
- After each kind moves, test its handler directly at the dispatcher seam with
  injected context fakes, covering the decisions that were only observable
  through HTTP: note operator request versus bot drop, previous-author role
  resolution and GitHub lane adoption; CI wake decision, failure cap (including
  two handler instances sharing one cap set), and the missing merge request,
  token or runtime returns; change reopen, close, open, update and merge
  including GitHub per-label coalescing, the own-working-state skip for a
  machine actor, human question answers, merge label clearing with a failing
  write, lane issue close, the janitor sweep and split wakes.
- Pure decisions keep their existing seams: the pipeline wake decision, role
  resolution, label predicates and identity catalog get no new fixture.
- Prior art: the route-group tests beside their handlers, and the existing
  dispatch tests with injected dependencies.
- No existing assertion is weakened or deleted. An assertion that has to change
  is a behavior delta and stops the step.

## Out of Scope

- The webhook transaction, authentication and ack stages, the route groups,
  stored connection hooks, hosted App and tenant lifecycle, and the outer router.
- The dispatch mechanisms in [relay/dispatch.ts](../../../relay/dispatch.ts)
  (create, prompt, resume, retry, silence detection), session lifecycle and
  prompt assembly.
- Any change to HTTP status, headers or bodies, log wording, wake reasons or
  messages, label writes, role selection, or who wakes.
- Public package API, CLI flags, config keys and persisted formats; new
  dependencies, lockfile changes or layer hash refreshes.
- Splitting the console or the GitLab client.

## Further Notes

Rejected alternative: extract local helper functions inside the same dispatch
function. The 20-field context and the three event kinds would still be reviewed
together, and the helper bodies would still sit beside unrelated branches.

Rejected alternative: split the dispatch by forge. Both forges already normalize
into one event shape, so per-forge handlers would duplicate the action rules and
put the same change back in two places.

Constraints from outside the repository: none. The Dockerfile copy list is
already walked by a unit test, so a new module the server reaches fails the build
until it is copied.
