---
mr_iid: 44
---

# Steward review 2026-10-14: merged role fixes never reach the live forge, and the integration gate waits on a revision that can never appear

Daily steward review of 2026-10-14. Window reviewed: 2026-10-07 → 2026-10-14, plus every open
`kit::*` MR in the `slopkit` group (80 open, 20 of them `kit::docs,status::ready-for-review`).
Two actionable items, both P1, both with live evidence gathered today; one P3 note is recorded but
not proposed as work. Nothing here changes MR status and nothing is merged.

Not repeated from earlier reviews: the 2026-10-11 image-freshness spec (`.slopkit/specs/steward-image-freshness/SPEC.md`,
MR `!28`) looks resolved. `publish-agents` is green on `main` (`74462 success`, 2026-10-13T19:29)
and this session has `sed`, `awk`, `diff` and `rg`, so the sandbox-tools item from 2026-10-09 is
in the running image. The 2026-10-04/-08/-09/-12 specs are merged and split.

## Evidence base

- This checkout at `main` = `7a734c7` (2026-10-13T19:30). `kit-steward` session
  `agents/steward/kit-cron-steward-2026-10-14`.
- `slopkit/agency` pipelines over the window: `15695 success`, `15694 success` (both `7a734c70`),
  `15693 failed` (`c00fe501`), then the `!43` MR-head runs.
- `slopkit/kit-memory` live state through the GitLab API (`members/all`, `protected_branches`,
  `merge_requests`, `branches`).
- Flue ledger, 7-day window, 8 roles (`session_transcripts`).

## Item 1. A merged access change is applied by a manual job that never runs, so `kit-steward` still cannot push the wiki and every daily page strands

**Observation.** Commit `!22` (`plan/steward-evidence-and-wiki-rights`) changed
`accessForRole("steward")` to grant Maintainer on `slopkit/kit-memory`, and that code is on `main`.
But the *apply* step is `kit:ensure-identities`, a `when: manual` job with no `needs:`, and no run
of it has succeeded: the live member list still shows `kit-steward` at access level **30
(Developer)** while every other `kit-*` identity is **40 (Maintainer)**. The wiki default branch is
protected at Maintainer, so `memory_write`'s `git push origin HEAD:main` is rejected and the
steward's daily page becomes a merge request a human has to merge by hand. The pages for 2026-10-11
(`slopkit/kit-memory!3`), and the runs on 2026-10-12 and today, therefore never reach wiki `main`.
So `roles/steward/daily/` on `main` stops at `2026-10-09.md`, and no branch or MR exists at all for
2026-10-12.

**Evidence.**

- `scripts/ensure-agent-identities.ts:30-40`: `accessForRole("steward")` returns
  `{ group: 20, projects: { "slopkit/agency": 40, "slopkit/kit-memory": 40 } }`.
  `ensureProjectMember` (line 232) already updates an existing member to the target level, so the
  code is correct; it has simply never been run since `!22` merged.
- Live: `GET /projects/slopkit%2Fkit-memory/members/all` → `kit-steward 30`, all other `kit-*` 40.
- `.gitlab-ci.yml:322-335`: `kit:ensure-identities` is `when: manual`, `allow_failure: true`,
  `rules` only for default branch, non-schedule. Job history: `74473 manual` (2026-10-13T19:30,
  never started), `74466 skipped` (2026-10-13T19:29). There is **no** successful
  `kit:ensure-identities` job in the last 100 jobs of this project.
- Consequence, live: `GET /projects/slopkit%2Fkit-memory/merge_requests?state=all` → `!3 opened`
  (branch `steward-daily-2026-10-11`, still open 3 days); `!1`/`!2` were merged **by a human**
  (`wsosnowski`) on 2026-10-12, not by the steward. `GET .../branches` shows only
  `steward-daily-2026-10-11`; there is no branch for 2026-10-12.
