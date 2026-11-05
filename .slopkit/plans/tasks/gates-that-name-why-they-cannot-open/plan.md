---
title: Gates that name why they cannot open, instead of waiting 15 minutes to say nothing
status: "status::draft"
kind: task
spec: steward-a-gate-that-cannot-open
source_mr_iid: 136
split_from_mr_iid: 136
mr_iid: 137
---
Spec: `.slopkit/specs/steward-a-gate-that-cannot-open/SPEC.md` (spec MR !136, merged). Items 1, 2 and 4. The merged spec carries no **Delivery shape** section (`ebbf3ec` removed it); this split sizes it: three scripts/tests, no product code, no subsystem — one task MR.

**Outcome:** three gates stop spending wall clock proving a known negative, and each names the reason instead.

1. **Integration `[12]`** (`tests/workflow.integration.ts`): before the 900 s wait, a pure `mergeGateBlockers({ humanApprovalPossible, settingsReadable })` decides whether `mr_merge` can succeed in this fixture. On the CI `test-*` project it cannot — `human::approved` is written only by a person pressing Approve (`src/tools/core/gitlab-actions.ts:496`) — so `[12]` prints `not testable here: …` in seconds and records a **skip**. `KIT_INTEGRATION_HUMAN_MERGE=1` keeps today's `waitFor` unchanged.
2. **The skip needs a third outcome.** `record()` (`:98`) and the summary (`:1072`, `Passed: ${checks.length - failed.length}`) know only pass/fail, so a skip recorded as passing reads as proof. Add `recordSkip` + `checkTotals`, a `Skipped:` column, and a closing line that stops saying "All checks passed" when anything skipped. §4/"Not in this spec" says NOT to depend on `!126`'s branch: write the helper here.
3. **After the skip, prove the reason, not a timeout:** read the MR's last `kit-developer` note and record the gate's `not_human_approved` answer. Missing note → skip only, and say no answer was seen.
4. **`--dry-run` probes the token** (`scripts/cleanup-projects.ts:123`, `scripts/remove-archived-projects.ts:119`): both `continue` before any request, so a dry run never exercises a permission. Add one `GET /projects/:id` on the first target before the loop: success → `probe: token can read <path> (access_level=<n>)`; `403` → `probe: token cannot read <path> — the token, not the selection, is the problem` and `failed = 1`, so `--dry-run` exits 1. Still zero archive/delete calls.
5. **The page guard becomes a job** (`.gitlab-ci.yml`): GitLab pins `after_script` to `allow_failure`, so the `steward-review` guard (`:500-530`) can only warn — job `79844` exited success and then printed `ERROR: MISSING` three minutes later. Move it to a new `steward-page` job in `maintenance`, `needs: []`, `when: always` on the `KIT_RUN_MAINTENANCE=1` schedule, backed by a new `scripts/assert-steward-page.ts` (`--date`, `--wait-s`, default 1800 — 184 s of guard is shorter than a normal run). Delete the `after_script` block; do not keep two copies of one check.

**Acceptance:** on the fixture, `[12]` finishes in seconds with the reason line and the summary reads `Total: N | Passed: N-2 | Skipped: 2 | Failed: 0`; a unit test covers `mergeGateBlockers` for both inputs; a `fetchImpl` 403 stub reproduces the dry-run exit 1 offline while the existing dry-run tests still pass; with `steward-review` green and no page, the pipeline is red on `steward-page` alone and a 404 for the whole window exits 1 while a first-attempt 200 exits 0 without sleeping. `src/ci/steward-job.test.ts` moves with the guard (fake-fetch cases over `scripts/assert-steward-page.ts`) and gains an assertion that `steward-review` has **no** `after_script:`.

**Not here:** spec item 3 (guardian evidence, no code). `!126`'s `mergeGateConfig` collapse and any widening of `GITLAB_CLEANUP_TOKEN` stay out; `!135`'s wording about the guard's failure is updated only if it merges before this does.

**Files:** `tests/workflow.integration.ts`, `scripts/cleanup-projects.ts` (+ test), `scripts/remove-archived-projects.ts` (+ test), `scripts/assert-steward-page.ts` (new, + test), `src/ci/steward-job.test.ts`, `.gitlab-ci.yml`.

**Not final until a human moves this to `status::ready`.**
