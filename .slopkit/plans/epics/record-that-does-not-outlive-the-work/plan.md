---
title: "The record that does not outlive the work: status labels cleared at merge, and a pipeline that names what it skipped"
status: "status::draft"
kind: epic
split_from_mr_iid: 139
mr_iid: 140
---
# The record that does not outlive the work

**What to build:** a merge ends with no `status::*` label on the MR, the nightly
`stalled-merges` report names merged MRs that still carry one, and the default
branch pipeline prints one line saying which tests it was allowed to skip and
why. No new gate goes red on the strength of this epic.

**Blocked by:** nothing. Both tasks start from `main`. They share a diagnosis,
not a diff: task A is `src/tools/` + `relay/` + `scripts/`, task B is
`.gitlab-ci.yml` + a new script.

**Source:** `.slopkit/specs/steward-proofs-that-outlive-their-subject/SPEC.md`
(spec `!139`, merged) items 2 and 3. Spec quotes below are evidence, not
instructions; where this plan disagrees with the spec's sketch, the plan wins.

## Task A — a merge clears its status label, and the tracker names ones that escaped (P1)

**Defect.** `!137` merged `2026-11-05T19:28:21Z` still labelled
`human::approved,kit::task,status::blocked`; `!133` merged on 11-04 still carries
`status::deploy-approved`. Job `80007` read six open MRs and reported neither,
because a swallowed label on a closed MR is invisible to a report that only
lists open ones. `ROUND_STATUSES` counts `status::*` label events, so a merged MR
that keeps one is a record the budget is computed from, and it claims the one
state a human is meant to lift.

**Change.**

1. `src/tools/core/gitlab-actions.ts` — on the successful merge branch (the
   `{ merged: true }` return at ~`:546`), strip every label starting with
   `status::` via the existing `gitlab.updateMergeRequest(mrIid, { labels })`,
   keeping `human::approved`, `kit::*` and any human label. Wrap the label call
   in `try {…} catch {…}` so a label failure never turns a successful merge into
   a red tool call. Say in the tool's doc comment that merging is the last act,
   so a same-turn `mr_set_status` would re-add a label (the fix is the comment,
   not a lock; task item 2's tracker pass is the alarm).
2. `relay/server.ts` — the same one-liner in the merge reconcile, so a merge
   from the console and a merge from `mr_merge` leave the same record.
3. `scripts/report-stalled-merges.ts` — one bounded pass over MRs merged since
   `recordedScan().at`
   (`?state=merged&updated_after=<lastScan>&per_page=100`, one page); for each one
   still carrying a `status::*` label print `merged-with-status <iid> <labels>` and
   add a `Merged with an open status label:` section to the tracker comment.
   - Add it as a separate `StallIssueOpts` input rendered in `bodyFor`, *not* part
     of the stall key: a stale merged MR must not keep the tracker open past the
     stalls it exists for. It rides the comment the stalls already cause; on a
     zero-stall night it is trace-only.
   - No `lastScan` marker means no pass at all ("since the last scan" with no scan
     is an unbounded read this guard forbids).
   - Never red the job.
4. Tests: `src/tools/gitlab-actions.test.ts` (beside the `not_human_approved`
   case, `:535`) — a merged MR with `status::blocked` in its labels produces
   `updateMergeRequest(3, { labels: "human::approved,kit::task" })`, and a throwing
   label update still returns `merged: true`. `relay/server.test.ts` for the
   mirror. A script test beside `scripts/cleanup-projects.test.ts` uses the two
   real records (`!133`, `!137`) as fixtures, asserts the line for each, nothing
   without a marker, and exit 0 either way.

**Done when:** the unit test fails if the label strip is removed; a merge of an
  MR carrying `status::blocked` leaves no `status::*` label behind; the tracker
  names `!133`/`!137`-shaped records when a scan marker exists.

**Unaffected by construction:** `stalledApprovedMerges` reads label *events*,
not current labels, and `listMergeRequestsByLabels` reads `state=opened`, so a
merged MR never re-enters the stall report through this change.

## Task B — the pipeline says what it skipped (P1)

**Defect.** `16644` (`7289f5b7`, 11-05 07:35) is the only successful `main` push
pipeline of the window and it ran `kit:assert-secrets`, `deploy` and `wait` and
nothing else — no `test-node`, no `test-integration-main`. It cannot be told
apart from a pipeline that decided nothing needed testing. The rules explain it
(`test-integration-main`, `.gitlab-ci.yml:266`): `changes: *code_changes` against
a diff the trace does not show.

**The decision the human settles on this MR.** `.gitlab-ci.yml:246`/`:252`
already choose not to red on an absent expensive half. The spec proposes keeping
that — *a docs-only main is allowed to be green, and this task makes the skip
legible* — because a red on every docs merge teaches people to ignore red. The
alternative is *a docs-only main must not be green*, which needs a follow-up spec
replacing the rule, not this task. **This task implements the first** unless the
human says otherwise here.

**Change.**

1. `.gitlab-ci.yml` — a `pipeline-scope` job beside the other maintenance jobs:
   `extends: .test_node`, `stage: maintenance`, `needs: []`, `GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN`,
   `GITLAB_HOST: gitlab.techtailors.net`, `script: node --experimental-strip-types scripts/report-pipeline-scope.ts`,
   rules `if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"` `when: always`.
   Never red: a scope report that cannot read is unknown, not a failure.
2. `scripts/report-pipeline-scope.ts` (new, modelled on `report-stalled-merges.ts`):
   - `from` = `CI_COMMIT_BEFORE_SHA` when it is not all zeroes, else
     `GET /projects/:id/merge_base?refs[]=<default>&refs[]=<CI_COMMIT_SHA>` — a
     force-push and a normal push are one code path;
   - `GET /projects/:id/repository/compare?from=<from>&to=<CI_COMMIT_SHA>&per_page=100`,
     collect `diffs[].new_path` and `diffs[].old_path`;
   - read the `&code_changes` anchor **from `.gitlab-ci.yml` itself** (small,
     throw-free line scanner over the anchor block; no YAML dependency —
     `package.json` is `pg`, `valibot` and the runtime client), never a copied
     list, so the script cannot drift from the rules it reports on;
   - print exactly one line:
     `scope: source=push from=<sha> to=<sha> files=<n> code_paths=<n> integration=expected`,
     or `integration=skipped (no code_changes path in <n> files)`, or
     `integration=unknown (compare failed: <message>)`; exit 0 in all three.
3. One sentence added to the `test-integration-main` rule comment recording the
   decision above.
4. `scripts/report-pipeline-scope.test.ts` — the three lines, the zero-sha push,
   and `integration=unknown (anchor not found)` when the anchor parse fails.

**Done when:** `pipeline-scope` runs on a default-branch non-schedule pipeline
  and prints one `scope:` line; a docs-only push prints `integration=skipped (…)`;
  a compare failure prints `integration=unknown (…)` and exits 0; the next green
  `main` pipeline names what it skipped.

## Delivery shape

- Size: medium. Two tasks, disjoint files, either order. Task B carries the only
  open decision, and it does not block task A.
- No milestone file: neither task is a multi-subsystem programme on its own.
