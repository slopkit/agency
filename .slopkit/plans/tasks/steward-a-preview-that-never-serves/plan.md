---
title: A preview that never serves must not report success
status: "status::draft"
kind: task
mr_iid: 265
---

# A preview deploy that never serves fails its own job

**Outcome:** the review deploy job succeeds only when the preview it just deployed answers
`/health` for the commit that pipeline deployed. When it does not, the job reds after a bounded
wait with one line naming the preview host and the deployed commit and saying the branch's code is
not implicated. GitLab then records no successful deployment for that environment, and a person can
stop a wedged preview from the environment page.

**Spec:** `.slopkit/specs/steward-a-preview-that-never-serves/SPEC.md`, Solution, Implementation
Decisions, Testing Decisions.

## Problem and evidence

A review environment's green deploy says the manifest was applied, not that anything serves. Measured
at 2026-11-27 02:06 UTC,
`kit-relay-rev-plan-a-silent-wake-decided-in-one-module` (`!257`) and
`kit-relay-rev-plan-a-wake-prompt-written-in-one-module` (`!258`) both answered
`503 no available server`, while two neighbouring previews answered `200 ok <sha>`. Each
`deploy_review` reported `deployment.apps/relay configured` and `Image ready`, and `!257`'s
environment shows a successful last deployment.

The only honest signal sits in the integration job, which polls that 503 fifty times and then reds
without running the suite (`!257`, pipeline `18571`, job `92148`). The cost was a session: the
developer of `!257` restarted the relay from the same tree and diffed branch trees against a
neighbour's to show the failure was not its code, then ended with a human question, because it had
no `kubectl` and could not reach the manual stop job.

The readiness decision already exists in
[`scripts/wait-relay-ready.sh`](../../../scripts/wait-relay-ready.sh) and runs only in the
integration job and on `main`. The MR deploy job in
[`.gitlab-ci.yml`](../../../.gitlab-ci.yml) takes the push component's review jobs without
extending the readiness one, so nothing between "manifest applied" and "suite starts" asks whether
this commit answers.

## In scope

- The review deploy job's own success depends on the preview answering `/health` with the commit
  that job deployed. No answer, or an answer naming another commit, is a failed deploy.
- The wait is bounded (three minutes of attempts, per the spec), so a wedged preview costs the
  merge request a few minutes and then stops.
- The deploy step is composed from the push component, not copied, so a component bump cannot leave
  a stale copy behind.
- The check lives in the job's `script`. A failing `after_script` exits 0, which would make it a
  comment rather than a gate.
- On failure the job's log names the preview host and the deployed commit, and says the branch's
  code is not implicated. It does not name a cause.
- The existing retry re-runs the apply and then the check, so a namespace that a re-apply can fix
  recovers inside CI with no cluster access and no manual job.
- The stop job shares the review deploy's resource group, so the environment page's stop action is
  reachable.

## Out of scope

- Why those two namespaces never produced a ready pod. That needs pod events and image pull records.
- Re-rolling the previews that are dead today; the next pipeline on each branch does that.
- Giving agents `kubectl` or the ability to run manual CI jobs.
- The `GAWK_PUSH_TOKEN` guard drift that red three review deploys on 11-26. Different cause,
  different owner.
- Production readiness (the included `wait` job and `test-integration-main` already prove it), the
  push component itself, and child projects' previews.
- A standalone ready job, or wiring the component's unused `.push:review-wait`. A retry there
  re-checks a dead namespace instead of re-applying, and a rollout says nothing about `/health`.

## Risks and unknowns

- **The composition may not resolve.** `script:` is replaced, not merged, so the job must reference
  the component's script; the spec read that script as one block on `.push:review`. If a component
  bump moves it, the pipeline fails at config validation on every MR rather than skipping the gate
  quietly. The config test can only check the shape, not GitLab's resolution. Fallback is the
  spec's: a job-level step that runs the component's deploy command and then the gate, never a copy
  of its logic. The check that settles it is the first pipeline on this branch creating, with
  `deploy_review`'s log showing the push step's output before the readiness line.
- **The three-minute bound needs a bounded read.** The readiness loop's retry arithmetic covers the
  spacing, not a read that never returns. An ingress that accepts a connection and never answers
  would hold the job to its timeout instead. Check: an overrun shows a missing attempt line for
  minutes rather than a burst of attempt lines. Fallback: bound the per-attempt read, or accept the
  job timeout as the worst case and stop calling the wait bounded.
