---
title: Guards that name what they could not read and the grant each sweep needs
status: "status::draft"
kind: task
spec: guardian-missing-from-unreadable
source_mr_iid: 156
split_from_mr_iid: 156
mr_iid: 157
---
Spec: `.slopkit/specs/guardian-missing-from-unreadable/SPEC.md`, items 1 and 2. Delivery shape: single task, no epic, no milestone.

**Outcome:** the steward-page guard stops retrying an answer that cannot change (401/403), and says `COULD NOT READ` rather than `MISSING` when it never managed to read the page. Both sweep scripts decide, from one table, what access level each action needs, and a dry-run probe whose token is short of that level fails the run instead of printing a green line. The `403` hint names the role the failed call actually needs.

## Problem and evidence

`scripts/assert-steward-page.ts` treats every non-2xx answer as "not yet" and sleeps the whole budget. Job `80847` (2026-11-08, pipeline `16778`) spent 120 attempts and 1854s to report:

```text
ERROR: MISSING roles/steward/daily/2026-11-08.md (slopkit/kit-memory answered 404) after 120 attempt(s) (1854s)
```

For a `404` that sentence is honest. For a `401`, a `403`, a `5xx`, or a reset connection it is false, and in the `401` case the pipeline stays red for half an hour without naming the revoked token or missing scope that caused it.

`scripts/cleanup-projects.ts` and `scripts/remove-archived-projects.ts` print the token's `access_level` in their `--dry-run` probe and never compare it with the level the run needs. Job `80892` (pipeline `16803`) shows what that hides: the same token archived five projects (`201`) and deleted none (235 x `403`), because archiving needs Maintainer and deleting needs Owner. A dry run of that delete sweep printed a green probe and a clean summary. The `403` hint is wrong the same way from the other side: it says `token lacks Owner` for an archive `403`, where Maintainer is the missing role.

## In scope

- Classify the steward-page guard's answer into present, not yet, cannot read, and could not read now, and let the class decide whether to retry.
- Keep exit codes `0` present, `1` missing or unreadable, `2` misconfigured.
- One table of action to minimum access level to sentence, used by both sweep scripts for the dry-run verdict and the first `403` hint.
- A dry run exits 1 when the level it read is below the minimum for the action it is dry-running, and prints one line naming the level, the minimum, the action, and the group.
- An absent or unreadable level prints `unread` and fails nothing.

## Out of scope

- Granting the delete sweep Owner on `slopkit/dev-agency`. That is a human act.
- Silencing `cleanup-projects`, skipping the delete sweep, or adding `allow_failure`. The job stays red until it can delete.
- The `403` body sentence in !131 and the integration-suite turn probe and merge-time split check in !155.
- Selection, ordering, per-project counting, and exit codes of real runs.

## Risks and unknowns

- The probe's existing `probe: token can read <path> (access_level=<n>)` line is grepped and asserted today. Adding a second line is safe; changing the first one is not. If a test asserts the whole probe output as one blob, the added line is what to adjust, not the existing line.
- `project_access` can be null while `group_access` carries the level. Reading only `project_access` would print `unread` for a token that in fact has access. Either read both, or treat `unread` as no claim as the spec allows, and say which in the MR.
- The steward guard writes one line per attempt to the job log. The final line is what humans and tests read, so keep it exact.

## Dependencies

None. !131 and !155 own neighbouring work and neither conflicts with these three scripts.

## Approach

The steward guard already parses each response in one loop, so the classification belongs there: one function maps status or thrown error to a class, and the loop asks the class whether to sleep. The sweeps need the level table in one module both scripts import, rather than two copies of the same `if`, so the two hints cannot drift apart again.

## Acceptance criteria

Steward-page guard, against the injected `fetchImpl`:

- A `401` produces one attempt, no sleep, exit 1, and a line naming the token variables and `slopkit/kit-memory` as what to check.
- A `403` behaves the same way.
- A `500`, and a thrown `ECONNRESET`, retry until the budget is spent and end with `COULD NOT READ <path> (<status or error>) after N attempt(s) (Ns)`.
- A `404` for the whole budget still ends with today's `ERROR: MISSING ... after N attempt(s) (Ns)` line.
- A first-attempt `200` and a page that appears mid-budget both exit 0 with unchanged output.

Sweeps, against their existing stub seams:

- The delete sweep's dry run with `access_level: 40` prints the Owner line, exits 1, and issues no `DELETE`.
- The delete sweep's dry run with `access_level: 50` prints today's line and exits 0.
- The archive sweep's dry run with `access_level: 40` prints today's line and exits 0.
- A probe body with no `permissions` prints `unread` and exits 0.
- An archive `403` in a real run hints Maintainer; a delete `403` hints Owner.
- The existing `access_level=50` assertions pass unchanged.

Whole repo:

- `npm test`, `npm run lint`, and `npm run check:types` pass.

## Proof

- The three test files named above, run with `npm test`, showing the new cases and the untouched existing ones.
- One real dry-run invocation per sweep script against a stub or a low-level token, pasted, showing the probe verdict and the exit code. Enough to see the probe fails when the level is short.
- `npm run lint` and `npm run check:types` output, or the CI job that runs them.

## Open decisions

None. The spec fixes exit codes, the exact `MISSING` sentence, and the probe line.