- `src/memory/repo.ts` pushes straight to the default branch
  (`git push origin HEAD:main`). `!1`'s description records the same rejection
  ("You are not allowed to push code to protected branches") on 2026-10-08.
- Flue ledger: `agents/steward/kit-cron-steward-2026-10-12` produced no memory branch or MR.

**Proposed change.** Make the identity reconcile run and be observable, instead of depending on a
human pressing a manual button:

1. Give `kit:ensure-identities` an automatic default-branch rule, keeping a manual escape hatch.
   It is idempotent, so re-running is safe.

   ```yaml
   # .gitlab-ci.yml  (kit:ensure-identities)
   rules:
     - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"
       when: on_success
     - when: manual
       allow_failure: true
   ```

   With `when: on_success` on the default branch it re-applies `accessForRole` after every merge,
   which is the drift fix; the manual rule stays for ad-hoc runs. Drop `allow_failure: true` from
   the automatic path so a broken apply is visible.

2. Add a dry-run drift check the steward's own review can read, so this class of drift is caught
   without a human noticing:
   `node --experimental-strip-types scripts/ensure-agent-identities.ts --dry-run` already prints
   `would add ... (level N)` for each mismatch (line 237). Run it in the same automatic rule as a
   second job (`kit:check-identities`) and fail when it reports a divergence from
   `accessForRole`. Keep the mutating apply separate so the check never writes.

**Why this is the right shape** (research): a permission change that is merged as code but applied
by hand is exactly the "apply-after-merge" gap. Errors such as permission problems surface only at
apply time, not at plan/merge time. See
<https://terramate.io/rethinking-iac/mastering-terraform-workflows-apply-before-merge-vs-apply-after-merge>
("most errors in Terraform are not visible during the Plan phase ... permission problems"). The
standard remedy is declarative reconciliation with drift detection run on a timer in CI, failing
when reality diverges from the declaration:
<https://codenize.tools/guides/dry-run-and-drift-detection> ("drift detection is just a dry run on
a timer. Run it nightly in CI and fail the job when a diff appears") and
<https://itresourcevault.com/resources/articles/gitops-reconciliation-drift-control-2026.html>
("report out-of-sync resources").

**Priority:** P1. Until it lands, the steward cannot deliver its own output; every daily page is a
manual merge, and no other role's project-level access change (`accessForRole`) can be trusted to
have taken effect.

## Item 2. The default-branch integration gate requires `/health` to report *its own* commit, so a newer merge makes it fail red after burning five minutes

**Observation.** `test-integration-main` runs `scripts/wait-relay-ready.sh` before the workflow
test. That script sets `WANT_SHA="${RELAY_EXPECT_SHA:-${CI_COMMIT_SHA:-}}"` and loops until
`/health` reports exactly that SHA. When `main` advances between a merge and this job, a docs
merge one minute later is enough, the relay pod has already been replaced with the newer build,
so the pipeline's own SHA can never appear; the script burns all 50 attempts (~5 minutes) and exits
1. The gate then reports the code under test as broken when the code is fine. It reproduced on
pipeline `15693`.

**Evidence.**

- Pipeline `15693` (`c00fe501`, 2026-10-13T19:29): `deploy 74464 success`, `wait 74463 success`,
  `publish-agents 74462 success`, `test-integration-main 74465 **failed**`.
- Job `74465` trace:
  `relay healthy but wrong revision (got: ok 7a734c706933925d729c80441f665888294b7c32)… (1/50)`
  through `(50/50)`, then
  `ERROR: relay not ready at https://relay.slopkit.dev (expected commit c00fe501b04f6a4a261f63c8f2a76d974f59cd42)`,
  `exit status 1`.
- `7a734c70` is the *next* commit on `main` (`docs(readme): name the steward and operator roles…`,
  2026-10-13T19:30:39), one minute after `c00fe501`, and pipeline `15694` deployed it over the
  relay. So the relay was serving a **newer** revision than the one the job demanded.