- **Exactness depends on the gate running in the deploy job.** The preview stamps its revision from
  that job's own `CI_COMMIT_SHA` (`RELAY_GIT_COMMIT` in `deploy.nix`), so equality against the same
  variable is exact by construction, including on merge-result pipelines. Moving the check to
  another job would bring back the source-head versus merge-commit difference production tolerates
  with ancestry. Check: the green log's readiness line names the same SHA the push step reported as
  the deployed image revision.
- **A healthy but slow preview now reds a pipeline that used to go green.** A cold node or a slow
  image pull can exceed three minutes while the integration job's five-minute wait would have
  absorbed it. Check: the attempt lines and the retry count in the log say how long was spent and
  how many re-applies ran. Fallback: raise the budget through the existing knob, and print the
  number the job used.
- **Sharing the resource group queues the stop job.** `test-integration` already holds the review
  group, so a person pressing Stop waits behind an in-flight integration run. That is the price of
  the stop action existing, and it is what GitLab requires.

## Dependencies

None. The readiness script, the retry policy, the review resource group, and the app's public
origin variable all exist; this task wires them together. No other plan or MR has to land first.

## Approach

One composed step at the end of the review deploy job. After the component's deploy step, the job
runs the readiness decision the project already uses, in its exact-SHA mode, against the host the
job already names as the preview's public origin and the commit that job deployed. Exact mode never
asks the forge, so the gate needs no token and no new secret, and a pod still serving the previous
commit during a rollout is not accepted.

The failure wording belongs to the gate itself. A `script` stops at the first failing line, so
anything after it never runs, and `after_script` cannot fail the job. The wording is specific to a
preview so the integration job's failure output stays what it is today.

The stop job joins the review deploy's `resource_group`. Without that the environment page offers
no stop action, which is why the person the `!257` developer asked had nothing to click.

The integration job keeps its own wait untouched. It is redundant once the deploy proves the
preview, but it still catches a preview that wedges between the two jobs.

## Acceptance criteria

- A merge request whose preview answers `/health` with the commit the pipeline deployed has a green
  review deploy job, and its log ends with the readiness line naming that commit.
- A merge request whose preview answers `503` for the whole budget has a red review deploy job. Its
  failure line names the preview host and the deployed commit and says the branch's code is not
  implicated; it does not name a cause.
- A preview that answers `200` naming another commit is not green: the job keeps waiting and fails
  at the end of the budget, and the gate reaches that verdict without asking the forge, so it needs
  no token of its own.
- A failed deploy is retried on the same terms as today, and each attempt re-applies the preview
  before checking, so a namespace a re-apply can fix goes green inside CI.
- After a red review deploy, GitLab records no successful deployment for that review environment,
  so the environment list no longer presents the preview as available.
- The stop action offered for a review environment works: the stop job shares the review deploy's
  resource group, and stopping from the environment page needs no `kubectl`.
- The integration job's wait keeps its current behaviour, so a preview that wedges between deploy
  and suite still reds it, and a red integration job now means the suite ran.
- The `main` deploy and its readiness path are unchanged.

## Proof

- `npx vitest run scripts/wait-relay-ready.test.ts` adds the preview cases beside the existing
  strict-mode ones, on the stub-`curl` seam: a `503` stream exhausts the budget and exits non-zero
  with the preview failure line naming the host and the commit; a `200` naming the deployed commit
  exits 0; a `200` naming another commit exits non-zero in exact mode with no forge request logged.
  Every existing assertion stays green.
- One pipeline-config test in the same suite, beside the CI-config checks that already parse
  `.gitlab-ci.yml` (this repo's vitest include covers `scripts/**`, not `tests/**`): the review
  deploy's script is the component's script by reference followed by the gate, the gate is not in
  `after_script`, it asks for exact mode and the three-minute budget, and the stop job names the
  review resource group. The test fails if the reference is swapped for a copy or the order flips.
- `npm test` and `npm run check:types` green on the MR.
- On this branch's own MR pipeline, the review deploy's log is the field check: the push step's
  `Image ready: …` line, then the readiness line for the same commit. On a later pipeline of `!257`
  or `!258`, the job either goes green with that commit or reds with the host-and-commit sentence.
  Either way the preview no longer stands as a successful deployment while it answers 503.

## Open decisions

None.
