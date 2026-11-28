---
title: Research for a preview that never serves
kind: research
retrieved: 2026-11-27
---

# Research: proving a preview serves before calling the deploy done

Everything below was read at the source on 2026-11-27 between 02:06 and 02:20 UTC. Quotes are
verbatim from the page named. Nothing here is from a blog summarising the same fact.

## 1. A deployment that applied is not a deployment that serves

Kubernetes separates the two. A Deployment's `Available` condition is about minimum availability,
and a rollout that stalls is reported as failing to progress rather than as success:

> type: Available with status: "True" means that your Deployment has minimum availability.

> .spec.progressDeadlineSeconds denotes the number of seconds the Deployment controller waits
> before indicating (in the Deployment status) that the Deployment progress has stalled.

Source: <https://kubernetes.io/docs/concepts/workloads/controllers/deployment/>

The tool that carries that distinction is `rollout status`, and it blocks until the rollout ends
rather than returning when the manifest was accepted:

> To see the Deployment rollout status, run `kubectl rollout status deployment/nginx-deployment`
>
> Waiting for rollout to finish: 2 out of 3 new replicas have been updated...
> deployment "nginx-deployment" successfully rolled out

> By default 'rollout status' will watch the status of the latest rollout until it's done.

Sources: <https://kubernetes.io/docs/concepts/workloads/controllers/deployment/>,
<https://kubernetes.io/docs/reference/kubectl/generated/kubectl_rollout/kubectl_rollout_status/>

Kubernetes also documents why "the container started" is not "the app can answer": readiness exists
precisely because a running container may be unable to serve.

> Sometimes, applications are temporarily unable to serve traffic.

> A pod with containers reporting that they are not ready does not receive traffic through
> Kubernetes Services.

Source: <https://kubernetes.io/docs/tasks/configure-pod-container/configure-liveness-readiness-startup-probes/>

Consequence for this repo: the review deploy's green means the manifest was applied. The push
component's own message, `deployment.apps/relay configured` with `Image ready`, is the apply, not
the service. The two dead previews are a rollout that never produced a ready pod while the apply
succeeded.

## 2. A failing `after_script` cannot fail the job

This rules out the cheapest place to put the check. GitLab is explicit:

> Don't affect the job's exit code. If the script section succeeds and the after_script times out
> or fails, the job exits with code 0 (Job Succeeded).

Source: <https://docs.gitlab.com/ci/yaml/>

So a readiness check added as `after_script` would print a failure and leave the job green. It has
to be a step in `script`, or a job of its own whose failure is its exit code.

## 3. GitLab records a deployment when the job succeeds, not when the app answers

> Deployments show up in this list only after a deployment job has created them.

Source: <https://docs.gitlab.com/ci/environments/>

That is why the environment for `!257` reads `available` with a successful last deployment while
the host answers 503. The record is a fact about the job, and readers treat it as a fact about the
app.

## 4. A stop action needs the same resource group as the deploy

> To stop an environment from the Environments view, the stop and deploy jobs must be in the same
> resource_group.

Source: <https://docs.gitlab.com/ci/environments/>

The review deploy sets one and the stop job does not, which is part of why the escape hatch was not
reachable by the person the developer asked.

## 5. Composing a component's script without copying it

The fix needs the component's deploy step and one more step in the same job. GitLab supports the
composition across included files, which this repo already uses for the production deploy's
`before_script`:

> Unlike YAML anchors, you can use !reference tags to reuse configuration from included
> configuration files.

Source: <https://docs.gitlab.com/ci/yaml/yaml_optimization/>

The caveat is in the same page: `script` is replaced, not merged, so a job that adds a step must
reference the component's array rather than restate it.

## 6. Field evidence, measured, not inferred

Four preview hosts polled with `curl -sS -m 12 https://<host>.slopkit.dev/health` on 2026-11-27:

```text
kit-relay-rev-plan-a-silent-wake-decided-in-one-module       503 no available server
kit-relay-rev-plan-a-wake-prompt-written-in-one-module       503 no available server
kit-relay-rev-plan-ci-helpers-share-one-gitlab-request       200 ok 2e8dd1f5867ed20b7278ed4617c7a1e7192aa23f
kit-relay-rev-wito-fix-mr-integration-tests                  200 ok 6745bd57589adfe1af40bba12bd448f7ab348370
```

The integration job for `!257` (pipeline 18571, job 92148) polled the first host fifty times and got
`503 no available server` each time, at two different commits. The developer's note on 11-26 06:16
records the second dead host, the healthy neighbours, and that a local start of the same tree
answers `200 ok local-boot`.

## What this research does not settle

- Why those namespaces never produced a ready pod. The sources above describe the symptom class
  (a rollout that does not become available, a container that never reports ready) and say nothing
  about this cluster. Answering it needs pod events and image pull records.
- Whether three minutes is the right budget for a preview here. Production allows five; the choice
  is a judgement call recorded in the spec, not a documented figure.
