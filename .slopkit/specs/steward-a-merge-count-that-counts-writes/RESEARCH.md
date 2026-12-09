# Research: counting merges from the event, not from the record

Read for `.slopkit/specs/steward-a-merge-count-that-counts-writes/SPEC.md` on 2026-12-09.
Primary sources only; the host readings are this project's own API against its own instance.

## GitLab: the merge-request list has a merge-date filter, and it is not `updated_after`

`GET /projects/:id/merge_requests` list parameters, from the Merge requests API page:

> `merged_after` — datetime — No — Returns merge requests merged on or after the given date and time.
> Expected in ISO 8601 format (`2019-03-15T08:00:00Z`).

> `updated_after` — datetime — No — Returns merge requests updated on or after the given date and
> time. Expected in ISO 8601 format (`2019-03-15T08:00:00Z`).

> `order_by` — string — No — Returns merge requests ordered by `created_at`, `updated_at`,
> `merged_at` (introduced in GitLab 17.2), `label_priority`, `priority`, `milestone_due`, `popularity`,
> or `title` fields. Default is `created_at`.

Source: <https://docs.gitlab.com/api/merge_requests/>

There is no `closed_after` / `closed_before` parameter on that page. The close time is on the record
instead:

> `closed_at` — dateTime — Timestamp of when the merge request was closed.

> `merged_at` — dateTime — Timestamp of when the merge request merged.

Source: <https://docs.gitlab.com/api/merge_requests/> (merge request fields)

The user-facing filter shipped later than the API parameter and is worth recording as the version
floor for a self-hosted instance:

> Filter by merged before and merged after — introduced in GitLab 18.6.

Source: <https://docs.gitlab.com/user/project/merge_requests/>

## The host in this project supports both, and they disagree by four

Measured 2026-12-09 against `slopkit/agency` (project 102) with the scan marker recorded in issue
`#6`, `2026-12-08T02:04:08Z`, read from the response headers (`X-Total`):

| query | `X-Total` |
|-------|-----------|
| `state=merged&merged_after=2026-12-08T02:04:08Z` | `0` |
| `state=merged&updated_after=2026-12-08T02:04:08Z` | `4` |
| `state=all&updated_after=2026-12-08T02:04:08Z` | `5` |
| `state=closed&updated_after=2026-12-08T02:04:08Z` | `0` |

The four behind the second row are `!168`, `!245`, `!248`, `!265`, merged 2026-11-10 to 2026-11-28 and
each carrying four `changed the description` system notes by `kit-relay-ci` between
2026-12-08T02:12:53Z and 02:18:13Z. Their `updated_at` is inside the window; their `merged_at` is not.
Tonight's job `100646` printed `merged-since=4` from the second row.

## Agentic practice: a report the agent cannot check against the world is not a check

The nightly report is the fleet's ground-truth read — the steward's prompt asks for yesterday's
evidence first — so the relevant practice is how an agent's own output is evaluated.

> During execution, it's crucial for the agents to gain "ground truth" from the environment at each
> step (such as tool call results or code execution) to assess its progress.

Source: <https://www.anthropic.com/research/building-effective-agents>

> The Claude Agent SDK finishes the agentic loop by evaluating its work. Agents that can check and
> improve their own output are fundamentally more reliable — they catch mistakes before they compound,
> self-correct when they drift, and get better as they iterate. The key is giving Claude concrete ways
> to evaluate its work.

Source: <https://www.anthropic.com/engineering/building-agents-with-the-claude-agent-sdk>

Read together with the API facts above: the tracker's merge count is a concrete evaluation that reads
a mutable projection of the record instead of the event it claims to count, so the evaluation passes
while the world did not change. Naming the counted merge requests, and treating arithmetic that
contradicts the previous scan as a failed read, is how that evaluation is made checkable by the next
reader — which is the same rule this repository already applies to proofs ("a proof that does not say
what it checked").

## What the code does today

- The merge count is `state=merged` with `updated_after`, read as `X-Total` (the report's own
  comment describes it as "MRs merged since the last recorded scan").
- Closures are `all - opened - merged - locked` over the same `updated_after` reads.
- The close path subtracts both from the previous scan and closes when tonight's scan is not smaller;
  a negative floor therefore accepts every scan.
- The issue records the two numbers and the scan, and no names.
