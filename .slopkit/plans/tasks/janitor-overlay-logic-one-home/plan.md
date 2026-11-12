---
title: One home for the GitLab overlay's logic
status: "status::draft"
kind: task
source_mr_iid: 198
mr_iid: 198
---
# The overlay's rules live in the file GitLab loads, and the suite reads that file

**Outcome:** the status vocabulary, status read, page classification, human
action table, diffs reset, and legacy job-name test exist once, in the classic
script the boot partial inlines. The node suite loads that shipped file and
asserts it, so a green run describes behaviour a deployed GitLab actually has.
The TypeScript twin and its five logic `describe` blocks are gone; the Haml-slot
assertions stay.

## Problem and evidence

`src/overlay/kit-logic.ts` holds the overlay's pure rules and only its own test
imports it: `grep -rn kit-logic` finds the test and nothing else. The copy GitLab
runs sits inside `gitlab-overlay/overlay/app/views/kit/kit-ui.js` (406 lines),
inlined by `_boot.html.haml` as `javascript_tag raw(kit_js.read)` under the
`@kit_ui_booted` guard. No test reads that file's rules.

The two have already drifted. The twin matches `/-/issues/N` before `/issues/N`;
the shipped `parsePage` matches only `/issues/N`, so a real issue page at
`/<group>/<project>/-/issues/N` classifies as `other` and the design pane offers
the generic "Approve the plan on the merge request for this work." Five
`describe` blocks pass today against behaviour the deployed overlay does not
have, which makes the suite a claim about a module nobody runs.

Verified while planning:

- All five rules are present in `kit-ui.js` today: the status table and
  `parseStatus` at the top, `parsePage`, `humanActions`, `leaveDiffsLayout`
  just above `showAgentsTab`, and the `kit:agent:` prefix test inside
  `isAgentJob`. The move has a real source on both sides and invents no
  behaviour.
- The ConfigMap script tars the whole `gitlab-overlay/overlay` tree and the live
  overlay script copies the whole `app/views` tree, so a new file needs no list
  edited.
- `.oxlintrc.json` ignores `gitlab-overlay/overlay/**`, so the shipped script
  gets no lint and no type check. The suite is the only automated guard it will
  have.
- Both overlay slots render `kit/boot` (`_sidebar_weight.html.haml` and
  `_reports_tab_pane.html.haml`), so the boot partial really can be reached
  twice on one page and the guard really matters.

## In scope

- One classic script in the overlay tree beside the UI, carrying the status
  vocabulary and the five rules, and publishing them under a single global. No
  `export`, no module syntax, because the boot partial inlines a classic script.
- The UI script reads that global and keeps no private copy of the rules, of the
  action table, or of the status vocabulary. It keeps its DOM and network work.
- The boot partial inlines the logic script before the UI script, inside the
  existing once-per-request guard.
- Page classification accepts `/-/issues/N` as well as `/issues/N`.
- The UI reports a missing rules global with one named console error and mounts
  nothing, rather than throwing halfway through a mount.
- The node test loads the shipped logic file, asserts the rules, asserts the
  shipped vocabulary equals the repo's `STATUS`, and reads the boot partial to
  prove the inline order and the on-disk filenames. The twin and its five logic
  `describe` blocks are deleted; the two Haml-slot cases stay and every
  assertion they carried keeps a home in the new blocks.

## Out of scope

- The action table's semantics, the status strings, and the workflow rule it
  encodes (no Approve button at `status::ready-for-review`).
- DOM mounting, fetch calls, and transcript rendering: still untested.
- Any build step, bundler, transpiler, or dependency for the overlay, and any
  new lint or type-check coverage for `gitlab-overlay/`.
- The Helm values, the ConfigMap script, and how the overlay deploys.
- README, CHANGELOG, and public docs: the documenter owns those after merge.
- Verifying the deployed GitLab renders the pane. This MR makes the file the
  suite reads the file that ships; watching a preview instance is a human step
  after the ConfigMap is applied.
