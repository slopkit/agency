---
title: One local-server harness for the Hunt steps
status: "status::draft"
kind: task
spec: janitor-e2e-step-harness
source_mr_iid: 417
mr_iid: 417
---
# The Hunt steps share one local-server harness

**Outcome:** every Hunt step file holds only its Scenario state, route answers
and assertions. The local servers, reply helpers, process runner, fake Rig
session server, fake GitLab server and inherited environment scrub live once
outside the step glob, and every existing Scenario and snapshot still passes
with the same output.
**Spec:** [SPEC.md](../../../specs/janitor-e2e-step-harness/SPEC.md), items 1
to 4.

## Problem and evidence

The seven step files in `e2e/steps` hold 2,498 lines, and the copied machinery
is visible in the code. `pipeline-scope.ts` and `shared-project-skip.ts` each
define `json`, `listen`, `gitlabServer` and a `spawn` runner. `indexer-daily.ts`
and `steward-daily.ts` each define their own `runtimeServer`, differing in
create status and prompt refusal. `relay-read-routes.ts` adds another process
start with a 30 s readiness line, and `indexer-registry.ts` another `listen`,
reply helper and 25 s runner. Five files repeat deletions of inherited forge,
memory and pipeline variables before running a job entry.

A fake contract change reaches only the copies written after it, and a new
Scenario copies a server, reply helper and runner before its first assertion.
The suite is absent from the CI path filter and ignored by `.oxlintrc.json`, so
a drifted copy is seen only when its own Scenario runs.

## In scope

- One shared support module outside the Hunt step glob carrying the helpers
  and fakes the spec names, and every existing step file moved onto it with its
  local copies deleted.
- The one fake Rig session server covers the indexer create Scenario and the
  two steward watch Scenarios, which today differ in create reply, read-back
  status and prompt refusal.
- The process support covers both a job entry that runs to exit and the relay
  server a Scenario starts, waits on and stops.
- Scenario names, Given/When/Then wording, state keys read by assertions,
  assertion messages, features and snapshots stay unchanged.

## Out of scope

- Typecheck or lint coverage for `e2e`, and a separate unit test suite for the
  harness.
- New Scenarios, changed Scenario behavior or changed snapshots.
- Real GitLab or Rig clients, network calls, and changes to timeouts or fake
  contracts beyond parameterising the two existing fake Rig servers.
- Product code, package manifests, lockfiles and `e2e/hunt.toml`.
- The registry Scenario's temporary git repositories and bare remote, and the
  relay router and memory store built in the hosted ownership Scenario.

## Risks and unknowns

- **Hunt loads the module as step definitions.** Hunt loads `steps/**/*.ts`, so
  a module under `e2e/steps` is treated as a step file. Check: the module sits
  outside that tree, the glob is unchanged, and the suite starts with the same
  23 Scenarios across 7 features and no loader error.
- **The two fake Rig servers answer create differently.** The indexer Scenario
  creates a session that reads back as `running`; the steward Scenario's create
  reply says `creating` and its next lookup says `failed` or `idle`. One
  create-status option cannot preserve both unless the create reply and the
  later read-back status are distinct. Check: the indexer create Scenario and
  both steward watch Scenarios pass with every assertion unchanged, including
  the create env, replacement and one-prompt billing refusal checks. Fallback:
  expose the create reply status and the stored status as separate options on
  the one server.
- **The route table or recorded shape loses something a Scenario pins.** Two
  Scenarios use pagination headers, one a non-JSON body, one a 403 with a
  rate-limit header, one a 500 listing error, and assertions read recorded
  requests in the format each Scenario chose. Check: no assertion text changes,
  all five snapshots match, and the pagination, raw body, refusal, listing
  failure and shared-project no-call cases pass. Fallback: each route answer
  carries status, headers and either a JSON or raw body; the server records
  method, path, query and headers and the step maps that record to the string
  or object its assertions already read.
- **The environment scrub misses a variable or removes a Scenario's own.** A
  missed inherited role token or memory-layer setting changes the client path
  or create env; an over-broad list breaks a Scenario that sets a variable.
  Check: run the suite with `RIG_TOKEN_INDEXER`, `RIG_TOKEN_STEWARD`,
  `KIT_MEMORY_BACKEND`, `KIT_MEMORY_LAYER_GROUPS`, `KIT_MEMORY_TIERED_PROJECTS`,
  `GITLAB_GROUP_ACCESS_TOKEN`, `GITLAB_WEBHOOK_TOKEN`, `CI_PIPELINE_ID`,
  `CI_PIPELINE_CREATED_AT`, `KIT_INDEXER_ENFORCED=1` and `GITLAB_HOST` set in
  the shell; every Scenario stays green, the indexer dry run still creates no
  enforced session, and the steward trace still names no secret. Fallback: the
  shared list holds only variables common to the current scrubs; a variable one
  Scenario drops stays with that Scenario.
