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

## Verified detail (planner pass, 2026-11-06)

Line references above were read against `main` while planning; each is a signpost,
not a requirement.

**Task A, `src/tools/core/gitlab-actions.ts`.** The successful branch is the
`try { … mergeMergeRequest … return { merged: merged.state === "merged", … } }`
block near `:548`. The strip happens only when `merged.state === "merged"` and only
inside its own `try`/`catch`: a `updateMergeRequest` failure logs one line
(`merge: status labels not cleared (…)`) and still returns `{ merged: true }`.
Reuse the label list the gate already holds on `mr.labels`; do not re-read the MR.
Keep `human::approved` and every `kit::*` label — only `status::*` is dropped.
`ROUND_STATUSES` (`src/gitlab/status-machine.ts:34`) lists five statuses, not all
`status::*` names (`draft` and `blocked` are labels too), so filter on the
`status::` prefix, never on that constant.

**Task A, `relay/server.ts`.** `defaultSetHumanApproval` (`:939`) is the existing
"rewrite the label list" call in the relay and runs on the merge path after
`reconcileMergeApproval`; it is the natural place to also drop `status::*`, so the
console and `mr_merge` produce the same record. Note the ordering in the doc
comment: the approval mirror and the status strip are two writes on the merged MR
and the strip must not remove `human::approved`. If a cleaner seam turns up at
implementation time (a single post-merge label write), take it — the acceptance
line is "no `status::*` label on a merged MR", not a particular call site.

**Task A, `scripts/report-stalled-merges.ts`.** `recordedScan(description)` returns
`{ scanned, at } | null` from the tracker description; `null` means no pass. The
listing primitive does not exist yet: `listMergeRequestsByLabels` hard-codes
`state=opened`, and `countMergeRequestsMergedSince` (`src/gitlab/client.ts:564`) is
`per_page=1` for `x-total`. Add one method — `listMergedMergeRequests({ updatedAfter,
perPage })` → one page, `state=merged&updated_after=…&per_page=100&page=1`, mapped
like the other listing (`labels: mr.labels ?? []`) — and unit-test it in
`src/gitlab/client.test.ts` with the stub fetch, beside the count test. The script
then prints `merged-with-status <iid> <labels>` per hit and hands the hits to
`syncStallIssue` as a new `StallIssueOpts` field (e.g. `mergedWithStatus: readonly
number[]`, required like `mergedSince`), whose `bodyFor` renders a
`Merged with an open status label:` section. It stays out of `stallDigest`'s key:
a stale merged MR is a hygiene line, not a stall, and must not keep the tracker
open past the stalls. A read failure logs and yields an empty list; the job still
exits 0.

**Task A, tests.** `src/tools/gitlab-actions.test.ts` beside the
`not_human_approved` case (`:535`) — the strip is observable through the fake
`updateMergeRequest` call, so the assertion is on the labels argument, and a
throwing stub still returns `merged: true`. `relay/server.test.ts` for the mirror.
Script coverage goes beside `scripts/cleanup-projects.test.ts` in the established
shape (`export function main(args, env, deps)` + a `scripts/<name>.test.ts` that
calls it, not bare top-level `process.argv`).

**Task B, `scripts/report-pipeline-scope.ts`.** Same shape: exported `main`/
`renderScope`, injectable `fetch`/deps, a test file beside it. The anchor reader
scans `.gitlab-ci.yml` lines after `&code_changes` for `- <glob>` entries until the
first line that is neither a list item nor more-indented than the anchor, and
returns `null` on any surprise (missing anchor, zero globs). `integration` is
`unknown` when the compare fails *or* the anchor cannot be read — one word for both
means a reader never has to guess which half broke; the message says which.
`from` falls back to the merge-base only when `CI_COMMIT_BEFORE_SHA` is absent or
all zeroes.

**Task B, `.gitlab-ci.yml`.** `pipeline-scope` sits beside `stalled-merges`
(`:413` onward): `.test_node` base, `stage: maintenance`, `needs: []`, the group
token as `GITLAB_TOKEN`, `GITLAB_HOST: gitlab.techtailors.net`,
`rules: if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE !=
"schedule"` with `when: always`. `when: always` on a non-schedule default-branch
pipeline is what makes it run on the very pushes whose other jobs were skipped —
which is the point. The `test-integration-main` comment (`:258`) gets one sentence
recording the decision.

## Risks and what keeps them small

- **A strip that races a human label edit.** `updateMergeRequest({ labels })`
  writes the whole list this process read; an edit landing in between is lost. The
  window is one call on an already-merged MR, where nobody is editing, and the
  alternative (a label-events API round trip) buys nothing. Named in the code
  comment rather than mitigated.
- **The merge path gains a network call.** It is inside its own `try` and cannot
  fail the merge; worst case the MR keeps its label and the nightly report names it.
- **Green-pipeline work or quota.** `pipeline-scope` runs `npm ci` via `.test_node`
  on every code merge to `main`. Accepted: the same push already runs `test-node`.
  A lighter `image:` without the npm install is the fallback if the added minutes
  matter, not the starting point.
- **Anchor parsing drift.** Reading the anchor is a heuristic; if it ever yields
  nothing the line says `unknown (anchor not found)`, which is still legible and
  still green. The failure mode is a vague line, not a wrong claim of `expected`.
- **Two tasks touching `scripts/`.** Disjoint files; nothing in A imports B.

## Delivery shape

- Size: medium. Two tasks, disjoint files, either order. Task B carries the only
  open decision, and it does not block task A.
- No milestone file: neither task is a multi-subsystem programme on its own.
- Verification for both is the unit/script tests plus one real run: A's next merge
  leaves no `status::*` label, and the tracker prints a `merged-with-status` line
  for `!133`/`!137` on its next scan with a marker. B's first default-branch
  pipeline prints exactly one `scope:` line; a docs-only push says
  `integration=skipped`.
