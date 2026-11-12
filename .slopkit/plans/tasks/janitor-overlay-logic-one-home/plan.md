---
title: One home for the GitLab overlay's logic
status: "status::draft"
kind: task
source_mr_iid: 198
mr_iid: 198
---
# The overlay's rules live in the file GitLab loads, and the suite reads that file

**Outcome:** the status read, page classification, human action table, diffs
reset, and legacy job-name test exist once, in the classic script GitLab
inlines. The node suite loads that shipped file and asserts it, so a green run
describes shipped behaviour. The TypeScript twin and its five logic test blocks
are gone; the assertions about the Haml slots stay.

## Problem and evidence

`src/overlay/kit-logic.ts` holds the overlay's pure rules and only its own test
imports it — `grep -rn kit-logic` finds `src/overlay/kit-logic.test.ts` and
nothing else. The copy GitLab runs sits inside
`gitlab-overlay/overlay/app/views/kit/kit-ui.js` (406 lines), inlined by
`gitlab-overlay/overlay/app/views/kit/_boot.html.haml` as
`javascript_tag raw(kit_js.read)` under the `@kit_ui_booted` guard. No test
reads that file's rules.

The two have already drifted. `src/overlay/kit-logic.ts:37-42` matches
`/-/issues/N` before `/issues/N`, and its test asserts the first form. The
shipped `parsePage` in `kit-ui.js:27-35` matches only `/issues/N`, so a real
issue page at `/<group>/<project>/-/issues/N` is classified `other` and the
design pane offers the generic "Approve the plan on the merge request for this
work." Five `describe` blocks pass today against behaviour the deployed overlay
does not have.

Also verified: the five rules are all present in `kit-ui.js` today (status table
and `parseStatus` at :5-25, `humanActions` at :39, `leaveDiffsLayout` at :344,
the `kit:agent:` prefix test at :235), so the move has a source of truth on both
sides; the ConfigMap script (`scripts/kit-overlay-configmap.sh:7-10`) tars the
whole `gitlab-overlay/overlay` tree and the live script copies the whole
`app/views` tree, so a new file needs no list.

## In scope

- One classic script in the overlay tree beside the UI, carrying the five rules
  and publishing them under a single namespaced global. No `export`, no module
  syntax, because the boot partial inlines it as a classic script.
- The UI script calls that global and keeps no private copy of the five rules.
  It keeps its DOM and network work.
- The boot partial inlines the logic script before the UI script, inside the
  existing once-per-request guard.
- Page classification adopts the twin's `/-/issues/N` match alongside
  `/issues/N`.
- The node test loads the shipped logic file with a minimal fake global and
  asserts the five rules. The twin and its five logic `describe` blocks are
  deleted. The Haml-slot assertions in the same file stay.

## Out of scope

- The action table's semantics, the status vocabulary, and the workflow rule it
  encodes (no Approve button at `status::ready-for-review`).
- DOM mounting, fetch calls, and transcript rendering: still untested.
- Any build step, bundler, transpiler, or dependency for the overlay.
- The Helm values, the ConfigMap script, and how the overlay deploys.
- The near-identical `templates/child/` and `project-template/` pair and their
  drifted CI variable docs.

## Risks and unknowns

- **A page that inlines the UI without the logic throws on first use.** The boot
  partial is the only inliner today. Check: both slots (`sidebar` and reports
  pane) render on one page and no console error appears; the guard still sets
  `@kit_ui_booted` once. Fallback: the logic script must not be guarded
  separately in a way that could skip while the UI runs.
- **Global namespace collision.** GitLab's page carries many globals. Check: the
  chosen name does not appear in `gitlab-overlay/` or upstream view partials
  under `gitlab-overlay/overlay/app/views`. Fallback: pick a `__kit*` prefixed
  name, matching `window.__kitUiBooted`.
- **Silent semantic loss in the move.** The "no Approve at ready-for-review"
  rule exists because of a workflow decision, recorded in a comment in the twin.
  Check: the reason travels with the moved code; a reviewer can read it in the
  shipped file. Fallback: keep the comment verbatim beside the action table.
- **The shipped file's load path is proven only at deployment.** A typo in the
  boot partial hides until a deployed GitLab renders. Check: read the boot
  partial diff and confirm the filename matches the file on disk; the live
  overlay script copies the views tree unchanged.
- **The shipped classifier's URL form.** Check: the test pins
  `/<group>/<project>/-/issues/N`; reverting the pattern to `/issues/N` alone
  must fail the suite. Fallback: none needed — this is the defect being fixed.

## Dependencies

None. Single MR, no ordering against other work.

## Approach

Move the five pure functions into a classic script in the overlay tree, wrapping
them in one IIFE that assigns a single namespaced global, with the status table
and the ready-for-review rationale comment travelling with them. `kit-ui.js`
reads them off that global instead of defining them; the boot partial inlines
the logic file first under the existing guard. The test file keeps its Haml-slot
cases and replaces the five logic blocks with ones that read the shipped script
through the same `import()` shape the suite already uses, passing a fake global
object, and then assert the returned values.

Rejected: generating the shipped script from the TypeScript module. The overlay
has no build step and the boot partial inlines a classic script; that trades a
duplicate for a transpiler dependency. Rejected: deleting the twin with no test,
which leaves the rules unproved and would not have caught the issue-URL drift.

## Acceptance criteria

- An overlay on a real issue page (`/<group>/<project>/-/issues/N`) classifies
  the page as an issue with iid `N`, and the design pane no longer offers the
  merge-request fallback copy there.
- A merge-request page still classifies as a merge request with its iid, and any
  other page still classifies as `other` with no iid.
- The overlay reads the `status::*` label from a label list and reports none
  when the list carries none.
- The human action table is unchanged: at `status::draft` it offers approve and
  request-changes; at `status::ready-for-review` request-changes only; at
  `status::blocked` unblock only; at any other status no action; and the
  ready-for-review rationale is still stated beside it.
- Opening the Agents tab resets GitLab's diffs chrome exactly as before: tab and
  action set to `kit-agents`, view container reset, rapid diffs hidden, toggle
  hidden, tab-change emitted; no `mrTabs` is a no-op.
- The legacy `kit:agent:` job-name test keeps its answer.
- One file under the overlay tree holds those rules; `src/` holds no second
  copy, and the suite exercises the overlay file rather than a twin.
- A page that renders both overlay slots inlines the scripts once, in the order
  logic then UI.

## Proof

- `npm run check:types`, `npm test`, and `npm run lint` pass.
- The new test fails when the shipped classifier is temporarily reverted to
  `/issues/N` only, then passes again — recorded in the MR.
- The boot partial and `kit-ui.js` read in the MR show logic before UI under one
  guard, and the inlined filename exists in the overlay tree.
- `scripts/kit-overlay-configmap.sh` still tars the new file with no edit
  (diff shows only the overlay tree change).

## Open decisions

None. The boot partial is the only inliner and the action semantics are fixed.
