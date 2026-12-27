---
title: One local-server harness for the Hunt steps
kind: spec
mr_iid: 417
---
# One local-server harness for the Hunt steps

Survey finding, 2026-12-27, on main `20939954`.

## Problem Statement

The Hunt suite in [e2e/steps](../../../e2e/steps) has grown to seven step files and 2,498 lines, and most of it is copied machinery rather than Scenario logic. Six files define their own copy of the local HTTP server helper; five repeat the same JSON reply helper; six repeat the child-process runner with its spawn, 15–25 s timeout and SIGKILL; two carry separate fake Rig runtime session servers that answer the same session routes with different create status and prompt refusal; and five repeat the block that removes inherited forge, memory and pipeline variables before a job entry runs.

Every new Scenario pays that copy again: the steps for the pipeline scope line and for the shared-project listing rule each added a local server and a CLI runner before the first assertion. A change to a fake contract — a new Rig route, a changed GitLab answer, another timeout — reaches the copies made after it and misses the rest. The suite is also outside the package's lint and typecheck, so a drifted copy is found only when its own Scenario runs.

## Solution

The Hunt steps share one small harness of local servers, CLI runs and fake forge and runtime answers, and each step file keeps only its Scenario state, its route answers and its assertions. The existing Stories and snapshots stay byte-identical.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: one shared support module and the step files that consume it; no product change and no new dependency.

## User Stories

1. As whoever adds the next Hunt Scenario, I want the local server, JSON reply, CLI runner and environment scrub shared, so a new step file holds Scenario state, route answers and assertions instead of copied helpers.
2. As a maintainer of the CLI's external contracts, I want one fake Rig session server and one request-recording server helper, so a contract change is made once and every Scenario exercises it.
3. As the tester, I want the suite to run the same Scenarios with the same snapshots after the extraction, so the observable behavior the suite proves is unchanged.
4. As a reviewer, I want no new package, no change to the Hunt step glob, and the shared support module outside that glob, so Hunt still loads only step definitions.

## Implementation Decisions

- One support module in the e2e tree carries: the local HTTP server helper (loopback, free port, recorded request method, path, query and headers, closed in `After`), JSON, raw and empty-204 reply helpers, the request body reader, the CLI runner, the fake Rig runtime session server, and a fake GitLab server.
- The CLI runner runs a job entry or script from this checkout under `node --experimental-strip-types` with stdin ignored, captures stdout, stderr and exit code, and kills the child on timeout. The timeout and the label in the timeout error are arguments.
- The fake Rig runtime session server covers the routes the suite uses: list sessions, lookup by name, create, delete and the session prompt. Its create status and its prompt refusal are parameters, and it records creates, deletes and prompts as today. The failed-create and billing-refusal Scenarios of the steward watch and the indexer create Scenario become options on the same server.
- The fake GitLab server takes a route table keyed by method and path pattern, with per-route answers and recorded requests, rather than owning one generic answer. Small route helpers for repository compare, repository files, group and project listings and account membership sit beside it. Step files keep choosing the answers; they stop choosing how to parse a request and write a reply.
- The environment scrub is one helper: it removes the forge, memory-backend, role child-token and pipeline variables a Scenario must not inherit, then merges the Scenario's own variables. The shared list lives once; a variable that only one Scenario must drop stays with that Scenario.
- The support module sits outside the Hunt step glob, so Hunt does not load it as step definitions.
- Migration order: land the support module beside the current steps; move one step file per change, deleting its local copies and running the full suite after each, smallest first (pipeline scope, shared-project skip, indexer daily, steward daily, hosted ownership, relay read routes, indexer registry); then delete anything the support module no longer needs.
- Scenario names, Given/When/Then wording, state keys read by assertions, snapshots and assertion messages stay exactly as they are. Only the local helper definitions move.
- No new runtime dependency: the harness uses Node built-ins only, and the suite's package manifests and lockfiles do not move.

## Testing Decisions

- The Hunt suite is the seam: `hunt run` from e2e/ after installing the root and e2e dependencies proves the change. Every existing Scenario and snapshot passes with the same counts as before the extraction; no Scenario assertion is rewritten to fit the harness.
- The migration is observed one step file at a time so a red run names the Scenario that changed.
- No separate unit test suite is added for the harness: its fake servers are exercised by the Scenarios that already pin their observable effects — create statuses, prompt refusals, 403/404 pages and recorded requests.

## Out of Scope

- Bringing e2e under the package's type check or lint. The suite runs under Hunt's node runtime and the package's ignore list; enrolling it is a separate decision with its own cleanup.
- New Scenarios, or changes to existing Scenario behavior, wording or screenshots.
- A real GitLab or Rig client in the suite: the servers stay local and answer the contracts the suite pins.
- The temporary git repositories and bare wiki remote the registry step builds; those are Scenario state and stay with that Scenario.

## Further Notes

Risks: Hunt discovers steps by glob, so the support module must live outside it; moving a step file must copy its Scenario registrations untouched; the two fake Rig servers differ today (create status and prompt refusal) and must be parameterized without changing either Scenario's assertions; the registry step holds the most bespoke setup and moves last.

Proof for the work: `hunt run` in e2e/ green with every Scenario and snapshot matching, plus `npm run check:types`, `npm run lint` and `npm test` in `devenv shell` unchanged, since the package's checks do not see e2e today. Baseline on `20939954`: types and lint 0/0; 250 test files / 3227 tests, with a pre-existing timeout flake under parallel load (the retype test passes alone in under a second; one full run showed six timeouts and the next one).
