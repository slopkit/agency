---
title: The integration gate reads a newer main commit as an unavailable relay
kind: spec
mr_iid: 194
---
# The integration gate reads a newer main commit as an unavailable relay

## Problem Statement

`test-integration-main` waits for the relay to report the pipeline's commit, and
fails when it reports any other. On a busy morning `main` moves while that wait
runs, so the wait is asked for a revision the live relay has already replaced.

Four of the five integration failures in the two days before this review are
that race, and each one proves the relay was healthy and *ahead*:

| Job | Pipeline commit (expected) | `/health` answered | Served pipeline |
| --- | --- | --- | --- |
| [82111](https://gitlab.techtailors.net/slopkit/agency/-/jobs/82111) | `5bceaa91` (10:20) | `ok 45bc9af7` | `16999`, 10:36 |
| [82502](https://gitlab.techtailors.net/slopkit/agency/-/jobs/82502) | `439138ea` (16:38) | `ok 1aaf485d` | `17060`, 16:56 |
| [83151](https://gitlab.techtailors.net/slopkit/agency/-/jobs/83151) | `13a3b487` (15:45) | `ok e7fd07f5` | `17147`, 15:52 |
| [83485](https://gitlab.techtailors.net/slopkit/agency/-/jobs/83485) | `afe3673e` (20:38) | `ok 447720d0` | `17190`, 20:42 |

In all four, the served commit is a fast-forward descendant of the expected one
— a merge that landed minutes later on the same branch. The gate waited its
whole five-minute budget (50 attempts) and ended:

```text
relay healthy but wrong revision (got: ok 447720df…)… (50/50)
ERROR: relay not ready at https://relay.slopkit.dev (expected commit afe3673e…)
```

In all four pipelines `deploy` and `wait` had already passed for that same
commit. So the sentence a reader gets — *relay not ready* — describes a rollout
that did not happen. What did happen is that a later merge shipped first.

What it costs: `main` is red for a change that was never exercised, the red
arrives inside the same stage the real regressions use, and each occurrence
spends five minutes of a three-hour job. Four false reds in two days is enough
noise to stop reading that job's red as a signal.

## Solution

The gate treats a newer revision of this project's default branch as ready,
because that revision contains the commit under test. Equality and ancestry both
pass; an older or unrelated revision still fails. When the budget runs out
against a revision that is ahead, the line says so instead of calling the relay
unready.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: one readiness rule in one gate and the line it prints; no new
  surface and no change to the suite it guards.

## User Stories

1. As a maintainer merging to `main`, I want the integration gate to pass when
   the live relay already serves a newer `main` commit, so a burst of merges
   does not red `main` for a race that says nothing about my change.
2. As the reader of a red integration job, I want the failure line to separate
   "the relay is ahead of this pipeline" from "the relay is not there", so I do
   not go looking for a rollout failure that did not happen.

## Implementation Decisions

- **Freshness rule.** The relay is ready when the revision it reports equals the
  expected revision, or when the expected revision is an ancestor of the
  reported one. Equality keeps its current meaning. Any other answer — an older
  commit, a commit on another branch, an unreadable answer — is not fresh, and
  the loop keeps waiting as it does today.
- **Where ancestry is decided.** Not in the checkout: CI clones are shallow, so
  the served commit is usually absent locally, and a depth guess would turn a
  cold clone into a new failure mode. The forge already has both commits and the
  job already holds a token with `read_repository`; ask it for the merge base of
  the two revisions and treat "the merge base is the expected revision" as
  ancestry.
- **A failed ancestry read is not a pass.** If the forge cannot answer
  (5xx, a network error, a missing token), that answer counts as "not fresh
  yet", and the loop keeps its normal budget. The gate only ever gets *more*
  tolerant of a revision that is provably ahead.
- **Strict equality stays reachable.** The existing knob that pins the gate to
  exact equality is kept, so a preview relay — where only the exact deployed
  revision is a meaningful answer — can still demand it, and the old behaviour
  can be restored without a revert.
- **The tail line carries the distinction.** An exhausted run against a revision
  that is ahead prints both revisions and says the relay is serving a newer
  `main` commit; every other exhausted answer keeps today's not-ready sentence.
  The attempt lines, the retry spacing, and the success line stay as they are.
- **The rule is one rule for both callers.** The two places that set the
  expected revision (the integration job and the preview webhook helper) get the
  same freshness behaviour from the same gate; neither keeps a private copy.

## Testing Decisions

The gate is a shell script with no test today. Its decision belongs in a
predicate that can run without a relay, asserted by spawning `bash` and sourcing
the script — the pattern the repository already uses when it tests a shell entry
point.

The seam is the HTTP answer the gate itself makes. Put a stub `curl` first on
`PATH` in a temporary directory and serve three shapes: an equal revision, a
revision one commit ahead, an unrelated revision. Assert the pass/fail verdict
and the exact exhausted line for each. A fourth case gives the stub an error
answer and asserts the gate keeps waiting rather than passing. No network, no
relay, no live GitLab.

## Out of Scope

- Serializing the integration job against `deploy`. Holding the relay's
  resource group for the length of the suite would block every later merge
  behind a run that takes minutes to an hour.
- Retrying or shortening the integration suite, its per-stage waits, or its
  three-hour timeout.
- The queue of reds next to this one: the runtime proxy's `524` answers that red
  the steward dispatch jobs, and the steward page guard that waits 30 minutes
  for a page a failed session will never write. Both are runtime/session work,
  not this gate.
- Making `kit:ensure-identities` automatic (recorded as a human decision, and
  the project preference is to keep it manual).
- The guardian's own protector enrollment: this project still consumes no
  protector stack, so there is no expect backlog to clear here.

## Further Notes

This was already decided once: [the epic plan](../../plans/epics/reconcile-identities-and-relay-gate/plan.md)
carried it as Task 2, "the relay-readiness gate accepts an equal-or-newer
revision", with the merge-base rule and the strict-equality knob. The epic merged
as `!45`; the task MR was never split, so the gate still demands equality.
Tonight's evidence is why it is raised again rather than left to the backlog.

Rejected alternative: compare ancestry in the local clone with `git fetch` and
`git merge-base --is-ancestor`. It works only while the served commit is inside
the fetched depth, and its failure mode — "not an ancestor" from a shallow
history — looks exactly like the bug being fixed.