- **Local fake servers handle tokens and inherit a developer's shell.** Servers
  must bind loopback on an ephemeral port, close in `After`, and never let an
  inherited credential reach a fake request or a trace. Check: the server
  helper binds `127.0.0.1` and closes in `After`; the poisoned-environment run
  above stays green with the steward no-secret assertion passing.
- **The runner fits only one-shot jobs.** The relay Scenario starts a server,
  waits for its readiness line and kills it in `After`; a runner that only
  resolves on process close hangs there. Check: both relay read route Scenarios
  pass with the same 30 s readiness behaviour and leave no orphan process.

## Dependencies

None. No other plan or MR gates this. Root and `e2e/` dependencies are needed
only for the proof.

## Approach

One deep support module outside the step glob: start a local server, write a
reply, read a body, run a process, start the fake Rig server, start the fake
GitLab server, and build a job environment. Step files choose state, route
answers and assertions; they stop choosing how to parse a request, write a
reply, spawn a child or scrub the environment. Rejected: per-area helpers,
which keep the server and runner duplication; a generic mock framework, which
hides the fake contracts the Scenarios pin; and placing the module under
`e2e/steps`.

One process primitive covers both an entry that exits with stdout, stderr and
code and a long-running server that reports readiness on a line and is stopped
in `After`. Timeout and error label stay caller arguments, so today's 15 s, 25 s
and 30 s windows do not change. The fake GitLab route table answers each route
with status, headers and a JSON or raw body, answers 404 on a miss and 500 on a
throwing handler, and records each request; step files map the record to the
shape their existing assertions read. The environment helper removes the shared
inherited list and then applies the Scenario's own values, so overrides win and
Scenario-only deletions stay with the Scenario.

The support module lands beside the current steps first, then one step file
moves at a time with a full suite run after each, the registry step last
because its temporary git repositories and bare remote are Scenario state.

## Acceptance criteria

- Given the migrated step files, when the suite runs every existing Scenario,
  then all 23 Scenarios across 7 features pass, all 5 snapshot files match, and
  Scenario names, step wording, state keys read by assertions and assertion
  messages are unchanged.
- Given a new step file that needs a local server, a reply, a body read, a job
  entry run and a fake forge or runtime answer, then it gets them from the
  shared support and defines no local server, reply, runner or scrub helper.
- Given a Scenario opens a harness server, when it ends, then the server is
  closed; every request records method, path, query and headers; and every
  server binds loopback on an ephemeral port.
- Given a configured fake GitLab route, when a request matches its method and
  path pattern, then the route's status, headers and JSON or raw body are
  answered; a miss answers 404; a throwing handler answers 500 without hanging;
  and the route helpers cover compare, raw files, group and project listings
  and account membership.
- Given a reply is JSON, raw text or empty 204, when a client calls it, then
  the JSON reply carries the JSON content type and byte length, raw carries its
  exact body, 204 carries no body, and the body reader returns parsed JSON or
  an empty object for an empty body.
- Given a job entry exits, when the runner finishes, then it returns captured
  stdout, stderr and exit code with stdin ignored; given a job that outlives
  the caller's timeout, then the child is killed and the error names the
  timeout, the label and captured stderr.
- Given the fake Rig session server receives list, lookup by name, create,
  delete or prompt requests, then it answers as today and records creates,
  deletes and prompts; the create reply and later read-back status are options;
  a prompt to a failed session answers 409; a configured refusal answers its
  status and body and deletes no session for a billing refusal; and the indexer
  create and both steward watch Scenarios run on it.
- Given inherited forge, memory-backend, role child-token or pipeline variables,
  when a Scenario builds a job environment, then the shared scrub removes them
  before applying the Scenario's values, a Scenario override wins, and a
  Scenario-only deletion still applies.
- Given Hunt's configured step glob, when the suite starts, then the support
  module is not loaded as step definitions and the glob is unchanged; root and
  `e2e/` manifests and lockfiles are unchanged and no dependency is added.

## Proof

- Baseline before the move: `npm ci` at the root and in `e2e/`, then `hunt run`
  from `e2e/`. Record the green counts, 23 Scenarios across 7 features and 5
  snapshots.
- After each step-file move the same full `hunt run` is green. At the end the
  counts match the baseline, `git diff --exit-code e2e/features` is empty, and a
  `grep` over `e2e/steps` finds no local `createServer`, `spawn`, JSON reply or
  environment-scrub helper definitions.
- A second `hunt run` with the poisoned shell variables above is green,
  including the indexer dry-run and steward no-secret assertions.
- `npm run check:types`, `npm run lint` and `npm test` in `devenv shell` match
  the spec baseline: types and lint 0/0; 250 test files and 3227 tests, with
  the known timeout flake under parallel load.
- A diff check shows `package.json`, `package-lock.json`, `e2e/package.json`,
  `e2e/package-lock.json` and `e2e/hunt.toml` unchanged.

## Open decisions

None. The spec fixes the module boundary, the parameterisation and the migration
order; helper names and signatures belong to the developer.
