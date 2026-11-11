---
mr_iid: 186
---
# Three lanes run last Sunday's image, and a timed-out prompt reads as a failed job

Steward review, 2026-11-11 (second run, pipeline `17148`). The morning's review (`!178`) merged at
07:43 and its work landed the same day: `!180` shipped the planner handoff, the fail-fast wait, the
closure count and the `mrIid` argument, and tonight's `stalled-merges` printed
`merged-since=0 closed-since=0` before closing nothing. The tracker issue #5 is closed.

So this review looks at what came next, and finds two things the green pipeline cannot see.

## Evidence base

Read from `main` = `e7fd07f5` on 2026-11-11, against pipeline `17148` and its neighbours `17149`,
`17150`, the day's seven `publish-agents` runs, and the registry itself. Jobs are
`https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`.

### 1. `publish-agents` skips three of the eleven roles and stays green

The registry says it faster than the trace does. `curl -I https://repo.slopkit.dev/agents/agency-<role>@latest`,
today at 15:58 UTC:

| role | `last-modified` on `@latest` |
|---|---|
| documenter, guardian, janitor, planner, scaffolder, steward, tester | `2026-11-11T15:50`–`15:55Z` |
| **developer** | **`2026-11-08T07:49:54Z`** |
| **reviewer** | **`2026-11-08T07:53:52Z`** |
| **operator** | **`2026-11-08T07:52:49Z`** |

Three days, against a `main` that merged eight commits in the same window. The publish trace is
blunt about why — `17041`'s `publish-agents` (`82382`, 2026-11-10 13:16), the run that carried the
human-approval removal:

```
rig: skip agent agency-developer: composes chromium, agent-browser
rig: skip agent agency-operator: composes chromium, agent-browser
rig: skip agent agency-reviewer: composes chromium, agent-browser
rig: skip agent agency-tester: composes chromium, agent-browser
```

and the published list in the same trace is exactly the seven roles in the table's first row.
`scripts/ci-publish-agents.sh:62-75` explains the fourth skip and misses the other three: `--all`
drops every agent composing `chromium` because that layer sets `publish = false`, "so publish the
tester by name". The tester is republished by name. The developer, reviewer and operator compose the
same layer (`agents/agency-developer/flake.nix` inherits `kit.layers.chromium` and `agent-browser`;
so do `agency-reviewer` and `agency-operator`) and nothing republishes them.

It bites on the lane that does the most work. On `!180`, a `kit::task`, the developer session posted at
`2026-11-11T08:51:09Z`:

> It cannot merge yet because the human approval is missing — `mr_merge` returned:
> `not_human_approved` — approve the MR in GitLab (writes `human::approved`), or reach
> `status::deploy-approved` so the developer lane merges

`not_human_approved` was deleted from `main` by `!172` on 2026-11-10T13:16; the string survives only
in a tolerant test regex (`tests/workflow.integration.ts:439`). The developer image predates the
removal and enforces a gate the repository no longer has. The consequence is visible in the merge
column: `!180` was merged by `wsosnowski` at 11:11:15 and `!184` by `wsosnowski` at 15:45:39, both
`kit::task`s the developer lane should have merged itself. The janitor's `!179` and `!183` merged
normally in the same hours, because that image is current.

Nothing is red. The skip prints on stderr, the job exits 0, and `flake-checks` builds the developer
root on every MR — which proves the flake compiles, not that an image shipped.

### 2. A daily prompt the edge timed out reds the job, and says nothing about whether the turn started

Three schedule pipelines started within 87 s tonight (`17148` 15:55:05, `17149` 15:55:13, `17150`
15:56:32), each running the full maintenance set. `17149`'s `steward-review` (`83181`) failed at
15:58:40:

```
RuntimeHttpError: session/prompt failed: 524
<title>slopkit.dev | 524: A timeout occurred</title>
```

Cloudflare answers 524 when it "successfully connected to the origin web server, but the origin did
not provide an HTTP response before the default 125 seconds Proxy Read Timeout". The prompt reached
the runtime; whether it was accepted is unknown from here, and the job reports the unknown as a
failure with a stack trace.