- The near-identical `templates/child/` and `project-template/` pair and their
  drifted CI variable docs.

## Risks and unknowns

- **A page inlines the UI without the logic and throws on first use.** The boot
  partial is the only inliner, and both slots reach it. Check: a test reads
  `_boot.html.haml`, finds exactly one guard, and asserts the logic file is
  tagged before the UI file, both inside that guard. Fallback: the logic script
  assigns an idempotent global with no guard of its own, so a double render
  cannot skip it, and the UI's named error makes the bad case visible.
- **Filename drift between the boot partial and the tree is invisible until a
  deployed GitLab renders.** Check: the same test resolves the `app/views/kit/*`
  names quoted in the partial against disk and fails when one is missing.
  Fallback: none needed once that test exists.
- **Silent semantic loss in the move.** The "no Approve at ready-for-review"
  rule exists for a workflow reason recorded in a comment in the twin, and the
  diffs reset is order-sensitive. Check: the comment travels verbatim beside the
  action table, and the reset assertions keep their call order. Fallback: keep
  the twin's comment text unchanged rather than paraphrased.
- **Two homes for the status vocabulary: the shipped table and
  `src/gitlab/labels.ts`.** The overlay cannot import, so a copy is unavoidable.
  An unasserted copy is how the issue-URL drift happened. Check: a test
  deep-equals the shipped vocabulary against `STATUS`. Fallback: none, that
  equality is the point.
- **The overlay gets no lint or type check.** Only the suite sees it. Check: the
  suite evaluates the shipped file, so a syntax error or a reference to a
  `document` that the sandbox does not provide fails the run. Fallback: keep the
  moved code in the overlay's existing plain-JS spelling (`var`, `indexOf`,
  explicit null guards) so node and browsers parse and run the same lines, and
  the move stays a deletion plus an append rather than a rewrite.
- **Global namespace collision.** GitLab's page carries many globals. Check: the
  chosen name does not appear anywhere under `gitlab-overlay/` except its
  assignment, its one read in the UI, and the test; it carries the `__kit`
  prefix the existing boot flag already uses.

## Dependencies

None. Single MR, no ordering against other work.

## Approach

Move the vocabulary and the five pure rules into one classic script that closes
over itself and publishes a small namespaced object, with the status table and
the ready-for-review rationale travelling unchanged. Nothing in that script may
touch DOM, network, or page state: it takes its inputs as arguments, which is
what lets the suite load it in a sandbox that provides only a `window`. The UI
script reads that object once at the top, checks it is there, and calls it
instead of defining its own copies. The boot partial tags the logic file, then
the UI file, inside the one guard it already has.

The test evaluates the shipped file's source in a fresh `node:vm` context whose
only global is a fake `window`, reads the namespace off it, and asserts the
rules against a small local type. Two consequences fall out for free: the file
must parse as a classic script, and it cannot reach a DOM it does not have.

Rejected: generating the shipped script from the TypeScript module. The overlay
has no build step and the boot partial inlines a classic script, so that trades
a duplicate for a transpiler and a generated file nobody reviews.

Rejected: loading the shipped file with `import()` and reading a `globalThis`
side effect. It is not a module, so there is nothing to import, and the
side-effect trick writes into the test process's global for every later case.

Rejected: deleting the twin with no test. That leaves the rules unproved and
would not have caught the issue-URL drift.

## Acceptance criteria

- An overlay page at `/<group>/<project>/-/issues/N` classifies as an issue with
  iid `N`, and the design pane there offers the issue copy rather than the
  merge-request fallback. The bare `/issues/N` form still classifies as an
  issue.
- A merge-request page, including one under `/diffs`, classifies as a merge
  request with its iid. Any other path classifies as `other` with no iid.
- Given a label list, the overlay reports the `status::*` label it contains, and
  reports none when the list carries none.
