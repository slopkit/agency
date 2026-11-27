---
title: A preview that never serves must not report success
kind: spec
mr_iid: 265
---
# A preview that never serves must not report success

## Problem Statement

A merge request's review environment can answer `503 no available server` for days while every
signal an agent can read says it is fine. The review deploy job is green because the push
component applied the manifest. GitLab lists the environment as available because the deploy job
succeeded. Only the integration job sees the truth, after fifty polls of a 503, and it reports it
as a red suite on the branch.

That verdict costs an agent a session. On `slopkit/agency!257` the developer resolved conflicts,
measured 2005 tests green, then spent two notes proving the failure was not its code: it started
the relay from the same tree and got `200 ok local-boot`, compared the branch tree against a
neighbour's, and pointed out that `!254`'s environment did reach its relay and failed on a test
rather than on readiness. Then it asked a person for cluster access, because it had no
`kubectl` and no way to run the manual `stop_review` job.

Measured on 2026-11-27 at 02:06 UTC, from the runner that reviewed this MR:

| preview host | `/health` |
|---|---|
| `kit-relay-rev-plan-a-silent-wake-decided-in-one-module` (`!257`) | `503 no available server` |
| `kit-relay-rev-plan-a-wake-prompt-written-in-one-module` (`!258`) | `503 no available server` |
| `kit-relay-rev-plan-ci-helpers-share-one-gitlab-request` (`!254`) | `200 ok 2e8dd1f5867e…` |
| `kit-relay-rev-wito-fix-mr-integration-tests` | `200 ok 6745bd57589a…` |

Both dead previews were created on 2026-11-24 between 23:17 and 23:21. Each `deploy_review`
reported `deployment.apps/relay configured` and `Image ready: registry…:52997dce…`, and the GitLab
environment for the first shows a successful last deployment. Two of six tasks from the epic that
merged on 11-24 are stuck behind this: `!257` at `status::deploy-approved` since 23:35 with a
`human::question` since 11-26 06:07, and `!258` at `status::in-progress` 50 hours after its last
commit.

Nothing in CI answers the question the developer had to answer by hand: does this preview serve
the commit just deployed? The production deploy does answer it. `deploy` is green only after
[`scripts/wait-relay-ready.sh`](../../../scripts/wait-relay-ready.sh) gets a `/health` answer whose
revision is this pipeline's commit or descends from it, and the job shape is in
[`.gitlab-ci.yml`](../../../.gitlab-ci.yml). The review deploy has no equivalent step, so a
namespace that never produces a ready pod passes as a successful deployment.

## Solution

The review deploy stands only when the preview answers `/health` for the commit it deployed. When
it does not, the job reds with one line that names the preview host and says the branch's code is
not implicated. The job already retries on failure, so a retry re-applies the same manifest into
the same namespace: the re-roll happens inside CI, with no cluster access and no manual job. The
integration job is then red only when the suite actually ran, and the environment list stops
calling a preview available while it answers 503.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one composed step in an existing job, one resource-group line, reuse of the readiness
  decision that already exists for production, and tests along that script's existing seam.

## User Stories

1. As a developer, I want a preview that never serves to red the deploy job that made it, so I stop
   spending a session proving my branch is innocent.
2. As a tester, I want a red integration job to mean the suite ran, so a red merge request means
   code.
3. As the operator, I want the environment list to stop calling a dead preview available, so I can
   trust it when I triage a stalled lane.
4. As a maintainer, I want recovery from a wedged preview to be something CI does by itself or a
   person can do from the environment page, so it never needs `kubectl` on someone's laptop.

## Implementation Decisions

- The proof runs as a step in the review deploy job's own script, after the push component's deploy
  script. It composes that script by `!reference`, the way the production deploy already composes
  the component's `before_script` in
  [`.gitlab-ci.yml`](../../../.gitlab-ci.yml): GitLab replaces a job's `script` rather than merging
  it, so a copy would drift on the next component bump.
- It is not an `after_script`. GitLab documents that a failing `after_script` still exits 0, which
  would make the gate a comment instead of a check.
- It is not a separate check job. A separate job's retry re-checks the same dead namespace without
  re-applying, and the re-apply is the recovery this needs.
- It reuses the readiness decision already written for production, with one deliberate difference:
  a preview serves exactly one commit, so the answer must be exact SHA equality rather than the
  ancestry tolerance production needs, where `main` can move past the pipeline. The existing script
  already carries that mode.
- Budget: three minutes of attempts. A preview needs an image pull and a rollout, production allows
  five. With the job's existing two retries, a wedged preview costs about nine minutes of one
  merge request's pipeline and then stops.
- The failure line names the preview host and the deployed commit, says the branch's code is not
  implicated, and does not guess the cause. The job cannot see the cluster, so an image pull
  failure, a scheduling failure and a half-applied manifest look identical from there.
- The stop job joins the review deploy's resource group. GitLab only runs a stop action from the
  environment page when the stop and deploy jobs share a `resource_group`, and today it does not,
  so the escape hatch the developer needed was not reachable even by a person.
- No new secret, no new CLI, no token, and no change to what the preview is given.

## Testing Decisions

- The readiness script already has a test seam: a stub `curl` that answers from fixture files,
  reached from the script's own test suite. The new cases belong there, not in a new harness. A 503
  stream must exhaust the budget and exit non-zero; a 200 naming the deployed commit must exit 0;
  a 200 naming another commit must exit non-zero in exact mode.
- One pipeline-config test asserts the order inside the review deploy's script (component script,
  then the gate), that the gate is not in `after_script`, and that the stop job names the review
  resource group. This repo already parses `.gitlab-ci.yml` from tests for exactly this kind of
  shape check.
- No test talks to a live cluster. The two dead previews above are the field evidence; the gate's
  decision is proven at the stub seam.

## Out of Scope

- Why the two namespaces wedged. That needs the cluster: pod events, image pull, scheduling. The
  same change that reds honestly is what makes the next answer worth asking for.
- Re-rolling the two previews that are dead today. They belong to open merge requests and will be
  re-applied by the next pipeline on those branches once this lands; a steward run does not push to
  another agent's branch.
- Giving agents `kubectl` or the ability to run manual CI jobs. The gate removes the need for both
  in this case and does not create a new reach into the cluster.
- The guard drift that red three review deploys on 11-26: `deploy_review` failed with
  `empty app.env values … GAWK_PUSH_TOKEN` at 07:35, 07:39 and on the next pipeline, while
  `kit:assert-secrets` was green because that ref is not in its list. It is the same sentence (a
  green job, a red deploy) with a different cause, and it belongs to whoever owns the deploy
  requirements, not here. Recorded in the steward's page for 2026-11-27.
- Production readiness, which is already proven by the wait step before `deploy` is green.
- The push component itself and the previews of enrolled child projects.

## Further Notes

- Rejected: a standalone `deploy_review_ready` job. Cleaner to add, but its retry re-checks a dead
  namespace instead of re-applying, and the re-apply is most of the value.
- Rejected: keeping the gate out of the pipeline and letting the operator re-roll by hand. That is
  today's arrangement, and it ends with a developer waiting two days for a person.
- One thing to verify on the way in. The component may compose its review deploy `script` from more
  than one hidden job. If the reference cannot see it, the fallback is one job-level script that
  runs the component's deploy command and then the gate, never a copy of the component's logic.
  Decide from the component's YAML at planning time.
- After this lands, a preview that is wedged for reasons the apply cannot fix still ends in a red
  job after three attempts. That is the right outcome for an agent: the message says the
  environment is at fault, and the next pipeline on the branch tries again.
