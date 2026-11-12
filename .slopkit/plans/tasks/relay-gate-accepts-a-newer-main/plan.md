---
title: The relay gate passes a newer main commit, and says "ahead" when it cannot
status: "status::draft"
kind: task
spec: guardian-relay-gate-fast-forward
source_mr_iid: 194
split_from_mr_iid: 194
mr_iid: 195
---
**Outcome:** `scripts/wait-relay-ready.sh` reports ready when the live relay serves the expected commit *or a descendant of it*, and an exhausted wait against a descendant prints "the relay is serving a newer main commit" instead of "relay not ready".
**Spec:** `.slopkit/specs/guardian-relay-gate-fast-forward/SPEC.md` (MR !194, merged). Delivery shape: tiny, single task — one readiness rule in one gate and its tail line.

## Problem and evidence

The gate is called at the top of the integration stage for both `test-integration` and `test-integration-main`. It accepts only an exact match of the commit under test (`scripts/wait-relay-ready.sh`, `grep -q "$WANT_SHA"`), so when `main` moves while the wait runs, the healthy relay is deemed unhealthy. Four failures in the two days before the spec (`82111`, `82502`, `83151`, `83485`) are this race: each ended `relay healthy but wrong revision … (50/50)` followed by `ERROR: relay not ready at https://relay.slopkit.dev (expected commit …)`, while `deploy` and `wait` had already passed for that same commit and the served revision was a fast-forward descendant minutes newer.

Cost: five minutes per occurrence inside a three-hour job, `main` red for a change that was never exercised, and a sentence ("relay not ready") that points at a rollout failure that did not happen.

## In scope

- A freshness rule used by every wait: equality, or *the expected revision is an ancestor of the served one*. Nothing else passes.
- Ancestry decided by asking the forge for the merge base of the two revisions — not from the local clone, which is shallow in CI and would make "unknown" look like "not an ancestor".
- An ancestry read that fails is not a pass: the loop keeps waiting in its normal budget, exactly as it does today on an unreadable `/health`.
- A knob that restores strict equality, so a relay whose only meaningful answer is the exact deployed revision can demand it without a revert.
- The exhausted tail line distinguishes "ahead" from "not there": the ahead case prints both revisions and the newer-`main` sentence; every other answer keeps today's sentence.
- The attempt lines, retry spacing, success line, exit codes, and the existing `RELAY_READY_ATTEMPTS` / `RELAY_READY_SLEEP_S` knobs are unchanged.
- The rule is shared by both callers (the CI job and `scripts/kit-preview-webhook.sh`) because it lives in the one gate they already call.

## Out of scope

- Serialising the integration job against `deploy` via the relay's resource group.
- The integration suite itself, its per-stage waits, or its timeout.
- The other reds the spec names (runtime proxy `524`s, the steward page guard) and automatic `kit:ensure-identities`.
- Gating on the promoted image digest instead of commit ancestry.
- Changing the relay's `/health` body shape.

## Risks and unknowns

- **The merge-base answer is only as trustworthy as the token.** If the ancestry read is refused or unauthenticated, every newer revision falls back to "keep waiting" and the job reds after five minutes exactly as today. Not a regression, but it would make this task look ineffective — the check that exposes it is a run where a burst merge happens and the job still fails; the job log must then name the ancestry read's status, so the two cases are not indistinguishable. Say which one happened in the log line.
- **A forged/unrelated sha that happens to be a descendant.** A descendant is by definition the relay building something that contains the commit under test, so it stays a pass. Do not widen it to "any commit on the default branch".
- **The expected sha may be a merge commit created by GitLab for an MR pipeline.** Preview relays build the MR's merge result; ancestry still holds for a descendant of that merge, so no special case is needed — but the preview caller is the path to exercise if a surprise appears.
- **Reading the sha out of the body.** Today's `grep -q` accepts a *prefix* match of the expected sha; tightening it to token equality is part of this task and is why an "ahead" comparison must parse the trailing token rather than substring-match.
- **A test that stubs `curl` proves the predicate, not the forge.** The offline cases cannot show the merge-base response is the one GitLab returns for this project. The first live run on `main` is the proof of that half; if the endpoint's parameters are wrong, the tail line will say the ancestry read failed.

## Dependencies

None. It is independent of the suite it guards and of the deploy job.

## Approach

Keep the rule in the gate, expressed as one predicate the loop calls, so the decision can be exercised without a relay — the spec's testing seam is the HTTP answer the gate itself makes. Structure the script so sourcing it runs no loop, and so a stub `curl` first on `PATH` decides what the predicate sees.

Ancestry lives in a single forge call that answers "is the expected commit an ancestor of the served one": the merge base of the two ids, compared with the expected id. A negative, unknown, or error answer means "not fresh yet", never a pass — the gate only ever becomes more tolerant of a revision that is *provably* ahead.

Rejected: comparing ancestry in the clone (`git fetch` + `merge-base --is-ancestor`), which works only inside the fetched depth and fails looking like this very bug. Also rejected: treating "any `ok` body newer than deploy" as ready — that accepts a relay serving another branch.

## Acceptance criteria

- A wait whose expected commit is the one `/health` reports succeeds on the first attempt, printing the same `relay ready:` line as today.
- A wait whose expected commit is an ancestor of the revision `/health` reports succeeds, and the success line names the served revision so a reader sees it is newer.
- A wait whose expected commit is not an ancestor of the served revision — older, unrelated, or another branch — does not pass, and keeps waiting within the normal attempt budget.
- An ancestry answer the forge refuses or errors on does not pass the wait.
- With strict equality demanded, a descendant no longer passes; equality still does.
- An exhausted wait whose last answer was a descendant prints both revisions and says the relay is serving a newer `main` commit; an exhausted wait for any other reason prints today's `ERROR: relay not ready …` sentence and nothing about a newer commit.
- Exit codes stay `0` for ready and `1` for exhausted, and the preview helper's behaviour is unchanged apart from the rule (it exports the expected revision and calls the same gate).
- `npm run lint`, `npm run check:types`, and `npm test` pass.

## Proof

- New `scripts/wait-relay-ready.test.ts`: a stub `curl` first on `PATH` serves an equal revision, a descendant one commit ahead, an unrelated revision, and an error answer. Each case asserts the verdict and, for the exhausted ones, the exact tail line — no network, no relay, no GitLab.
- The stub also covers the strict-equality knob: same descendant case, now not ready.
- Sourcing the script must produce no `curl` call and no loop output — that is what makes the offline cases possible and is asserted directly.
- Live: the next `test-integration-main` that races a merge either stays green through it (served revision newer, success line names it) or, if the relay genuinely lags, still reds with a sentence that does not claim a rollout failure. A job log from a burst morning is the evidence to look for.

## Open decisions

- The knob's name and default: the merged epic plan that never shipped proposed `RELAY_ANCESTOR_CHECK` (on by default). The spec asks only that strict equality stay reachable, so a name that reads as *what is demanded* — strict equality — is preferred; the developer picks it and documents it in the script header. Default must keep the tolerant rule, or nothing changes in CI.
- No caller sets strict equality today. Setting it for the preview relay is a policy choice a human can make later without touching the rule; do not add it here.
