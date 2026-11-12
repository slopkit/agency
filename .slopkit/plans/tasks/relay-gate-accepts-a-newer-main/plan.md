---
title: The relay gate passes a newer main commit, and says "ahead" when it cannot
status: "status::draft"
kind: task
spec: guardian-relay-gate-fast-forward
source_mr_iid: 194
split_from_mr_iid: 194
mr_iid: 195
---
# The relay gate passes a newer main commit, and says "ahead" when it cannot

**Outcome:** `scripts/wait-relay-ready.sh` reports ready when the live relay serves the expected commit *or* a revision the forge proves descends from it, and a wait that runs out against such a revision says the relay is serving a newer `main` commit instead of "relay not ready".
**Spec:** `.slopkit/specs/guardian-relay-gate-fast-forward/SPEC.md` (MR !194, merged). Delivery shape: tiny, single task — one readiness decision in one gate and the line it ends with.

## Problem and evidence

The gate runs at the top of the integration stage for both `test-integration` and `test-integration-main`, and it decides readiness by asking whether the `/health` body *contains* the commit under test (`grep -q "$WANT_SHA"`). The relay prints `ok <full commit>` (`relay/server.ts`, `GET /health`), and `deploy.nix` sets that commit to the deploy's `CI_COMMIT_SHA` — so on a quiet morning the containment test is equality, and on a busy one it is wrong: a relay that has already rolled a newer `main` is reported as a wrong revision and then as a dead one.

Four integration failures in the two days before the spec are that race (`82111`, `82502`, `83151`, `83485`). Each ended `relay healthy but wrong revision (got: ok …)… (50/50)` followed by `ERROR: relay not ready at https://relay.slopkit.dev (expected commit …)`, while `deploy` and `wait` had already passed for that same commit and the served revision was a fast-forward descendant minutes newer.

What it costs: five minutes of a three-hour job, per occurrence; `main` red for a change that was never exercised; and a sentence that sends the reader looking for a rollout failure that did not happen, because the relay was doing exactly what it should.

## In scope

- One readiness decision with three answers, and only one of them passes:
  - **fresh** — the served revision equals the expected one, or the forge proves the expected one is an ancestor of it;
  - **not fresh** — an answer was obtained and it says older, unrelated, or another branch;
  - **no answer** — the relay is not healthy, or the forge could not be asked.
- Ancestry is proven by the forge for the project the pipeline runs for, using the credential and project identity the job already holds. The local clone is not consulted: CI clones are shallow, and a depth guess would fail in a way that looks exactly like this bug.
- A pass by ancestry is distinguishable in the log from a pass by equality; the equality pass keeps today's line byte for byte.
- The forge read is bounded in time, so a slow or black-holed answer cannot stretch the attempt cycle, and a refusal, rate limit, error, timeout, or missing credential is **not fresh yet** — never a pass.
- A run with no credential or project identity (someone running the script by hand) keeps today's behaviour and says once that ancestry cannot be checked, rather than pretending the relay is wrong.
- The end-of-budget line carries the distinction: a wait that ran out against a revision the forge proved ahead prints both revisions and says the relay is serving a newer `main` commit; every other exhausted wait keeps today's `ERROR: relay not ready …` sentence and says nothing about a newer commit.
- A knob restores strict equality, so a relay whose only meaningful answer is the exact deployed revision can demand it without a revert.
- The attempt lines, retry spacing, success line for equality, exit codes, and the existing `RELAY_READY_ATTEMPTS` / `RELAY_READY_SLEEP_S` knobs are unchanged.
- Both callers get the same rule, because it lives in the one gate they already call: the CI job and `scripts/kit-preview-webhook.sh`, which exports the expected revision and runs the same script.

## Out of scope

- Serialising the integration job against `deploy` through the relay's resource group.
- The integration suite itself, its per-stage waits, or its timeout.
- The other reds the spec names (runtime proxy `524`s, the steward page guard) and automatic `kit:ensure-identities`.
- Gating on the promoted image digest instead of commit ancestry.
- Changing the relay's `/health` body shape, or adding a revision endpoint to the relay.
- Widening readiness to "any commit on the default branch that is newer than deploy" — that accepts a relay serving a different branch.
- Setting strict equality for any caller. That is a policy choice a human can make later without touching the rule.
- New CI variables or a new credential for the forge read.
- Failing fast on a revision that is not fresh (see Risks — the previous revision being served during a rollout is the normal case the budget exists for).

## Risks and unknowns

- **One extra unguarded read can end the script instead of the loop.** The script runs under `set -euo pipefail`; a forge read whose failure escapes a condition terminates the gate, which would red the job with no useful line and no retry. The check that exposes it: a stub that answers the forge with an error on *every* attempt must still spend the full budget and end with the not-ready sentence.
- **The token is only as trustworthy as the forge's answer.** If the read is refused or unauthenticated, every newer revision falls back to "keep waiting" and the job reds after five minutes exactly as today — not a regression, but it would make this task look ineffective. The same job already reads this project's repository with `GITLAB_TOKEN` (the group token), so `read_repository` is present; `merge_base` asks no more than that. The check that proves it: the first run where a burst merge happens, with the HTTP status named in the attempt line so "refused" and "genuinely behind" are not indistinguishable.
- **A refused read on the last attempt after many ahead answers.** The tail line speaks from the final attempt, so a `429` at the end reports not-ready rather than ahead. Conservative and true — it still never claims a rollout failure that did not happen — but it is the one way a genuine ahead race can still end without the ahead sentence. Accepted, not smoothed over; a fallback that remembers an earlier proof is not needed for this task.
- **Wall clock.** Up to 50 attempts with one forge request each; a hanging API must not turn a five-minute budget into a longer one, and a healthy rollout must not pay for a request at all — the forge is only asked when the served revision differs from the expected one. Check: the offline cases fix the attempt count and sleep at values that finish instantly, and assert the forge request count.
- **The offline proof covers the decision, not the forge contract.** A stub decides both HTTP answers, so a wrong endpoint or parameter name passes offline and fails live. The stub therefore records every request URL and the tests assert the forge call names the project and both revisions on the merge-base route.
- **The expected revision is a merge commit in MR pipelines.** A preview relay builds GitLab's merge result for the MR; that commit is reachable through the MR's merge ref, so the ancestry read should resolve it, and if it does not, the equality path still passes for the preview caller. The `test-integration` job on the first MR is the path to watch.
- **Reading the revision out of the body.** In CI the expected value is a full 40-character sha, so a false "contained" match is unreachable there; it becomes reachable only when a shorter expected value is supplied by hand. The reason the served revision must be read as the trailing token is the ahead comparison, which needs the revision itself rather than a substring.
- **A commit that is older but on the same branch still waits the whole budget**, as it does today. That is deliberate: during a rollout the previous revision is served for a while, and that is exactly what the budget is for. Do not add a fail-fast.

