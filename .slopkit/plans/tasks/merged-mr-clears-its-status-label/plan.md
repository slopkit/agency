---
title: A merge clears its status label, and the stall tracker names merged MRs that kept one
status: "status::draft"
kind: task
parent: record-that-does-not-outlive-the-work
spec: steward-proofs-that-outlive-their-subject
source_mr_iid: 140
split_from_mr_iid: 140
mr_iid: 142
---
Spec: `.slopkit/specs/steward-proofs-that-outlive-their-subject/SPEC.md` item 2 (spec MR !139). Epic: `.slopkit/plans/epics/record-that-does-not-outlive-the-work/plan.md`, Task A. Starts from `main`; nothing blocks it.

**Outcome:** a merged MR carries no `status::*` label, and the nightly stall report names merged MRs that escaped with one. No new red job.

**Defect it fixes.** `!137` merged `2026-11-05T19:28:21Z` still carries `human::approved,kit::task,status::blocked`; `!133` merged on 11-04 still carries `status::deploy-approved`. Job `80007` read six open MRs and reported neither, because a report that lists only open MRs cannot see a label swallowed on a closed one. `ROUND_STATUSES` counts `status::*` label events, so such a record is input to the round budget, and it claims the one state only a human should lift.

## Three fixes, one shape

1. **The marker caller** (`src/tools/core/gitlab-actions.ts`) strips `status::*` after a successful merge.
2. **The relay** (`relay/server.ts`) does the same for a merge that happens in the console, but in the event-driven path, which knows no merge *happened* unless it reads the MR.
3. **The nightly report** (`scripts/report-stalled-merges.ts` + `src/integration/stall-issue.ts` + one new client method) names the ones that already escaped.

Fix 1 is where the bug lives. Fix 2 is a bonus path and must not turn a webhook into a network round trip for every closed MR. Fix 3 is the alarm and the regression record.

**Files:** `src/tools/core/gitlab-actions.ts`, `relay/server.ts`, `src/gitlab/client.ts`, `src/integration/stall-issue.ts`, `scripts/report-stalled-merges.ts`; tests `src/tools/gitlab-actions.test.ts`, `src/gitlab/client.test.ts`, `src/integration/stall-issue.test.ts`, `relay/server.test.ts`, and a new `scripts/report-stalled-merges.test.ts` beside `scripts/cleanup-projects.test.ts`.

**Shared strip predicate.** `isStatusLabel(label)` / `withoutStatusLabels(labels)` live in `src/gitlab/labels.ts` beside `parseMrStatus`, so the tool and the relay cannot drift on "what counts as a status". Filter on the `status::` **prefix**, never on `ROUND_STATUSES` (`src/gitlab/status-machine.ts:34`). That constant lists five statuses, while `draft` and `blocked` are labels too.

## A1. The merge strip

`src/tools/core/gitlab-actions.ts`, on the successful branch (the `try { … mergeMergeRequest … }` block ending at the `return { merged: merged.state === "merged", webUrl: merged.web_url }` near `:555`):

- Only when `merged.state === "merged"`, write back the same label list minus every `status::` label, via the existing `gitlab.updateMergeRequest(mrIid, { labels })`.
- **Source the list from `labels`, not `mr.labels`.** The gate already computed `labels` at `:478` (`mr.labels`, or `ctx.getCurrentLabels()` when an explicit `mrIid` argument was passed, the same list the gate itself judged). Stripping a different list than the gate read could resurrect or drop a label nobody looked at.
- **Re-read after the merge, in the same step.** The merge webhook landing mid-step is not fiction: it is what runs `reconcileMergeApproval`, and a stale list written afterwards removes `human::approved`, the one label the record must keep and the one the relay refuses to invent. So the post-merge write is `getMergeRequest` → `withoutStatusLabels(mr.labels)` → `updateMergeRequest`, all inside the strip's `try`. Two extra calls on the merge path, both free of consequence when they fail; correctness outranks the call count. The old instruction to "reuse `mr.labels` and do not re-read" is withdrawn for this reason.
- Keep `human::approved`, every `kit::*` label, and any human label.
- Wrap the re-read, the filter and the write in their own `try`/`catch`: on failure log one line (`merge: status labels not cleared (…)`) and still return `{ merged: true }`. A label write never turns a successful merge into a red tool call.
- Doc comment records that merging is the last act, so a same-turn `mr_set_status` would re-add a label. The fix is the comment, not a lock; A3's tracker pass is the alarm.
- Named risk, in the comment: `updateMergeRequest({ labels })` writes the whole list this process read. A human label edit landing between the re-read and the write is lost. The window is one call on an already-merged MR; a label-events round trip buys nothing.

## A2. The relay mirror

`relay/server.ts`, the `action === "merge"` branch (`:1895`): the same strip, so a console merge and a `mr_merge` leave the same record.

