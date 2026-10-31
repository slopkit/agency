---
title: Merged role fixes reach the live forge, and the integration gate stops racing main
status: "status::draft"
kind: epic
spec: steward-agent-reality-drift
source_mr_iid: 44
split_from_mr_iid: 44
mr_iid: 45
---

**What to build:** An access change that is merged as code actually takes effect on the live forge,
and the default-branch integration gate stops reporting a healthy relay as broken.

**Blocked by:** None. Can start immediately.

**Source:** Daily steward review 2026-10-14 (`.slopkit/specs/steward-agent-reality-drift/SPEC.md`,
spec MR !44), Items 1 and 2 (both P1). Item 3 is noted-only in the SPEC and is not proposed work.

## Delivery shape

- Size: medium
- Shape: epic + tasks (at most 2 when this MR merges)
- Rationale: two independent P1 fixes, each a small shippable change in a different subsystem.
  They do not need to land together, so they become two tasks under one epic rather than one task.

## Why fix 1 is more than "un-manual the job"

The live drift is not just "the job is manual". Two mechanics hide it, and the plan has to handle
both or the epic lands and the symptom stays:

1. **A leftover PAT at group level outranks the project membership.** `ensurePat`
   (`scripts/ensure-agent-identities.ts:305-342`) creates `KIT_TOKEN_<ROLE>` as a **group**
   CI variable (`setGroupVar`, `:295`). The relay resolves the session credential from that group
   variable (`relay/dispatch.ts:135`; the steward path is `src/runtime/steward-env.ts:25`). When
   the steward's PAT was minted it was a group member with Maintainer, so the PAT's *own* scope
   carries Maintainer on `slopkit/kit-memory`; that outlives the later drop to Developer level 30
   and is why `memory_write`'s `git push origin HEAD:<branch>` (`src/memory/repo.ts:117`) survives
   the membership change. So the acceptance has to assert **the effective push**, via a token
   scope check or the relay's `GET /user`-equivalent, not a member row.
   (The push is a no-op today for a second reason — the group var is never minted because that
   code path is unrun — so one apply fixes both; that is not a licence to skip the assertion.)
2. **`--dry-run` cannot see drift.** `ensureGroupMember` (`:201`) and `ensureProjectMember`
   (`:232`) short-circuit to `would add` *before* any membership lookup whenever `dryRun || !userId`
   is true, and `ensureUser` (`:176`) never resolves the id in dry-run. The script has no
   `GET /members/all` reader at all. As written, `--dry-run` reports the desired state, never the
   divergence, so a `kit:check-identities` job built on it would be green on exactly the drift it
   is supposed to catch. The reconcile script needs a read-before-write change first.

## Task 1 — Identity reconcile runs, and drift is observable

**Outcome:** `kit:ensure-identities` re-applies `accessForRole` after every default-branch merge,
a broken apply fails visibly, and `kit:check-identities` reports real divergence.

### 1a. Teach the script to read current membership

In `scripts/ensure-agent-identities.ts`:

- Add readers that return the *effective* access level, not a duplicate:
  - group: `GET /groups/:id/members/all/:user_id` (fall back to `.../members/:user_id` on 404);
  - project: `GET /projects/:id/members/all/:user_id` (same fallback).
- Export a pure predicate over those levels, `diffAccess(current, target)`, returning the list of
  mismatches. Keep it I/O-free so `scripts/ensure-agent-identities.test.ts` can pin it (same shape
  as `src/integration/workflow-wait.ts` + its test).
- Split the dry-run output: a line for *currently correct*, and a `DRIFT: <scope> <name> is <have>,
  want <need>` line per mismatch. Do not conflate "no user yet" with "user exists at the wrong
  level".
- `--dry-run` still must not resolve a user id via a create path and must never write.

### 1b. CI: apply on merge, check separately

In `.gitlab-ci.yml` (`.test_node` template is at `:45`; `kit:ensure-identities` is at `:322-335`):