## Dependencies

None to land first. It touches no other in-flight work and nothing waits on it. The forge read needs only what the integration job already has — `GITLAB_TOKEN` (set from the group token in `.test_integration`), the project identity, and the API base that every other CI script in this repository already reads; the preview caller runs inside the same job and inherits the same environment.

## Approach

Keep the decision in the gate and keep the loop dumb: the loop owns the attempt budget, the sleep, the per-attempt line, and the exit code; one decision procedure owns "is this answer fresh", and it can be exercised without a relay.

The decision takes the `/health` body and returns fresh / not fresh / no answer together with a short reason. Equality is answered without leaving the machine. Only when the revisions differ does it ask the forge for the merge base of the expected and served ids and treat "the merge base is the expected id" as ancestry — one request per differing attempt, no request on the happy path. Everything the decision reads from the environment (expected revision, strict-equality knob, project, token, API base) is read once, at the top of the script, so the procedure has no hidden inputs.

Make the file sourceable: sourced, it defines the decision and runs no loop and makes no request; executed, it runs the wait. That is the seam the offline cases need, and it is why one stub on `PATH` can serve both the relay's answer and the forge's.

Ancestry that cannot be read is "not fresh yet". The gate only ever becomes *more* tolerant of a revision that is provably ahead, so no failure of the new read can turn a genuinely broken relay green.

Rejected: ancestry from the clone (`git fetch` + `merge-base --is-ancestor`), which works only inside the fetched depth and whose failure mode is this very bug. Rejected: fail-fast on "not fresh", for the rollout reason in Risks. Rejected: asking the forge on every attempt including the equal one, which would put a network dependency in front of the case that works today.

## Acceptance criteria

- Given a relay reporting exactly the expected commit, the gate reports ready on the first attempt, prints today's `relay ready: ok <sha>` line unchanged, and exits 0.
- Given a relay reporting a revision the forge proves descends from the expected commit, the gate reports ready on the first attempt, prints a line that names both revisions and marks the served one as newer, and exits 0.
- Given a relay reporting an older, unrelated, or other-branch revision, the gate does not report ready: it keeps waiting for the whole attempt budget and exits 1 with today's `ERROR: relay not ready …` sentence.
- Given a forge answer that is refused, rate-limited, erroring, timed out, unreachable, or unavailable for lack of a credential or project identity, the gate does not report ready on that answer; it keeps waiting for the whole budget, and the attempt line names which of those happened.
- Given a wait that exhausts its budget while the final answer was a revision the forge proved ahead, the gate prints a line naming both revisions and saying the relay is serving a newer `main` commit, and prints no "relay not ready" sentence.
- Given a wait that exhausts its budget for any other reason, the gate prints today's not-ready sentence and makes no claim about a newer commit.
- Given strict equality is demanded, a descendant revision no longer passes, equality still passes as in the first criterion, and an exhausted descendant wait ends with the not-ready sentence.
- Attempt count, retry spacing, the waiting line, and exit codes keep their current meaning; a run whose expected revision already matches makes no forge request.
- A run without CI credentials behaves as today and states once that ancestry cannot be checked.
- The preview helper still waits on the preview relay for the MR's commit; apart from the freshness rule its behaviour is unchanged.

## Proof

- A new offline case file beside the script, picked up by the existing vitest include, puts one stub `curl` first on `PATH` and lets it answer both the relay's `/health` and the forge's merge-base route. Every criterion above is a case: exit code, ready or not, and the exact lines. No network, no relay, no GitLab.
- The stub records each request URL, and the tests assert the forge call names this project and both revisions on the merge-base route — that pins the request's shape even though it cannot prove the forge's reply.
- The unknown-answer case runs the loop with a two-attempt budget and no sleep, so it proves the budget is spent rather than short-circuited and the suite stays fast; the equal-revision case asserts the forge is never called.
- Sourcing the script performs no request and prints nothing — asserted directly, since it is what makes the rest possible.
- `npm test`, `npm run lint`, `npm run check:types`.
- Live: the next `test-integration-main` that races a merge is either green with a newer-revision success line naming the served commit, or red with the ahead sentence naming both; a job where the relay genuinely lags still reds with today's sentence. A log from a burst morning is the evidence to look for, and the same log shows whether the forge read answered.

## Open decisions

None that block. The strict-equality knob's name is the developer's: `RELAY_ANCESTOR_CHECK` was the deferred epic plan's name and nothing sets it today, so either that or a name that reads as what it demands is fine — the tolerant rule is the default and the script header documents the choice.