- **Do not hang it on `defaultSetHumanApproval` (`:939`).** That function is shared with the `approved`/`unapproved` path (`:2117`), which runs on a live MR where the status label is the state. Stripping there would erase the status of every MR a human approves. The epic points at `:939`; the code says that seam is wrong, and the acceptance line is "no `status::*` label on a merged MR", not a particular call site.
- **Gate on the event first.** `merge_request` carries `attrs.action`. Strip only when `action === "merge"` and the pushed state is terminal: `attrs.state === "merged"`, or `attrs.merged_at != null` when state is absent. A closed MR with a `status::*` label is not a merge and must not be stripped.
- **Read, then write.** `attrs.labels` is a webhook snapshot that may predate the merge-time approval mirror, and writing it back would drop `human::approved`. Reuse `ctx.readMr ?? defaultReadMr` (`:920`) for the current labels, then write `withoutStatusLabels(mr.labels)`.
- **Best-effort, and ordered.** Put the strip inside the existing `if (ctx.apiToken) { try { … } catch { … } }` block that wraps `reconcileMergeApproval` (`:1905`), after that call, so the mirror is written first. Re-read inside the strip, then filter and write. A read or write failure logs `relay: merge status labels not cleared project=… mr=!… (<message>)` and continues. The label is a record about a merge that already happened, and the split/documenter wake below must not be delayed or skipped. The comment should say why the order matters: these are two writes on a merged MR, and the strip must not remove `human::approved`.
- For tests, add `deps.writeMergeLabels` (or reuse `setHumanApproval` with an explicit `labels` list) so `relay/server.test.ts` can assert the labels argument instead of stubbing `gitlabForProject`.
- Note in the comment: the strip produces a second `label_update` webhook on a merged MR; today that resolves no state role, so it dispatches nobody. If `merge` ever consults `hasKitOrStatusLabelChange`, this becomes a loop, the same caveat the approval mirror already carries.

## A3. The nightly pass

- `src/gitlab/client.ts`: new `listMergedMergeRequests({ updatedAfter, perPage })`, one page, `state=merged&updated_after=…&per_page=100&page=1`, mapped like the other listings (`labels: mr.labels ?? []`). `listMergeRequestsByLabels` hard-codes `state=opened` and `countMergeRequestsMergedSince` (`:564`) is `per_page=1` for the `x-total` header, so neither can serve.
- `src/integration/stall-issue.ts`: `StallIssueOpts` gains a required `mergedWithStatus: readonly number[]` (required like `read`/`mergedSince`, so a caller cannot forget it). `bodyFor` renders a `Merged with an open status label:` section between the stall lines and the read footer, and, the part the epic left implicit, `bodyFor` gets a **second marker** beside the stall key: `<!-- merged-with-status:133,137 -->`, which `issueAlreadyRecords` starts matching alongside `<!-- stalls:… -->`. Without it the digest guard short-circuits to `unchanged` and the section can move or vanish without the description following. Keep the section **out of `stallDigest`'s key**: a stale merged MR is hygiene, not a stall, and must not keep the tracker open past the stalls it exists for (`syncStallIssue`'s close path stays keyed on stalls alone).
- `scripts/report-stalled-merges.ts`:
  - Guard on `recordedScan().at` as today. For each MR from `listMergedMergeRequests`, print `merged-with-status <iid> <labels>` when `mr.labels.some(isStatusLabel)`; collect the iids.
  - Pass them to `syncStallIssue` as `mergedWithStatus`.
  - **Rides the existing comment; do not create one.** `syncStallIssue` comments only when the *stall* key changed. A change in merged-with-status alone updates the description and comments nothing, which is the "trace-only on a zero-stall night" rule the spec asks for. Do not add a second comment trigger.
  - **Extract `main`.** The file currently runs at module load (top-level `process.argv`/`process.exit`) and is not importable. Give it the established shape (`export async function main(args, env, deps)` with a `if (import.meta.main)`-style tail like `scripts/cleanup-projects.ts`) so the new test can call it. That refactor is in scope because A4 needs it, and nothing else in the file changes.
  - No `lastScan` marker means no pass at all. "Since the last scan" with no scan is an unbounded read this guard forbids.
  - A read failure logs (`merged-with-status unreadable (…): treating as none`) and yields an empty list; the job never goes red.

## A4. Tests

- `src/tools/gitlab-actions.test.ts`, beside the `not_human_approved` case (`:535`, the existing `mergeGitlab()` fake already stubs `updateMergeRequest`): a merged MR whose re-read carries `status::blocked` produces `updateMergeRequest(3, { labels: "human::approved,kit::task" })` written **after** `mergeMergeRequest`; a second case where the re-read carries `human::approved` added by the merge webhook keeps it; a throwing label update still returns `merged: true`.
- `relay/server.test.ts`: `action=merge` + `state=merged` writes the stripped list; `action=merge` with an MR read showing `status::deploy-approved` also strips; `action=close` writes nothing; a failing read leaves the dispatch intact.
- `src/gitlab/client.test.ts`: `listMergedMergeRequests` beside the count test, with the stub fetch: URL carries `state=merged`, `updated_after`, `per_page=100&page=1`; labels map to `[]` when absent.
- `src/integration/stall-issue.test.ts`: `bodyFor` renders the section and the `merged-with-status` marker; a description whose stall key matches but whose merged list differs is **not** `unchanged`.
- `scripts/report-stalled-merges.test.ts` in the `cleanup-projects.test.ts` shape, using the two real records (`!133`, `!137`) as fixtures: the `merged-with-status` line for each, nothing without a scan marker, exit 0 either way, and a merged-MR read failure still exiting 0.

**Unaffected by construction:** `stalledApprovedMerges` reads label *events*, and `listMergeRequestsByLabels` reads `state=opened`, so a merged MR cannot re-enter the stall report through this change.

## Done when

- The unit test fails if the label strip is removed, and fails if the strip writes a stale list that drops `human::approved`.
- A `mr_merge` of an MR carrying `status::blocked` leaves no `status::*` label behind; so does a merge from the GitLab console.
- The tracker names `!133`/`!137`-shaped records when a scan marker exists, updates its description without opening a new comment, and exits 0.

## Out of scope

- Backfilling `!133`/`!137`: the tracker names them once, they are the fixture, and the label list a merged MR returns does not shrink on its own.
- Making a pending same-turn `mr_set_status` impossible. Commented, not locked; A3 is the alarm.
- Promoting the tracker pass to a red gate. It stays green by design.
