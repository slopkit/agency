---
title: Merged role fixes reach the live forge, and the integration gate stops racing main
status: "status::draft"
kind: epic
spec: steward-agent-reality-drift
source_mr_iid: 44
split_from_mr_iid: 44
---
---
title: Merged role fixes reach the live forge, and the integration gate stops racing main
status: status::draft
kind: epic
---

# Merged role fixes reach the live forge, and the integration gate stops racing main

**What to build:** An access change that is merged as code actually takes effect on the live forge,
and the default-branch integration gate stops reporting a healthy relay as broken.

**Blocked by:** None. Can start immediately.

**Source:** Daily steward review 2026-10-14 (`.slopkit/specs/steward-agent-reality-drift/SPEC.md`,
spec MR !44), Items 1 and 2 (both P1). Item 3 is noted-only in the SPEC and is not proposed work.

## Delivery shape

- Size: medium
- Shape: epic + tasks (at most 2 when this MR merges)
- Rationale: two independent P1 fixes, each a small shippable change in a different subsystem; they
do not need to land together, so they become two tasks under one epic rather than one task.

## Suggested tasks (scaffolder: follow this, do not fan out)

1. **Identity reconcile runs and is observable.** Give `kit:ensure-identities`
   (`.gitlab-ci.yml:322-335`) an automatic default-branch rule (`when: on_success` for
   non-schedule default-branch pipelines), keeping the manual rule as an escape hatch, and drop
   `allow_failure: true` from the automatic path so a broken apply is visible. Add a second job
   (`kit:check-identities`) that runs
   `node --experimental-strip-types scripts/ensure-agent-identities.ts --dry-run` and fails when the
   dry run reports a divergence from `accessForRole` (line 237 already prints `would add ... (level N)`).
   Keep the mutating apply and the dry-run check separate so the check never writes. After this
   lands, the steward's `slopkit/kit-memory` level reaches 40 (Maintainer) and `memory_write` pushes
   to the wiki default branch instead of stranding a daily page as a manual MR.

2. **Relay-readiness gate accepts an equal-or-newer revision.** In `scripts/wait-relay-ready.sh`
   (lines 20-45), stop demanding exact `CI_COMMIT_SHA` equality. Accept the revision when `/health`
   reports a commit that is equal to or a descendant of `WANT_SHA` (`git merge-base --is-ancestor`),
   extract the SHA from the body with `${body##* }`, keep the current hard failure when the served
   revision is neither equal nor a descendant, and allow `RELAY_ANCESTOR_CHECK=0` to restore strict
   equality. The 50x6s budget can stay; fail fast when `main` has clearly moved past this pipeline
   (e.g. the served SHA is not an ancestor).

## Out of scope

- Item 3 (steward ACL and the shared `mr_comment` line): noted only in the SPEC, fold into a future
  change if desired. Do not open work for it here.
- Reverting the `resource_group: kit-relay-2` TEMP workaround (needs job 71628 cleared).
- Any change to `slopkit/push`'s `wait` job or the relay deploy itself.
- Gating on the promoted image digest instead of descendant-acceptance unless the human corrects
  the SPEC's open question.

## Files (starting points)

- `.gitlab-ci.yml` — `kit:ensure-identities` rules (322-335); add `kit:check-identities`; the
  `test-integration-main` job (230-242) that runs the script.
- `scripts/ensure-agent-identities.ts` — `accessForRole` (30-40), `--dry-run` divergence output (237).
- `scripts/ensure-agent-identities.test.ts` — pin any rule/access assertions.
- `scripts/wait-relay-ready.sh` — SHA equality loop (20-45).

## Acceptance

- [ ] On a default-branch, non-schedule pipeline, `kit:ensure-identities` runs automatically and
      re-applies `accessForRole`; a broken apply fails the pipeline instead of passing silently.
- [ ] `kit:check-identities` runs the dry run and fails red when live membership diverges from
      `accessForRole`, without writing anything.
- [ ] The manual escape hatch for `kit:ensure-identities` still exists.
- [ ] `kit-steward` is Maintainer (40) on `slopkit/kit-memory` in the live forge after the reconcile
      job runs, and `memory_write` pushes to wiki `main` (verified by the reviewer against the API).
- [ ] `wait-relay-ready.sh` passes when `/health` reports a commit one ahead of `CI_COMMIT_SHA`
      (regression for pipeline 15693) and still fails when it reports an unrelated revision.
- [ ] `RELAY_ANCESTOR_CHECK=0` restores exact-equality behavior.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Verify

- Unit tests for the dry-run divergence detection and for the fresh/not-fresh revision predicate
  (equal, descendant, unrelated).
- Manual: run `kit:check-identities` on the default branch and confirm it is green now; run
  `RELAY_BASE=https://relay.slopkit.dev RELAY_EXPECT_SHA=<older-sha> scripts/wait-relay-ready.sh`
  and confirm it passes against a newer served revision.
