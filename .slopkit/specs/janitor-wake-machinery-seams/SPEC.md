---
mr_iid: 243
---
# Give each relay wake mechanism its own module

## Problem Statement

The relay's [dispatch module](../../../relay/dispatch.ts) wakes a role session and then
watches it. It also holds six mechanisms that change for unrelated reasons: session identity
and naming, prompt and MR-context assembly, the create-time environment a session receives,
the silent-wake detector with its failure notes, the session lifecycle (create, join, resume,
recover, wipe), and the operator start.

The file is 1,820 lines with 27 export statements. It carries 55 commits in the ninety days to
2026-11-20, second only to the HTTP module's 82, and three importers: the webhook server, the
operator API, and the tests. [docs/checks.md](../../../docs/checks.md) already records two of
its private functions as the one home for decisions the document says must not be copied (the
four MR prompt lines, and a mention wake's create-or-prompt flow). So the map that tells a
reader where a rule lives points at a file where every other wake rule also lives.

Three costs follow, and each has a recent owner:

- A wake fix is reviewed beside session creation. The silence window, its two-read verdict, its
  once-only re-dispatch and its failure note sit in the same file as the steward's and
  operator's create paths, the resume and create-recovery ladders, and the wipe. A reviewer of
  the silence rule holds 470 unrelated lines in view, and a change to it can conflict textually
  with a change to creation.
- State hides among pure functions. The detector's at-most-one-note registry and the relay's
  shared Flue read pool are module-lifetime state declared inside a file of pure helpers (the
  failure-key set and the `pg` pool). Their scope and lifetime are a decision nobody wrote next
  to them.
- A second create-time env was written without anyone noticing. The relay forwards a session's
  `GITLAB_TOKEN`, `GITLAB_HOST` and `KIT_MEMORY_GROUP` from its own `roleSessionEnv`, while
  [role-env.ts](../../../src/runtime/role-env.ts) is the home docs/checks.md names for exactly
  that rule. The two disagree about the empty case: one returns nothing without a token, the
  other still returns the memory group. That is how a rule which "has one home" grows a second
  one.

## Solution

The dispatch module stays the relay's entry point and keeps the decision it alone can make:
whether a wake is created, prompted, triggered or skipped. Each mechanism it currently also
implements moves to a module whose name says what changes there, with the tests that name that
behaviour beside it. A maintainer changing the silence rule reads one module. A maintainer
changing what a prompt tells an agent reads another. A runtime API change touches the lifecycle
module only.

No wake behaves differently. Same prompts, same notes, same markers, same retry timings, same
log lines, same exports, same call sites.

## Delivery shape

- Size: large
- Shape: epic+tasks
- Rationale: five seams in one 1,820-line module, each with 100 to 470 lines and its own tests.
  Every extraction is reviewable alone, but the whole is more than one review.

## User Stories

1. As the maintainer changing the silent-wake rule, I want the detector, its window, its
   once-only re-dispatch and its two registries in one module, so I can read and test the rule
   without session creation in the same file.
2. As the maintainer of session lifecycle, I want create, join, resume, create-recovery and wipe
   in one module, so a change to the runtime API is one edit and one test move.
3. As the maintainer changing what a wake tells an agent, I want prompt and MR-context assembly
   in one module, so a wording change cannot collide with a lifecycle change.
4. As a reviewer, I want a diff to name the mechanism it changes, so I can tell whether the
   silence timing, the ack, or a prompt moved.
5. As the maintainer of session identity, I want names and create-time env to live with the
   runtime modules that already own those rules, so a second copy is not the shortest path.

## Implementation Decisions

Modules to build, named for their responsibility rather than their caller:

- A wake-silence module owning the window and poll constants, the once-only re-dispatch, the
  silence verdict, the failure note and its at-most-once registry, the ❌ marker for a wake
  nothing delivered, and the shared stream-read pool.
- A session-lifecycle module owning create-or-join, the steward and operator create paths, the
  role create path, resume-if-parked, the create-recovery ladder, and the wipe of one MR's
  sessions.
- A prompts module owning the MR and note context lines and the mention prompts.
- The operator start keeps its current home and keeps delegating to the start CLI.
- The trigger, the preflight decision, and the create/prompt/trigger/skip choice stay in the
  dispatch module, which becomes composition.

Identity and env move to existing homes. The session-name derivation joins the runtime module
that already parses and writes the name shape. The create-time env joins the module
docs/checks.md names, and the relay's second implementation is deleted rather than relocated,
keeping its empty-case answer exactly.

The injected contract stays. The dispatch dependency object keeps its name and fields, including
the injected clock, sleep, create-ready timeouts, transcripts reader and marker cast. Each new
module takes only the fields it reads, as an explicit options object, so a test can drive it
without building the whole dependency set.

Address moves in one pass. Every import site is updated in the same change, with a temporary
re-export from the dispatch module only if an extraction cannot finish its call sites in one
review. That re-export is removed by the next extraction, not left behind.

Behaviour is the constants. The silence window, the poll interval, the trigger retry budget and
backoff, the create-ready timeout and interval, and every log line's shape move byte-identical.
A log prefix may gain the module's name only if the plan lists it as a declared delta.

## Testing Decisions

- The existing dispatch test file is the harness and splits with the code: each new module takes
  the `describe` blocks that name its behaviour, and no assertion is weakened or deleted to make
  a move pass.
- Tests drive a module through the seam the module already exposes (its options object or the
  dispatch deps), not through a new fake. The webhook-level test stays where it is and keeps
  covering the composed path.
- The at-most-one failure note per wake, and the single re-dispatch of a silent wake, are the
  two behaviours that must stay pinned by a test naming the wake discriminator. They move with
  the silence module.
- The identity and env moves are covered by the runtime modules' existing tests, plus one case
  that pins the relay's empty-case answer, so "no token" cannot become "memory group only"
  silently.

## Out of Scope

- No behaviour change: no new wake, route, prompt, note, marker, log field, retry timing or
  marker cast. Nothing a GitLab user or an agent sees changes.
- The relay's HTTP module and its routes are a separate plan
  ([relay-handler-seams](../relay-handler-seams/SPEC.md)) and are being edited concurrently.
  This spec does not touch request handling or ack order.
- The daily roles' find, prune, prompt-or-create is a different algorithm with different retry
  and exit-code rules. It is not folded into the lifecycle module here.
- No new configuration key, environment variable, or exported name, and nothing moves out of
  this package. The dispatch module's exports stay importable from their current address.
- No change to who may wake what, to the preflight decision, or to the round-budget rules.

## Further Notes

One big move was rejected. Splitting the file in a single change cannot be reviewed with three
importers and 2,447 lines of tests, and a half-finished attempt leaves two homes for the silence
rule, which is the failure this spec exists to remove.

Order of work. The silence module first: it takes the work item, the transcripts reader and the
clock as inputs and touches no GitLab call. Lifecycle second, prompts third, then the identity
and env moves that delete the second copy. Each step ships alone.

Concurrent edits are the risk. This file is touched by nearly every relay change, so the epic
should land in short increments. A long-lived branch collides with the default branch, and a
whole-file move that also renames something is the slowest possible version.
