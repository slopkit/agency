---
title: The default-branch pipeline prints one line naming the tests it skipped and why
status: "status::draft"
kind: task
parent: record-that-does-not-outlive-the-work
spec: steward-proofs-that-outlive-their-subject
source_mr_iid: 140
split_from_mr_iid: 140
mr_iid: 143
---
Spec: `.slopkit/specs/steward-proofs-that-outlive-their-subject/SPEC.md` item 3 (spec MR !139). Epic: `.slopkit/plans/epics/record-that-does-not-outlive-the-work/plan.md`, Task B. Starts from `main`; nothing blocks it, and nothing here overlaps Task A's files.

**Outcome:** every default-branch non-schedule pipeline prints exactly one `scope:` line saying whether integration tests were expected or skipped, and why. The job never goes red.

**Defect it fixes.** `16644` (`7289f5b7`, 11-05 07:35) is the only successful `main` push pipeline in the window and it ran `kit:assert-secrets`, `deploy` and `wait` and nothing else — no `test-node`, no `test-integration-main`. It cannot be told apart from a pipeline that decided nothing needed testing. The rules explain it (`test-integration-main`, `.gitlab-ci.yml:266`): `changes: *code_changes` against a diff the trace does not show.

**The decision.** `.gitlab-ci.yml:246`/`:252` already choose not to red on an absent expensive half, and this task keeps that: a docs-only `main` is allowed to be green, and the skip becomes legible. A red on every docs merge teaches people to ignore red. The alternative — docs-only `main` must not be green — needs a follow-up spec replacing the rule, not this change.

**Files:** `.gitlab-ci.yml`, new `scripts/report-pipeline-scope.ts`, new `scripts/report-pipeline-scope.test.ts`.

## B1. The job

`.gitlab-ci.yml`, beside the other maintenance jobs (`stalled-merges`, `:413` onward):

- `extends: .test_node`, `stage: maintenance`, `needs: []`.
- `GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN`, `GITLAB_HOST: gitlab.techtailors.net`.
- `script: node --experimental-strip-types scripts/report-pipeline-scope.ts`.
- `rules: if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"`, `when: always`. `when: always` on a non-schedule default-branch pipeline is what makes it run on the very pushes whose other jobs were skipped — that is the point.

Accepted cost: `npm ci` via `.test_node` on every code merge to `main`; that push already runs `test-node`. A lighter `image:` without the npm install is the fallback if the added minutes matter, not the starting point.

## B2. `scripts/report-pipeline-scope.ts`

Modelled on `report-stalled-merges.ts`: exported `main`/`renderScope`, injectable `fetch`/deps, no bare top-level `process.argv`.

- `from` = `CI_COMMIT_BEFORE_SHA` when it is present and not all zeroes, else `GET /projects/:id/merge_base?refs[]=<default>&refs[]=<CI_COMMIT_SHA>` — a force-push and a normal push are one code path.
- `GET /projects/:id/repository/compare?from=<from>&to=<CI_COMMIT_SHA>&per_page=100`; collect `diffs[].new_path` and `diffs[].old_path`.
- Read the `&code_changes` anchor **from `.gitlab-ci.yml` itself**: a small, throw-free line scanner over the anchor block — the `- <glob>` list items that follow `&code_changes` until the first line that is neither a list item nor more indented than the anchor. No YAML dependency (`package.json` is `pg`, `valibot` and the runtime client); never a copied list, so the script cannot drift from the rules it reports on. Returns `null` on any surprise (missing anchor, zero globs).
- Print exactly one line:
  - `scope: source=push from=<sha> to=<sha> files=<n> code_paths=<n> integration=expected`
  - `… integration=skipped (no code_changes path in <n> files)`
  - `… integration=unknown (compare failed: <message>)` — or `integration=unknown (anchor not found)`. One word for both halves means a reader never guesses which broke; the message says which.
- Exit 0 in all three. A scope report that cannot read is unknown, not a failure.

## B3. One sentence in the rule comment

The `test-integration-main` rule comment (`:258`) gains one sentence recording the decision in B's header.

## B4. Tests

`scripts/report-pipeline-scope.test.ts`: the three lines, the zero-sha push falling back to merge-base, and `integration=unknown (anchor not found)` when the anchor parse fails.

**Done when:** `pipeline-scope` runs on a default-branch non-schedule pipeline and prints one `scope:` line; a docs-only push prints `integration=skipped (…)`; a compare failure prints `integration=unknown (…)` and exits 0; the next green `main` pipeline names what it skipped.
