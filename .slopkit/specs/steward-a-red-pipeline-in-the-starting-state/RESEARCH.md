# Sources behind "A red pipeline in the state a task starts in wakes nobody"

Fetched 2026-11-22 from primary sources (official docs and repositories). Each entry says what the
source owns and what it settles here.

## 1. A pipeline event is an edge, fired once, on a status change

GitLab Docs, *Webhook events* — <https://docs.gitlab.com/user/project/integrations/webhook_events/>

> "Pipeline events are triggered when the status of a pipeline changes."

The page's pipeline section lists `object_attributes.status` as the payload field, and the event says
nothing about retrying a delivery that arrived at a consumer which could not act on it. There is no
second delivery for a pipeline that already finished.

Settles: the relay gets exactly one chance per pipeline result. If its rule answers "not now" — here,
because the merge request is still at `status::ready` — the result is gone. Nothing will re-read
pipeline `18221` when the state later becomes relevant.

## 2. Routing belongs to the alert's own labels, with a fallback so nothing is dropped

Prometheus Alertmanager, *Configuration* (source of the published docs) —
<https://raw.githubusercontent.com/prometheus/alertmanager/main/docs/configuration.md>

> "Every alert enters the routing tree at the configured top-level route, which must match all
> alerts (i.e. not have any configured matchers). It then traverses the child nodes. If `continue` is
> set to false, it stops after the first matching child. … If an alert does not match any children of
> a node (no matching child nodes, or none exist), the alert is handled based on the configuration
> parameters of the current node."

The tree is the single authority for "who is told", and the fallback is part of the contract: an
alert that matches nothing still reaches the receiver of the node it stopped at.

Settles: a notification path whose recipient list is maintained separately from the thing it
describes will drop the cases nobody remembered to add. The fix belongs in the same decision that
already answers for the neighbouring cases (`developer`, `janitor`, the docs branch), not in a new
list beside it.

Prometheus Alertmanager, *README* — <https://raw.githubusercontent.com/prometheus/alertmanager/main/README.md>

> "Also you can use this to test the routing by passing it label set of an alert and it prints out all
> receivers the alert would match ordered and separated by `,`. (If you use `--verify.receivers`
> amtool returns error code 1 on mismatch)"
>
> `amtool config routes test --config.file=doc/examples/simple.yml --tree --verify.receivers=team-X-pager service=database owner=team-X`

Settles: the routing decision is expected to be inspectable and testable as a table of inputs to
recipients. That is the shape the wake rule's test should take, with `!244`'s real label set as one
row.

## 3. Level-based over edge-triggered

Kubernetes architecture principles (design proposals archive) —
<https://raw.githubusercontent.com/kubernetes/design-proposals-archive/main/architecture/principles.md>

> "Functionality must be *level-based*, meaning the system must operate correctly given the desired
> state and the current/observed state, regardless of how many intermediate state updates may have
> been missed. Edge-triggered behavior must be just an optimization."

Settles the direction of the fix: the state a merge request is in has to be the input that decides
whether its red pipeline is somebody's problem, not a hand-picked subset of states that happens to
include the ones people remembered. Had the rule been written from the merge request's own current
state, `!244`'s labels could not have produced "nobody".

## What was not asserted

- Why the Nix store was cold on `!244`'s `publish-agents` dry run, and whether the agentix runner's
  cache is recoverable, is outside the sources above and outside this spec. The job's own trace shows
  a `dry-run: build agency-developer` phase entered at `02:21:12` and no further output before it was
  terminated at `04:20:50`; on 2026-11-16 the same job took 87–128 seconds.
- The four green-and-approved documentation merge requests that no documenter note followed remain
  unexplained. One of them (`slopkit/ui!14`) had its pipeline succeed on 2026-10-19, after the
  `status::approved` label was added on 2026-10-12, so the ordering explanation does not cover it,
  and the relay's log for that week is gone with the pod.