```yaml
kit:ensure-identities:
  # keep extends/stage/variables/script, then:
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"
      when: on_success
    - when: manual
      allow_failure: true

kit:check-identities:
  # same extends/.test_node/variables, stage: maintenance
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"
      when: on_success
```

- Drop `allow_failure: true` from the **job-level** automatic apply path (the current file has it
  at job level, `:335`, which would neuter the whole thing even with `when: on_success`). The
  manual escape hatch keeps `allow_failure: true` at the rule level.
- `script:` runs
  `node --experimental-strip-types scripts/ensure-agent-identities.ts --dry-run`, which exits
  non-zero only when `DRIFT:` lines were printed. The check never writes and never needs a
  `needs:` — it only reads.
- Both jobs keep `GITLAB_TOKEN: $GITLAB_TOKEN`; the check can run with the same admin token.

### 1c. Live effect (what the reviewer verifies on the forge)

- `kit-steward` reaches Maintainer (40) on `slopkit/kit-memory` after the automatic run, and
  `memory_write` lands a page on wiki `main` (no stranded MR).
- The PAT's effective project access is Maintainer — assert via token scope, not the member row
  (see "Why fix 1 is more than 'un-manual the job'").

**Files:**

- `scripts/ensure-agent-identities.ts` — `accessForRole` (`:30-40`), group/project members
  (`:201`, `:232`), `ensurePat` (`:305`), `ensureUser` (`:176`), `main` (`:343`).
- `scripts/ensure-agent-identities.test.ts` — pin `accessForRole` (already there) plus
  `diffAccess` equal / lower / higher / absent cases.
- `.gitlab-ci.yml` — the two jobs above.

**Acceptance:**

- [ ] On a default-branch, non-schedule pipeline, `kit:ensure-identities` runs automatically
      (`when: on_success`) and re-applies `accessForRole`; a broken apply fails the pipeline. A
      rule-level `when: manual, allow_failure: true` escape hatch remains.
- [ ] `kit:check-identities` runs the dry run and fails red when live membership diverges from
      `accessForRole`, and is green when it matches — proven against a real divergence, not only a
      unit stub.
- [ ] `--dry-run` performs no writes (no member POST/PUT, no PAT create, no var set).
- [ ] `kit-steward` is Maintainer (40) on `slopkit/kit-memory` on the live forge, the effective
      PAT scope is Maintainer, and a `memory_write` lands on wiki `main`.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

**Verify:**

- Unit: `diffAccess` (equal, one level low, one level high, member absent) and the dry-run
  formatter prints `DRIFT:` only for real mismatches.
- Manual: run `kit:check-identities` on the default branch against a deliberate mismatch (set a
  lower level, or use a fixture token) and confirm red; then confirm green after the apply.
- Manual: on the live forge, push a throwaway `roles/<role>/...` page through `memory_write` and
  confirm the branch lands on `main`.

## Task 2 — Relay-readiness gate accepts an equal-or-newer revision

**Outcome:** `wait-relay-ready.sh` passes when `/health` reports a commit at or after
`CI_COMMIT_SHA`, and still fails when it reports an unrelated revision.

### Approach

`scripts/wait-relay-ready.sh` (equality check at `:19`, loop `:27-45`):

- Read the SHA from the `/health` body with `sha="${body##* }"` (the body is `ok <sha>`; asserting
  the `ok` prefix first is already there at `:29`).
- Add a freshness predicate:

  ```bash
  WANT_SHA="${RELAY_EXPECT_SHA:-${CI_COMMIT_SHA:-}}"
  ANCESTOR_CHECK="${RELAY_ANCESTOR_CHECK:-1}"

  relay_is_fresh() { # $1 = sha served by /health
    [ "$1" = "$WANT_SHA" ] && return 0
    [ "$ANCESTOR_CHECK" = "1" ] || return 1
    git merge-base --is-ancestor "$WANT_SHA" "$1" 2>/dev/null
  }
  ```