- The overlay's status strings are exactly the repo's `STATUS` vocabulary, key
  for key.
- The human action table is unchanged: at `status::draft` approve and
  request-changes; at `status::ready-for-review` request-changes only; at
  `status::blocked` unblock only; any other status no action. The
  ready-for-review rationale is stated beside it, in the file that ships.
- Opening the Agents tab resets GitLab's diffs chrome exactly as before: tab and
  action set to `kit-agents`, view container reset, rapid diffs hidden, toggle
  hidden, tab-change emitted, in that order. A missing `mrTabs` stays a no-op.
- The legacy `kit:agent:` job-name test keeps its answer.
- One file under the overlay tree holds the vocabulary and those rules. `src/`
  holds no second copy, and changing the shipped file changes what the suite
  asserts.
- A page that renders both overlay slots inlines the scripts once, logic then
  UI, and the filenames the partial inlines exist in the overlay tree.
- If the rules global is absent at runtime, the overlay logs one named error and
  mounts nothing, leaving GitLab's page untouched.

## Proof

- `npm run check:types`, `npm test`, and `npm run lint` pass. The suite count
  does not drop: five logic blocks become blocks against the shipped file, and
  the two Haml-slot cases are unchanged.
- Negative proof, recorded in the MR: with the shipped classifier reduced to
  `/issues/N` only, the issue-URL case fails and names the shipped file;
  restoring the `/-/issues/N` match returns the suite to green.
- Second negative proof: temporarily rename the shipped logic file and the
  boot-partial case fails, so the inline path is proved before deployment.
- `grep -rn kit-logic --exclude-dir=.slopkit .` returns nothing.
- `git diff --stat` shows no change under `scripts/` and no change under
  `gitlab-overlay/` outside the views tree; `tar -C gitlab-overlay/overlay -cf -
  . | tar -tf -` lists the new logic script next to the UI script, so the
  ConfigMap carries it with no edit.
- The boot-partial and UI diffs read as: one guard, logic tagged before UI, the
  UI's private definitions deleted rather than left dead. The rationale comment
  sits beside the action table, and the missing-rules guard names the global it
  wanted.

## Open decisions

None. The boot partial is the only inliner, the action semantics are fixed, and
the status vocabulary keeps its single source in the repo (`STATUS`) with the
shipped copy pinned by a parity assertion.

## Corrections after implementation

Two statements above are false, found while implementing and checked against the
code. They stay as written because they are the record of what was agreed; this
section is what a later reader should believe.

- **The drift did not exist.** `/\/issues\/(\d+)/` is a substring match, so the
  shipped `parsePage` already classified `/<group>/<project>/-/issues/N` as an
  issue with its iid:
  `node -e 'console.log("/dev-agency/app/-/issues/7".match(/\/issues\/(\d+)/))'`
  returns `[ '/issues/7', '7', index: 17 ]`. Restricting the shipped classifier
  to `/issues/N` alone keeps every case green, so the first negative proof under
  Proof cannot reproduce. The twin's leading alternative was redundant, not a
  fix, and it is deleted rather than moved; both URL forms are pinned as
  regressions in the suite.
- **No issue copy exists in the design pane.** `mountDesign` in `kit-ui.js`
  returns the merge-request fallback for every `ctx.kind !== "merge_request"`, so
  an issue page shows "Approve the plan on the merge request for this work." both
  before and after this MR, and nothing under `gitlab-overlay/` carries issue
  copy. The acceptance criterion that promises issue copy on that page is not
  implemented and is not this MR's scope; if the copy is wanted it needs its own
  work item.

What this MR does deliver: the vocabulary and the five rules live once, in the
classic script the boot partial inlines; the node suite evaluates that shipped
file and fails when it changes; the vocabulary is pinned to `STATUS`; and the
inline order and on-disk filenames are proved before deployment. The move
changes no page behaviour.

MR !198 records the same corrections in its execution block, with the commands.
