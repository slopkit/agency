---
title: A pushed branch is waited for before the merge request is created
status: "status::draft"
kind: task
spec: steward-a-branch-the-api-cannot-see-yet
source_mr_iid: 473
mr_iid: 473
---
# A pushed branch is waited for before the merge request is created

**Outcome:** `test-integration-main` waits for GitLab to report the branch it just pushed before
creating the merge request, so a lagging branch cache costs seconds of wait instead of a red
`main` pipeline, and a branch that really is missing still fails the job with what GitLab last
answered.
**Spec:** `.slopkit/specs/steward-a-branch-the-api-cannot-see-yet/SPEC.md`, items 1–3.

## Problem and evidence

`test-integration-main` failed in step `[6]` on eight `main` pipelines since 2026-12-19 with
`POST /merge_requests → 400 {"message":{"source_branch":["does not exist"]}}` immediately after the
job's own `git push` of that branch returned success. Pipeline `24974` today, job `137513`: the
push succeeded, the job retried the create from `09:14:34` to `09:14:45` and gave up at
`09:14:49`, and the push event for `spec/demo` appeared at `09:14:55` — 5.5 seconds later — with the
branch present. The other five recent failures show the same shape, 5.5 to 24 seconds behind the
job's give-up. The job spent 1729 seconds on the eight red runs and `report-default-branch.ts`
printed `last-red=24612 test-integration-main`.

The retry in `tests/workflow.integration.ts` (`createMergeRequestWhenBranchIsVisible`) retries only
that 400, up to five POST attempts with a fixed two-second sleep, as a comment there records from a
2026-12-04 sighting. A fixed retry of a side-effecting create both gives up inside GitLab's real
lag window and re-POSTs when the answer does not say whether the branch exists. The harness already
has a bounded poll with elapsed logging (`pollUntil` in `src/integration/workflow-wait.ts`, wrapped
by `waitFor` in the integration test) used for every other wait in the same job.

## In scope

- After the step pushes `spec/demo`, it asks GitLab whether the branch exists with a read-only
  branch lookup and waits, inside its existing `AGENT_WAIT_MS`/`AGENT_POLL_MS` stage budget, until
  the lookup answers present.
- A not-found answer keeps waiting on the standard poll interval. Any other answer (a non-not-found
  API error) fails the job at once naming that answer.
- When the deadline passes without the branch, the job fails naming the branch, the project and
  the last lookup answer.
- Each wait tick prints one line with elapsed seconds in the shape of the harness's other waits;
  when the branch appears the step prints one line with the total time waited.
- The merge request create runs once after the branch is reported present, with the same payload,
  labels and body as today, and is not retried: a 400 there fails the job with that answer.

## Out of scope

- The other `test-integration-main` failures (900-second role-session waits, the session-turns
  probe failure, the push-webhook description timeout).
- GitLab's branch cache and the `noexec` Git data folder prerequisite.
- The relay's and the agency's own merge request creation, the child project, the scaffolded
  template, label handling and the relay webhook.
- Other merge request creates later in the workflow, which run against branches opened through
  the API or long after the push.

## Risks and unknowns

**Classifying the lookup answer.** The branch lookup can answer not-found (404) or another API
error (403, 500, a malformed body). The rule must treat only not-found as "keep waiting" and let
every other answer end the wait immediately. The existing poll's transient-error handling retries
5xx and network errors until the deadline, which would violate "any other API error fails at
once". Check: a unit case for 403 and 500 has the wait fail on that answer without advancing the
clock to the deadline. Fallback: surface the non-404 answer as a non-retried finding.

**Reading the answer.** `apiJson` throws on non-2xx, so a not-found branch arrives as an error
whose status and body must be read without losing the distinction from a 500 or a connection
failure. Check: unit cases feed the 404 answer the live calls returned (`404 Branch Not Found`)
and a 500/403 answer through the same rule and expect different verdicts.

**Branch names contain a slash (`spec/demo`).** A lookup path that does not encode it as one path
segment answers 404 for a branch that exists, so the wait would always time out. Check: the
request the step makes targets `/repository/branches/spec%2Fdemo`, and the integration job log for
step `[6]` shows a present answer for `spec/demo`. Fallback: percent-encode the branch name at the
lookup boundary.

**Budget vs job timeout.** Fifteen minutes of wait on a branch that never appears must not be
mistaken for a hung job: the wait prints elapsed seconds every tick and its failure line names the
branch, the project and the last answer, so a reader can tell the deadline from a hang.

## Dependencies

None.

## Approach

Split the decision from the I/O, as the harness's other waits do. A pure rule beside the existing
wait predicates in `src/integration/workflow-wait.ts` takes one branch-lookup outcome (present,
not found, or another error), the elapsed time and the deadline, with the clock injected, and
answers wait, present, or fail with the message to print. The live step feeds it from the read-only
branch lookup and polls it through the harness's existing `pollUntil`/`waitFor` with the stage
budget (`AGENT_WAIT_MS`) and poll interval (`AGENT_POLL_MS`) it already uses; on present it calls
merge request creation once. The old POST retry loop goes away.

Rejected: retrying the merge request POST longer or with backoff (as Renovate did): the create is
side-effecting, the answer does not say what is missing, and a second retry budget for the same
eventual-consistency window is how the five-attempt loop got too short. Also rejected: a new
configuration key for the wait (the existing stage budget already covers the observed 5.5–24 s lag
by a wide margin).

## Acceptance criteria

- Given a freshly pushed branch whose lookup answers not-found for several ticks and then present,
  when step `[6]` runs, then it polls on the harness's poll interval, prints the elapsed seconds per
  tick and one total-waited line when the branch appears, and creates the merge request exactly
  once with the unchanged payload, labels and body.
- Given the branch lookup answers any API error other than not-found (for example 403 or 500),
  when the step polls, then the job fails at once with that answer, without waiting out the
  deadline.
- Given the branch never becomes visible before the stage deadline, when the deadline passes, then
  the job fails naming the branch, the project and the last lookup answer.
- Given the branch was reported present and the merge request create still answers
  `400 {"message":{"source_branch":["does not exist"]}}`, when the create runs, then the job fails
  with that answer and does not attempt the create again.
- Everything else in step `[6]` keeps its current behaviour: same project, labels, spec scaffold,
  branch name and merge request body.

## Proof

- Unit tests in `src/integration/workflow-wait.test.ts` (run with `npx vitest run
  src/integration/workflow-wait.test.ts`) cover the decision rule with an injected clock: 404 keeps
  waiting, present ends the wait, a 403/500 fails immediately, and the deadline fails with the
  branch, project and last answer in the message.
- `npm run check:types` and `npm run check:lint` pass.
- The live wait is proven only by the integration job against real GitLab (a fake cache would test
  the fake): on the next `main` push, `test-integration-main` step `[6]` completes, its log shows
  the tick lines and total wait, and no merge-request create retry appears. The branch lookup
  request path shows `spec%2Fdemo` encoded.

## Open decisions

None.
