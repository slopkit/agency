# Research: a tracker that closes on a set, not on two counts

Read for `.slopkit/specs/steward-a-tracker-that-cannot-close/SPEC.md` on 2026-12-13.
Primary sources only; the host readings are this project's own API against its own instance.

## GitLab: the listing parameters the report reads

From the Merge requests API page, the list endpoint's parameters:

> `state` — string — No — Returns all merge requests (`all`) or just those that are `opened`,
> `closed`, `locked`, or `merged`. Defaults to `all`.

> `merged_after` — datetime — No — Returns merge requests merged on or after the given date and
> time. Expected in ISO 8601 format (`2019-03-15T08:00:00Z`).

> `updated_after` — datetime — No — Returns merge requests updated on or after the given date and
> time. Expected in ISO 8601 format (`2019-03-15T08:00:00Z`).

> `order_by` — string — No — Returns merge requests ordered by `created_at`, `updated_at`,
> `merged_at` (introduced in GitLab 17.2), `label_priority`, `priority`, `milestone_due`,
> `popularity`, or `title` fields. Default is `created_at`.

Source: <https://docs.gitlab.com/api/merge_requests/>

The close time is on the record, because there is no close-date filter:

> `closed_at` — dateTime — Timestamp of when the merge request was closed.

> `merged_at` — dateTime — Timestamp of when the merge request merged.

Source: <https://docs.gitlab.com/api/merge_requests/> (merge request fields)

The same page defines the label filter the report uses for the approval set:

> `labels` — string — No — Comma-separated list of label names. `None` lists all issues with no
> labels. `Any` lists all issues with at least one label. Predefined names are case-insensitive.

Source: <https://docs.gitlab.com/api/merge_requests/>

The report's approval read is `state=opened&labels=status::approved,status::deploy-approved`, so
its count is open merge requests that carry one of those labels *now*. That is the population the
current floor compares against project-wide merge and close events.

## GitLab: label history is a first-class read

The report already uses it for the age of a status:

> Lists all label events for a single merge request.
> `GET /projects/:id/merge_requests/:merge_request_iid/resource_label_events`

Source: <https://docs.gitlab.com/api/resource_label_events/>

This is the read that makes "was this merge request ever approved?" answerable, and it is the
expensive read a per-merge "carried the approval label" filter would need. The set the run already
reads is the cheaper exact answer.

## The host in this project, measured tonight

Job `102946` (pipeline `20395`, 2026-12-13) printed:

```text
report-stalled-merges: read=0 approved=0 pages=2 merged-since=6 closed-since=4 lanes=4 lane-findings=0 lane-unjudged=0
issue: kept-open #6 (kept open: 6 merged + 4 closed since the last scan exceed its 1 scanned merge request(s); the arithmetic contradicts the last scan, so treat it as a failed read)
```

Issue `#6` records `<!-- scanned:1 at:2026-12-12T02:03:52.361Z -->` and still lists `!272` at
`status::deploy-approved conflict 212h`. The merge events in the same trace name `!272` at
`2026-12-12T06:51:44.120Z`, and `!283`, `!299`, `!301`, `!302`, `!303` beside it. The close events
name `!274`, `!261`, `!238`, `!236` at `2026-12-12T06:00`.

The open set measured after the run is five merge requests: `!282`, `!287`, `!292` and `!300` carry
`kit::*` and `status::ready`; `!304` carries no `kit::*` label. None carries an approval label, so
`read=0` and `approved=0` are true about the approval population and say nothing about the five
open merge requests.

## Agentic practice: evaluate the outcome in the environment, not the transcript

The tracker is the fleet's own ground-truth read, so the relevant practice is how an agent's output
is checked against the world.

> During execution, it's crucial for the agents to gain "ground truth" from the environment at each
> step (such as tool call results or code execution) to assess its progress.

Source: Anthropic, "Building effective agents", <https://www.anthropic.com/research/building-effective-agents>

> The **outcome** is the final state in the environment at the end of the trial. A flight-booking
> agent might say "Your flight has been booked" at the end of the transcript, but the outcome is
> whether a reservation exists in the environment's SQL database.

Source: Anthropic, "Demystifying evals for AI agents",
<https://www.anthropic.com/engineering/demystifying-evals-for-ai-agents>

> The most effective teams combine these methods: automated evals for fast iteration, production
> monitoring for ground truth, and periodic human review.

Source: same page.

The nightly report is production monitoring. Its outcome is not the sentence it writes; it is
whether the tracker's state matches the merge requests. Tonight the sentence and the state disagree:
the issue says a merge request is stalled, and that merge request merged the previous day.

## Agentic practice: leave the next run an artifact it can trust

> ... an initializer agent that sets up the environment on the first run, and a coding agent that
> is tasked with making incremental progress in every session, while leaving clear artifacts for the
> next session.

> ... the best way to elicit this behavior was to ask the model to ... write summaries of its
> progress in a progress file. This ... increased efficiency, as they eliminated the need for an
> agent to have to guess at what had happened ...

Source: Anthropic, "Effective harnesses for long-running agents",
<https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents>

The tracker's description is that artifact for the next nightly run. Today it records a count of
one approval-labelled merge request and nothing that says *which* one, so the next run cannot tell
"!272 merged" from "the read got smaller". Recording the set is the artifact that lets the next run
answer that without guessing or re-reading five days of events.