- Choose **"not an ancestor" as the fail-fast** case and keep failing (exit 1) when
  `relay_is_fresh` returns false. Do not retry the full 50×6s budget once we know the served
  revision does not contain our commit and is not ours — the current loop only survives the benign
  fast-forward, which is the bug. Keep the budget for the "healthy but older/stale pod" case.
- Export `relay_is_fresh` and guard the script's own `main` body with
  `[ "${BASH_SOURCE[0]}" = "$0" ]` (or `if [[ "${BASH_SOURCE[0]}" == "${0}" ]]; then`) so a
  `.sh` test can source it without running the loop. Today nothing sources it except
  `scripts/kit-preview-webhook.sh:30`, which already exports `RELAY_EXPECT_SHA` for it (`:34`) —
  confirm that preview path still works with the new predicate.
- Keep the retry/attempt/sleep env knobs (`RELAY_READY_ATTEMPTS`, `RELAY_READY_SLEEP_S`) intact.

### Test

Add `scripts/wait-relay-ready.test.ts` (vitest); it must run with no network and no relay:

- Build the repo in a temp dir with `spawnSync("git", [...])` (see the existing pattern in
  `src/cli/ensure-webhook.test.ts:1`), giving a linear history `A → B → C`.
- Run the predicate the same way that test runs a script: `spawnSync("bash", ["-c", script], { cwd: tmpDir, env })`
  with a short `bash -c` that does `source scripts/wait-relay-ready.sh; relay_is_fresh "$1"`
  (`$1` = the SHA to test), and put `RELAY_ANCESTOR_CHECK` / `RELAY_EXPECT_SHA` in `env`. Assert
  on `status`:
  - `relay_is_fresh A` with `WANT_SHA=A` → true (equality);
  - `relay_is_fresh C` with `WANT_SHA=A` → true (descendant, the pipeline-15693 regression);
  - `relay_is_fresh A` with `WANT_SHA=B` → false (unrelated / older);
  - `ANCESTOR_CHECK=0` with `WANT_SHA=A`, got `C` → false (strict equality restored).
- The source guard (Step 1 of the approach) is what makes this possible; assert it too by sourcing
  the script and confirming no `curl`/loop output appears.
- Keep the file in `scripts/**` so vitest picks it up (config include: `src/**`, `relay/**`,
  `scripts/**`). Do not put it under `tests/` — that tree is excluded from both vitest and
  `tsconfig.json`, and a stray `tests/*.ts` would fail `eslint .`.

**Files:**

- `scripts/wait-relay-ready.sh` — WANT_SHA/ANCESTOR_CHECK, predicate, fail-fast, source guard.
- `scripts/wait-relay-ready.test.ts` — new; predicate unit tests.
- `.gitlab-ci.yml` — nothing required; `test-integration-main` (`:230-242`) calls the script via
  `.test_integration` (`:182`, script at `:209-210`, override variable supported by
  `RELAY_EXPECT_SHA`). Leave the `resource_group: kit-relay-2` TEMP alone.

**Acceptance:**

- [ ] The gate passes when `/health` reports a commit one ahead of `CI_COMMIT_SHA` (regression for
      pipeline `15693`: `deploy 74464` ok, `test-integration-main 74465` failed on a benign
      fast-forward).
- [ ] The gate still fails when `/health` reports an unrelated or older revision.
- [ ] `RELAY_ANCESTOR_CHECK=0` restores exact-equality behavior.
- [ ] The script exits non-zero fast when the served revision is not a descendant of `WANT_SHA`
      instead of looping the full budget.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

**Verify:**

- Unit: the three predicate cases above.
- Manual: `RELAY_BASE=https://relay.slopkit.dev RELAY_EXPECT_SHA=<older-sha> scripts/wait-relay-ready.sh`
  and confirm it passes against a newer served revision; then point `RELAY_EXPECT_SHA` at a
  revision that is *not* an ancestor and confirm a fast failure.