- `scripts/wait-relay-ready.sh:20-45`: the exact-equality check and the 50×6s budget.
- `.gitlab-ci.yml:227-242`: `test-integration-main` `needs: [deploy, publish-agents]`, `changes:
  *code_changes`, `resource_group: kit-relay-2`. The separate `wait` job (from `slopkit/push`,
  `ci/run-wait.sh`) only waits for the rollout, which is why it is green while the integration job
  is red the same run.
- Contrast: the 2026-10-11 spec was written when `publish-agents` itself was red; today
  `publish-agents` is green and the *only* red default-branch job is this false negative.

**Proposed change.** The gate's real question is "is the relay on the default branch serving a
revision that contains my code", not "is the relay serving exactly my SHA". Accept an equal-or-newer
revision and fail fast when `main` has moved past this pipeline.

```bash
# scripts/wait-relay-ready.sh
# A newer default-branch revision is fine: it contains this commit and is
# what the relay should serve. Demanding exact equality makes the gate fail
# whenever main advances between merge and this job (see pipeline 15693).
WANT_SHA="${RELAY_EXPECT_SHA:-${CI_COMMIT_SHA:-}}"
ANCESTOR_CHECK="${RELAY_ANCESTOR_CHECK:-1}"

relay_is_fresh() {
  # $1 = revision reported by /health
  [ "$1" = "$WANT_SHA" ] && return 0
  [ "$ANCESTOR_CHECK" = "1" ] || return 1
  # Served revision descends from WANT_SHA?  (only when the checkout has git)
  git merge-base --is-ancestor "$WANT_SHA" "$1" 2>/dev/null
}
```

and use `relay_is_fresh "$sha"` in place of the exact `grep -q "$WANT_SHA"`, extracting the SHA
from the `/health` body with `${body##* }`. When the relay reports a revision that is neither equal
nor a descendant, keep the current hard failure. `RELAY_ANCESTOR_CHECK=0` restores strict equality.

**Why this is the right shape** (research): waiting for an exact SHA is a known CI race when a
branch can move during a run; the fix is to accept the revision that is actually being served
(a descendant) or to gate on a deploy artifact, not on branch-tip equality. See
<https://github.com/TheCiege23/allfantasy-v2-main/pull/1222> ("It waited for the exact SHA ... it
was never served on its own") and
<https://dev.to/oleksandr_kuryzhev_42873f/cicd-quality-gate-mistakes-approvals-and-rollback-pitfalls-dla>
("verify that the gate runs against the exact commit being deployed ... a gate ... says little ...
if main has moved").

**Priority:** P1. A default-branch gate that fails red on a benign main-fast-forward trains
everyone to ignore red, and it masked nothing about the actual relay change under test.

## Item 3 (P3, noted only). The steward is told to talk to the human with `mr_comment`, which its ACL forbids

**Observation.** Every role gets the shared line "Talk to the human with `mr_comment`"
(`src/agents/shared.ts:88`, injected by `mountAgentBase`), and this role's own prompt says to reply
on a mention MR. But the steward ACL row omits `mr.comment` and a test asserts the omission
(`src/tools/acl.test.ts:104`). The steward can still comment with raw `glab mr note` (its mention
blurb says so), so the effect is a misleading instruction rather than a hard block. Small, worth a
one-line reconciliation. Either add the tool to the steward row or have `shared.ts` not advertise
it for roles that lack it. Not enough on its own to justify an MR; recorded so the reviewer can
fold it into a future change.

## Open questions for the human

- Item 1: is `when: on_success` on the default branch acceptable, or do you want the identity job
  kept manual with only the dry-run drift check automated? The dry-run check alone would have
  caught this in one run.
- Item 1: should the steward land its page by pushing a branch + MR automatically when the direct
  push is rejected, so a protected-branch week degrades to a merge request instead of a lost page?
- Item 2: confirm descendant-acceptance is right for the relay, or prefer gating on the image
  digest the deploy promoted.
