---
title: "A human merge reconciles human::approved, and an unapproved merge is logged"
status: "status::draft"
kind: task
parent: checks-that-read-back-what-they-claim
spec: steward-green-nightly-that-fails
source_mr_iid: 105
split_from_mr_iid: 105
mr_iid: 108
---
Spec: `.slopkit/specs/steward-green-nightly-that-fails/SPEC.md` item 4 (spec MR !99), narrowed by human decision 2 on the epic MR. Epic: `.slopkit/plans/epics/checks-that-read-back-what-they-claim/plan.md`, Task C. Rides the same deploy as the sibling relay task but is independent of it; if that deploy already happened, this is one restart.

**Outcome:** a person who removes the Approve step from the merge path no longer leaves the record silent. The merge webhook reads the MR's approvals and, when GitLab holds a human approval, writes `human::approved` as a label. When nobody approved, it does not invent one — it logs `relay: mr merged with no human approval project=… mr=!…`. That line is the number the spec wanted from a CI job, for free on the merge path.

**Files:** `relay/server.ts`, `relay/server.test.ts`.

## Change

`relay/server.ts`, `action === "merge"` (`:1677`), before the split/documenter branching and **above** the `missingRuntime()` guard for null `ctx.dispatchDeps` (the label is a record about a merge that already happened and does not need the runtime):

- Read `labels` for `HUMAN.approved`. When it is already there, nothing to do.
- When it is absent: read the MR's approvals with the same `readApprovals` dep the approval branch uses (`:1867`). If at least one human (`!isBotUsername`) approved, write the label with the same `setHumanApproval` dep (`:836-849`) — the merge is the person's decision the button did not record.
- When no human approved anywhere: no write; log `relay: mr merged with no human approval project=… mr=!…`.
- Ordering: label write first, dispatch second. The write is wrapped and logged on failure, never fatal — the MR is already merged, and GitLab disables a hook after repeated failed deliveries.
- It does not re-dispatch: the merge's own wake is unchanged, and `hasKitOrStatusLabelChange` is not consulted on the `merge` action.

## Tests in `relay/server.test.ts` — new `describe` for the merge path, matching the existing `approvalDeps` shape

1. merge with no `human::approved` and `approved_by: ["wito"]` → one `setHumanApproval` call with `approved: true`, and the child dispatch still happens (assert presence, not call order).
2. merge with `human::approved` already present → no `setHumanApproval` call.
3. merge with `approved_by: []` → no write, the no-human-approval line logged.
4. merge with `approved_by: ["kit-developer"]` only → no write (a bot's approval is not a human's).
5. merge with no `dispatchDeps` → the reconciliation still runs.

## Acceptance

- `npm test` green with the five merge-path cases.
- After the deploy, merge one MR by hand *without* pressing Approve: the merge webhook logs `relay: approval mirrored approved=true actor=…` and the MR shows `human::approved` in the GitLab UI. Then merge one where nobody approved: `relay: mr merged with no human approval`.

## Risks carried from the epic

- A failed label write must never turn a successful merge into an error response to GitLab. Wrap, log, continue.
- Decision 2 is narrower than "always": C records a human's approval GitLab holds but the button did not. It does not fabricate one.
