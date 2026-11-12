---
mr_iid: 198
---
# One home for the GitLab overlay's logic

## Problem Statement

The GitLab view overlay has two copies of the same logic, and the tests cover
the one that ships nowhere.

`src/overlay/kit-logic.ts` holds the rules the overlay runs: which
`status::*` label an MR carries, which page the browser is on, which buttons a
person may press at that status, and how GitLab's diffs chrome is reset when the
Agents tab opens. Nothing imports it except its own test. The copy GitLab
actually loads is inside
[kit-ui.js](../../../gitlab-overlay/overlay/app/views/kit/kit-ui.js), a 406-line
classic script inlined by
[_boot.html.haml](../../../gitlab-overlay/overlay/app/views/kit/_boot.html.haml)
as `javascript_tag raw(kit_js.read)`, and no test reads it.

The two have already drifted. The TypeScript twin matches a GitLab issue URL
with `/-/issues/N` as well as `/issues/N`, and its test asserts the first form,
which is the URL GitLab serves. The shipped `parsePage` matches only
`/issues/N`, so on a real issue page the overlay classifies the page as
"other". Five test blocks pass today while the shipped file fails the case they
describe. The drift is not visible to the suite, and it is not visible on screen
either, which is how it survived.

The next change to an action table or a status read will be made in one copy
and, at best, remembered in the other. The twin also cannot become the shipped
file as it stands: the boot partial inlines the overlay as a classic script, so
an ES module with `export` statements cannot be inlined, and the ConfigMap tar
copies the overlay tree as it is, with no build step to compile one into the
other.

## Solution

The overlay has one copy of its logic: the JavaScript the GitLab view loads. The
pure rules move into a small classic script beside the UI, the UI calls them,
and the node test loads that shipped file and asserts it. After the change a
rule change is one edit and the test that proves it reads the same file GitLab
executes. The TypeScript twin and its five logic test blocks go away; the
assertions about the Haml slots, which do test shipped files, stay.

## Delivery shape

- Size: small
- Shape: single-task
- Rationale: one shipped script gains its own file, one TS module and its logic
  tests are deleted, and no build step or dependency is added.

## User Stories

1. As an agency maintainer, I want the overlay's status and action rules in one
   file, so an overlay change is one edit rather than two.
2. As the person changing the overlay, I want the test to load the file GitLab
   loads, so a green suite means the shipped behaviour, not a twin.
3. As a person using an issue page with the overlay installed, I want the
   overlay to recognize the page, so the fallback copy describes the right kind
   of page.

## Implementation Decisions

- The pure rules (status read, page classification, the human action table, the
  diffs-chrome reset, the legacy job-name test) live in one classic script in
  the overlay tree, beside the UI file. No `export` statements and no module
  syntax, because the boot partial inlines it as a classic script.
- That script publishes its functions under one namespaced global. The UI file
  calls them through that name. The global is the seam the test reads, so it has
  to be a name no page already uses.
- The boot partial inlines the logic script before the UI script, under the same
  once-per-request guard it already uses. A page that loads the UI without the
  logic would throw on first use, so the order is part of the contract.
- The node test loads the shipped logic file with a minimal fake global and
  asserts the returned values. No DOM is needed, because the file carries no DOM
  code. The UI file keeps its DOM and network work and gets no new seam.
- The action-table semantics do not change: same buttons, same labels added and
  removed, same note requirement. The page classifier adopts the twin's
  `/-/issues/N` match, which is the form GitLab serves. No mount path
  distinguishes an issue from another non-MR page today, so no screen changes;
  the task MR says this plainly rather than calling the move a pure refactor.
- The overlay tree stays a plain copy: the ConfigMap tar and the Dockerfile
  `COPY` pick up the new file with no list to update.

## Testing Decisions

- Prior art is the existing overlay test: it already asserts the Haml slots by
  reading the shipped partials, which is the right shape and stays.
- The new test reads the shipped logic script through the same `import()` the
  rest of the suite uses, with a fake global object for the namespace. It
  asserts the behaviours the deleted twin asserted: the status label picked from
  a list, a merge-request page and an issue page classified, the action table at
  draft, ready-for-review and blocked, and the diffs reset called on a fake
  `mrTabs`.
- One assertion pins the issue URL form so the shipped classifier cannot regress
  to `/issues/N` alone.
- Proof for the work: the package checks pass (`npm run check:types`,
  `npm test`, `npm run lint`), and the new test fails if the shipped file is
  changed to the old page pattern.

## Migration order

1. Add the logic script to the overlay tree with the five rules and its global,
   using the twin's semantics. Nothing calls it yet.
2. Point the UI script at the global and delete its private copies of the five
   rules.
3. Inline the logic script in the boot partial, before the UI script, under the
   existing guard.
4. Replace the twin's logic tests with a test that loads the shipped logic file;
   keep the Haml-slot assertions.
5. Delete the TypeScript twin, and check that nothing else in `src/` reaches it.

## Risks

- A page that inlines the UI without the logic throws on first use. The boot
  partial is the only inliner today, and step 3 lands in the same MR as step 2.
- GitLab's page already has many globals. The namespace must be unlikely to
  collide, and the Haml guard must stay once-per-request so a page that renders
  two slots does not inline twice.
- The moved functions must keep their exact semantics, including the action
  table's "no Approve button at ready-for-review" rule, which is a workflow
  decision recorded in the twin's comment. Losing that comment in the move would
  lose the reason.
- The overlay ships by copying a tree into an image and a ConfigMap, and a
  missing file surfaces only in a deployed GitLab. The tar and the `COPY` take
  the whole tree, so the new file needs no list, but the boot partial is the
  place a typo hides until deployment.
- The UI file's network calls and DOM mounting are untested before and after.
  This work does not pretend to cover them.

## Out of Scope

- Testing the DOM mounting, the fetch calls, or the transcript rendering. Those
  need a browser or a DOM harness, which is a separate decision.
- Changing the action table, the status vocabulary, or the workflow rules it
  encodes.
- The relay console. It has its own status and inbox rules, already shared with
  the state machine.
- Any build step, bundler, or new dependency for the overlay.
- The Helm values, the ConfigMap script, and how the overlay is deployed.

## Further Notes

Rejected alternative: make the TypeScript module the source and generate the
shipped script. The overlay has no build step, the boot partial inlines a
classic script, and generating one needs a transpiler the package does not
depend on. That trades a silent duplicate for a build pipeline, which is more
than this defect costs.

Rejected alternative: delete the twin and its tests, leaving the shipped file
untested. That is honest but leaves the rules unproved, and the twin's issue-URL
case shows the value of a test that reads the real file.

Left alone: the two child-project templates (`templates/child/` and
`project-template/`) are near-identical examples whose documented CI variables
have drifted, and the README points at both. That is an onboarding decision for
its own spec, not a rewrite of the overlay.
