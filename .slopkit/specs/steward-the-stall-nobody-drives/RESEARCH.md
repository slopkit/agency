# Research notes — a stall the night names is driven once

Fetched 2026-11-30 from primary sources (each quote opened in the page itself, not taken from a
search snippet).

## GitLab: an MR can be refused for more than one reason, and one endpoint answers with one

**Merge requests API — `detailed_merge_status`** (<https://docs.gitlab.com/api/merge_requests/>).
The value list names two refusals that are independent:

> `conflict` : Conflicts exist between the source and target branches.
> `ci_must_pass` : A CI/CD pipeline must succeed before merge.

The same page documents the deprecated flag this project reads from a listing:

> `conflicts` boolean: If true, the merge request has conflicts and cannot merge. Dependent on the
> `merge_status` property. Returns false unless `merge_status` is `cannot_be_merged`.

> Note: `merge_status` … Use `detailed_merge_status` instead, which accounts for all potential
> statuses.

And the merge endpoint's own refusal:

> `405` Method Not Allowed — The merge request cannot merge

with the error body used on a conflict:

> Merge request is not mergeable … The merge request has conflicts

Read together: a single reason token can never describe an MR that is both conflicted and red, the
listing's `conflicts` flag proves nothing when it is false, and `detailed_merge_status` is the field
GitLab points a caller at. Tonight's `!246` is exactly this case: `detailed_merge_status: "conflict"`,
`has_conflicts: true`, head pipeline `failed`, and the report printed `pipeline`.

**Resource label events API** (<https://docs.gitlab.com/api/resource_label_events/>): each event
carries `action` (`"add"` / `"remove"`) and the label, which is what makes "the newest add of the
status label" a stable waiting period rather than a moving age.

## Temporal: one bounded attempt, then a person

**Fixed count of retries** (<https://docs.temporal.io/design-patterns/fixed-count-retries>):

> After 3 total attempts (1 initial + 2 retries), Temporal delivers an ActivityError to the
> Workflow. The Workflow catches the error and handles it — logging, compensating, or escalating —
> rather than accumulating further cost.

**Resumable activity** (<https://docs.temporal.io/design-patterns/resumable-activity>):

> Park the Workflow after retries are exhausted and wait for a human to signal a correction, then
> resume execution from where it left off.

> Parking immediately on the first failure forces operators to intervene for problems that would
> have resolved on their own.

> human correction, not a retry

This is the shape the re-drive ledger already has for lanes and that stalls are missing: a bounded
number of drives, a record of what was tried, and the next night naming the item for a person instead
of driving again. Temporal's own warning is why the count is one and not zero: parking on the first
failure shifts work a machine could do onto a person.

## Google SRE: a signal must be actionable

**Monitoring Distributed Systems** (<https://sre.google/sre-book/monitoring-distributed-systems/>),
on what earns a notification:

> Does this rule detect an otherwise undetected condition that is urgent, actionable, and actively
> or imminently user-visible?

The same chapter records the failure mode of paging on causes rather than on things a person can act
on: "we often missed the problems that actually affected users, because so few of them did". A stall
line that has printed the same merge request for seven nights under a reason that the merge endpoint
would not enforce first is a rule that fires and cannot be acted on — which is the definition of the
noise this rule is meant to exclude.

## What the repository already does, for consistency

- The re-drive decision module documents a key as "one waiting period: the merge request, the role,
  and the newest `add` of the status label the merge request still carries", and the caller passes
  unstarted lanes only ([`stall-redrive.ts`](../../../src/integration/stall-redrive.ts),
  [`report-stalled-merges.ts`](../../../scripts/report-stalled-merges.ts)).
- The relay's re-drive route re-checks the role against the labels before it dispatches, and refuses
  when the labels name another role, so the report must send the role the labels name
  ([`server.ts`](../../../relay/server.ts)).
- The merge gate and the pipeline wake share one function for "who may merge this"
  ([`pipeline-wake.ts`](../../../src/relay/pipeline-wake.ts)), including the docs lane the stalled
  `!246` sits in.
- The stall detector's own comment already says a conflict "outranks `detailedMergeStatus`: when
  GitLab reports the conflict it is why the merge cannot run" — the ranking today applies to the
  listing's boolean, not to the authoritative field.