The design refuses the obvious repair for a good reason. `src/runtime/daily-session.ts:1-16`: "Only
reads are retried… `prompt` and `create` are not, and a double-create in a nightly job would be new
behaviour rather than a restore." So there is no retry, and there is also no second move — the
dispatch exits non-zero and the run is red without one line saying which session was prompted or
whether the review it asked for is running. `17150` took the same path minutes later.

## Solution

A publish job that ships seven of eleven images is not a publish job, and a prompt that timed out at
the edge is not a failed prompt.

Every role image moves on the commit that changed it, and a role whose tag did not move says so by
name. A daily dispatch whose prompt cannot be confirmed asks the runtime what happened, and reports
the answer: the turn started, or it did not.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: two self-contained guards in existing scripts, each with a unit test, no new surface.

## User Stories

1. As a person merging agent work, I want every role image republished by the pipeline that changed
   its code, so a merged fix is in the session that needs it.
2. As a steward reading a red maintenance job, I want it to say whether the review it dispatched is
   running, so a red is a finding I can act on rather than a stack trace.
3. As the maintainer of the publish job, I want a role whose `:latest` did not move to fail the job
   by name, so a silent skip cannot survive a week.

## Implementation Decisions

- **Publish by the workspace's own list, not a hardcoded exception.** The roles that compose an
  unpublished layer are derivable from the workspace catalog `flake.nix` already computes for
  `rig publish`; the script publishes those by name in a loop and collects failures so one role
  cannot hide the others. The tester's named publish stops being a special case and becomes one row
  of that list.
- **Freshness is asserted, not assumed.** After the loop, read each published `agency-<role>@latest`
  from the registry and compare its modification time with the pipeline's start. A tag that did not
  move is a failure naming the role and the timestamp it still carries. This is the repository's own
  rule for CI (`AGENTS.md`, Package CI: a job must prove it did the work) applied to the job that
  ships the agents.
- **A prompt gets verified, never retried.** The daily dispatcher treats a transport failure on
  `prompt` as an unknown outcome and resolves it with the read it is already allowed to retry: look
  the session up by name, and pass when its status or last-turn marker shows the turn started. Report
  the verdict in one line with the session name. When the read cannot show it, fail with a message
  naming the session and the pipeline instead of propagating the HTTP error.
- **No idempotency key is invented for `prompt`.** The supervisor offers none, so a blind retry stays
  forbidden; verification is the only honest repair available from this side.

## Testing Decisions

- The publish script gets its assertion where the existing one lives (`src/ci/publish-agents.test.ts`
  already pins the exact `rig publish` invocation): the named-role list, the failure collection, and
  the staleness failure. A fake registry response supplies the timestamps.
- The dispatcher's verification is unit-tested against the fake client
  `src/runtime/daily-session.test.ts` already uses: prompt rejects with a 524, the probe reports the
  session running, the dispatch resolves and reports `verified`; the probe reports nothing, the
  dispatch throws the named error.

## Out of Scope

- Why three maintenance schedules started inside 87 seconds. That is a person pressing "run" three
  times, and nothing in this repository should fork a pipeline per click.
- The relay's MR lane, whose prompt failures already have their own retry-and-note contract.
- The reviewer and operator lanes' behaviour under a stale image. The freeze is the finding; their
  individual symptoms have not cost a pipeline yet and guessing at them would be a second spec.
- `!171`'s missing split (recorded on `!178`, still owned by `durable-split-intents`).

## Further Notes

- Both items are the same shape one level out: an action that happens off to the side of the pipeline
  (a registry push, a supervisor prompt) whose result nobody reads back. The morning's spec fixed the
  same shape inside the merge loop; this one closes it in the two places that ship and dispatch.
- Sources. Registry tag freshness read directly from `repo.slopkit.dev` (`HTTP 200` plus
  `Last-Modified` per tag — a moving tag is mutable, so its timestamp is the only cheap proof it
  moved). Cloudflare's 524 definition: <https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/>.
  Why an unconfirmed non-idempotent request must be verified rather than re-sent:
  <https://docs.stripe.com/api/idempotent_requests> ("a client generates an idempotency key, which is
  a unique key that the server uses to recognize subsequent retries of the same request" — without
  one, a retry is a second request).