- Note: the descendant check needs the git history, which exists in the CI clone and in the
  reviewer's Session checkout of `main`. If `git` is unavailable there, `relay_is_fresh` falls back
  to equality only — state that in the script comment.

## Out of scope

- Item 3 (steward ACL and the shared `mr_comment` line): noted only in the SPEC. Do not open work
  for it here.
- Reverting `resource_group: kit-relay-2` (needs job 71628 cleared).
- Any change to `slopkit/push`'s `wait` job or the relay deploy itself.
- Gating on the promoted image digest instead of descendant-acceptance (SPEC open question; only
  if the human corrects the SPEC).
- Any new test under `tests/`; the vitest/tsconfig include list is deliberately narrow.

## Files (starting points)

- `.gitlab-ci.yml` — `kit:ensure-identities` rules (`:322-335`); new `kit:check-identities`;
  `test-integration-main` (`:230-242`) calls the script via `.test_integration`.
- `scripts/ensure-agent-identities.ts` — `accessForRole` (`:30-40`), `ensureUser` (`:176`),
  `ensureGroupMember` (`:201`), `ensureProjectMember` (`:232`), `ensurePat` (`:305`), `main` (`:343`).
- `scripts/ensure-agent-identities.test.ts` — `accessForRole` plus the new `diffAccess` cases.
- `scripts/wait-relay-ready.sh` — SHA predicate (`:19`), loop (`:27-45`).
- `scripts/wait-relay-ready.test.ts` — new.
- Consumers to keep working: `src/runtime/steward-env.ts:25`, `relay/dispatch.ts:135`,
  `scripts/kit-preview-webhook.sh:34-35`.

## Acceptance (epic level)

- [ ] On a default-branch, non-schedule pipeline, `kit:ensure-identities` runs automatically and
      re-applies `accessForRole`; a broken apply fails the pipeline instead of passing silently.
- [ ] `kit:check-identities` runs the dry run and fails red when live membership diverges from
      `accessForRole`, without writing anything.
- [ ] The manual escape hatch for `kit:ensure-identities` still exists.
- [ ] `kit-steward` is Maintainer (40) on `slopkit/kit-memory` in the live forge after the reconcile
      job runs, and `memory_write` pushes to wiki `main` (verified by the reviewer against the API).
- [ ] `wait-relay-ready.sh` passes when `/health` reports a commit one ahead of `CI_COMMIT_SHA`
      (regression for pipeline 15693), fails fast on an unrelated revision, and
      `RELAY_ANCESTOR_CHECK=0` restores exact-equality behavior.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Risks

- **Dry-run as written hides drift.** Covered by Task 1a; without it the check job is theatre. This
  is the main way this epic could ship green and still broken.
- **Job-level `allow_failure: true`** at `:335` silently defeats the automatic apply even after the
  `when: on_success` rule lands. Move it to the manual rule.
- **PAT scope vs membership.** A member row of 40 is not proof of an effective push; verify the
  token's scope or do a real write.
- **`--dry-run` writing.** `ensurePat` refreshes flags via `setGroupVar(existing)` even in the
  non-dry-run "already set" branch; make sure the check path never reaches it.
- **git availability for the ancestor check.** Fall back to equality with a comment rather than
  failing the gate on a missing history.
- **Test location.** A new `.ts` under `tests/` is not type-checked or lint-clean-in-scope and
  would break `eslint .`; keep new shell-predicate tests in `scripts/`.

## Open questions for the human

- Item 1: is `when: on_success` on the default branch acceptable, or keep the apply manual with
  only the dry-run check automated?
- Item 1: when the direct push to the wiki is rejected, should `memory_write` fall back to a
  branch + MR automatically so a protected-branch week degrades to a merge request instead of a
  lost page? (SPEC §5 calls this "fallback only"; the epic leaves it to you.)
- Item 2: confirm descendant-acceptance for the relay, or gate on the image digest the deploy
  promoted.
