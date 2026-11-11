---
mr_iid: 186
---
# Three lanes run last Sunday's image, and a timed-out prompt reads as a failed job

Steward review, 2026-11-11 (second run, pipeline `17148`). The morning's review (`!178`) merged at
07:43 and its work landed the same day: `!180` shipped the planner handoff, the fail-fast wait, the
closure count and the `mrIid` argument, and tonight's `stalled-merges` printed `merged-since=0
closed-since=0` before closing nothing. The tracker issue #5 is closed.

So this review looks at what came next, and finds two things the green pipeline cannot see.

## Problem Statement

Two actions happen beside the pipeline and nobody reads the result back.

### A merged fix reaches seven of the ten role images, and the job stays green

The registry says it faster than the trace does. `curl -I
https://repo.slopkit.dev/agents/agency-<role>@latest`, today at 15:58 UTC:

| role | `last-modified` on `@latest` |
|---|---|
| documenter, guardian, janitor, planner, scaffolder, steward, tester | `2026-11-11T15:50`–`15:55Z` |
| **developer** | **`2026-11-08T07:49:54Z`** |
| **reviewer** | **`2026-11-08T07:53:52Z`** |
| **operator** | **`2026-11-08T07:52:49Z`** |

Three days stale, against a `main` that merged eight commits in the same window. The workspace has
ten role images, one per directory under `agents/`; seven moved today.

The publish trace is blunt about why. `17041`'s `publish-agents` (`82382`, 2026-11-10 13:16), the run
that carried the human-approval removal:

```
rig: skip agent agency-developer: composes chromium, agent-browser
rig: skip agent agency-operator: composes chromium, agent-browser
rig: skip agent agency-reviewer: composes chromium, agent-browser
rig: skip agent agency-tester: composes chromium, agent-browser
```

The published list in the same trace is exactly the seven roles in the table's first row.
[`scripts/ci-publish-agents.sh`](../../../scripts/ci-publish-agents.sh) explains the fourth skip and
misses the other three: `--all` drops every agent composing `chromium` because that layer sets
`publish = false`, "so publish the tester by name". The tester is republished by name. The developer,
reviewer and operator compose the same layer — `agents/agency-developer`, `agency-reviewer` and
`agency-operator` each compose `layers.agent-browser`, which is what pulls `chromium` — and nothing
republishes them.

It bites on the lane that does the most work. On `!180`, a `kit::task`, the developer session posted
at `2026-11-11T08:51:09Z`:

> It cannot merge yet because the human approval is missing — `mr_merge` returned:
> `not_human_approved` — approve the MR in GitLab (writes `human::approved`), or reach
> `status::deploy-approved` so the developer lane merges

`not_human_approved` was deleted from `main` by `!172` on 2026-11-10T13:16; the string survives only
in a tolerant test regex ([`tests/workflow.integration.ts`](../../../tests/workflow.integration.ts)).
The developer image predates the removal and enforces a gate the repository no longer has. The merge
column shows the cost: `!180` was merged by `wsosnowski` at 11:11:15 and `!184` by `wsosnowski` at
15:45:39, both `kit::task`s the developer lane should have merged itself. The janitor's `!179` and
`!183` merged normally in the same hours, because that image is current.

Nothing is red. The skip prints on stderr, the job exits 0, and `flake-checks` builds the developer
root on every MR, which proves the flake compiles, not that an image shipped.

### A prompt the edge timed out reds the job, and says nothing about whether the turn started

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

The dispatch call blocks until the turn ends, which is why a steward review outlives the proxy: the
session is still working at 125 s. So the timeout is a fact about the edge, and the job turns it into
a fact about the review.

The design refuses the obvious repair for a good reason.
[`src/runtime/daily-session.ts`](../../../src/runtime/daily-session.ts): "Only reads are retried…
`prompt` and `create` are not, and a double-create in a nightly job would be new behaviour rather
than a restore." So there is no retry, and there is also no second move — the dispatch exits
non-zero and the run is red without one line saying which session was prompted or whether the review
it asked for is running. `17150` took the same path minutes later.

## Solution

Every role image moves on the commit that changed it, and a role whose tag did not move says so by
name. A daily dispatch whose prompt cannot be confirmed asks the runtime what happened, and reports
the answer: the turn is running, or it could not be confirmed.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: two guards of the same shape — read back the result of an action that happens beside
  the pipeline — in code that already exists, each about a function plus a test, with no new surface.
  The halves are independent, so the task's plan carries them as two parts and either can land
  first.

## User Stories

1. As a person merging agent work, I want every role image republished by the pipeline that changed
   its code, so a merged fix is in the session that needs it.
2. As a steward reading a red maintenance job, I want it to say whether the review it dispatched is
   running, so a red is a finding I can act on rather than a stack trace.
3. As the maintainer of the publish job, I want a role whose `:latest` did not move to fail the job
   by name, so a silent skip cannot survive a week.

## Implementation Decisions

- **The publish list is the workspace's own list of role images.** Every directory under the
  workspace's agents tree is one role image; the flake's role table and the layout test enumerate the
  same ten. The publish step walks that list and publishes each agent by name, with the moving tag
  and the commit tag, collecting failures so one role cannot hide the others and exiting non-zero
  naming the ones that failed. The single `--all` call goes away, which retires the "chromium opts
  out" exception instead of extending it: the tester stops being a special case and becomes one row
  of the loop.
- **Freshness is asserted, not assumed.** After the loop, read every published `@latest` and every
  `@<commit>` tag back from the registry and compare its modification time with the pipeline's
  start. A tag older than the start, or a tag the registry does not answer for, fails the job with
  one line naming the role and the timestamp it still carries. The comparison is a pure decision over
  the answers, so it lives beside the publish rather than inside the shell loop. A few minutes of
  skew tolerance is enough; the gap this catches is days.
- **A failed prompt is verified with a read, never retried.** The session's status before the prompt
  is already known from the lookup that found it. When `prompt` fails with an answer the retry policy
  calls retryable (`524` and its neighbours), the dispatch re-reads the session by name — a read, so
  the existing retry applies — and decides from the status: `running` or `creating` means the turn is
  in flight and the dispatch passes. A failed `create` is verified the same way, by a session now
  existing under this run's name. `idle` after a failed prompt is not proof either way, and an
  unreadable session is not proof at all; both fail with one line naming the session, its status and
  the pipeline. This is the status probe the client exposes: the supervisor offers no turn marker and
  no idempotency key for `prompt`, which is why the retry stays forbidden.
- **Every daily dispatch ends with one line saying what happened**, and the line it already prints
  (action, id, pruned) grows a verdict rather than gaining a second format beside it. Verified and
  unverified read the same way, so a green and a red job can be told apart from the trace alone.
- **The verdict is about the turn, not the result.** For the steward, the page guard remains the
  proof that the review ran; the dispatch line says whether the runtime took the work.

## Testing Decisions

- The freshness guard is a decision over read answers and a start time, so it is unit-tested with an
  injected fetch — the seam the steward page guard already uses, with a fake registry answering the
  four shapes that matter: moved, stale, absent, unreadable. The publish shell stays a loop, and the
  existing layout test pins its invocation: one publish per agent directory, both tags, no `--all`.
  That test is what makes a quiet return to the special-case form fail fast; the default-branch run
  is the only place the real publish is exercised, which is why the guard exists at all.
- The dispatch verification is tested where the daily dispatch already is: one fake client whose
  prompt rejects with a retryable error and whose lookup answers running, idle or nothing, in the
  tests that cover the three daily callers of the shared dispatch. The retry classification keeps its
  own existing tests; the new behaviour is only what happens after the last attempt throws.
- No test calls the registry or the runtime. Both new behaviours are decided from injected answers.

## Out of Scope

- Why three maintenance schedules started inside 87 seconds. That is a person pressing "run" three
  times, and nothing in this repository should fork a pipeline per click.
- The relay's MR lane, whose prompt failures already have their own retry-and-note contract.
- The reviewer and operator lanes' behaviour under a stale image. The freeze is the finding; their
  individual symptoms have not cost a pipeline yet and guessing at them would be a second spec.
- The 125 s proxy read timeout itself. Raising it is a change to the edge in front of the runtime,
  not to this repository, and a longer wait would only move the failure later.
- `!171`'s missing split (recorded on `!178`, still owned by `durable-split-intents`).

## Further Notes

- **The earlier review proposed half of this and it did not land.**
  [`steward-image-freshness`](../steward-image-freshness/SPEC.md) (2026-10-11) proposed a per-role
  publish loop for a different reason — a disk failure on the chromium closure blocked the light
  roles — and today's script still calls `--all` plus a named tester, so the loop is not there to
  generalize. What changes the outcome this time is the freshness assertion: a partial publish can no
  longer look like a complete one.
- **Risk the first default-branch run has to settle.** `--all` published every agent whose layers
  allow it; a named publish uploads the layers its agent composes. If some layer is published only by
  `--all` and is composed by no role, dropping `--all` would lose it. The freshness check cannot see
  that, and a session that cannot resolve a layer fails at create. The task records the layer list
  from the first run and compares it with the previous run's list; that is the evidence for this
  decision, and the loop is what changes if the lists disagree.
- Both items are the same shape one level out: an action that happens beside the pipeline (a registry
  push, a supervisor prompt) whose result nobody reads back. The morning's spec fixed the same shape
  inside the merge loop; this one closes it in the two places that ship and dispatch.
- Sources. Registry tag freshness read directly from `repo.slopkit.dev` (`HTTP 200` plus
  `Last-Modified` per tag — a moving tag is mutable, so its timestamp is the only cheap proof it
  moved). Cloudflare's 524 definition:
  <https://developers.cloudflare.com/support/troubleshooting/http-status-codes/cloudflare-5xx-errors/error-524/>.
  Why an unconfirmed non-idempotent request must be verified rather than re-sent:
  <https://docs.stripe.com/api/idempotent_requests> ("a client generates an idempotency key, which is
  a unique key that the server uses to recognize subsequent retries of the same request" — without
  one, a retry is a second request).
