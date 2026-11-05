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

## Wiring, read from the tree

- `mergeGateConfig` / `mergeGateOutcome` are **not in this tree** — the spec saw them on `!126`'s
  branch, still `changes-requested`. So the gate predicate ships here as a new pure module,
  `src/integration/merge-gate.ts`, next to `workflow-wait.ts` (same rule: no GitLab I/O, so
  `vitest.config.ts` picks it up as `src/**/*.test.ts`). The suite imports it. Do not wait for
  `!126`, and do not add a second reader of `/approval_rules`.
- `tests/workflow.integration.ts` is a **script**, not a test: it is invoked by
  `test-integration` / `test-integration-main` in `.gitlab-ci.yml` and is excluded from `npm test`.
  A `merge-gate.test.ts` under `src/integration/` is therefore the smallest diff that makes the
  predicate unit-tested; exporting the suite's own internals to test them is not.
- `src/ci/steward-job.test.ts` pins today's `after_script` shell (`seq 12`, `sleep 15`,
  `CODE="${CODE:-000}"`, `ERROR: MISSING $P`). Those assertions must move with the check —
  a YAML test that keeps asserting the guard lives in `after_script` is the test passing on the
  defect.

## 1. `[12]` says why it cannot open, and skips

`tests/workflow.integration.ts`:

- `type Check` (`:96`) gains a third outcome; the summary block (`:1069-1080`) counts it.
- `record()` (`:97`) keeps its two states. Add beside it:

  ```ts
  type Outcome = "pass" | "fail" | "skip";
  type Check = { name: string; outcome: Outcome; detail?: string };
  function record(name, passed, error?)   // outcome pass|fail, as today
  function recordSkip(name, reason)       // outcome skip, prints `⊘ name (skipped: reason)`
  function checkTotals(checks)            // { total, passed, skipped, failed }
  ```

  Keep the change to `record`'s signature additive so the 30 other call sites do not move. `error` stays
  the detail field for fails and is reused for the skip reason.
- The summary becomes
  `Total: N | Passed: P | Skipped: S | Failed: F` from `checkTotals(checks)`, and the closing line
  is `✓ All integration checks passed` only when `skipped === 0`; otherwise
  `✓ all checks ran, S skipped — see Skipped: lines` (still exit 0). A skip is not a proof: say
  so in that line.
- Step `[12]` (`:1003-1033`) branches before the wait:

  ```ts
  const gate = mergeGateBlockers({
    humanApprovalPossible: !HUMAN_MERGE_ENABLED,   // KIT_INTEGRATION_HUMAN_MERGE=1 → true
    settingsReadable: true,                        // this fixture's project read succeeded
  });
  ```

  `HUMAN_MERGE_ENABLED = process.env.KIT_INTEGRATION_HUMAN_MERGE === "1"`. On blockers: print one
  `  not testable here: <blocker>` line each (two lines — the spec's acceptance reads
  `Skipped: 2`, because `[12]`'s merge and the developer session record are both skipped), call
  `recordSkip`, then **prove the reason** (§1b). Otherwise today's `waitFor` runs unchanged,
  same `onTimeout: dumpRelayEvents`.

## 1b. Prove the reason from the developer's own note

After a skip, read the MR's notes and find the last non-system note from `kit-developer`
(`isKitAgentNote` from `workflow-wait.ts`, already imported for `agentDidWork`):

- Note present and its `body` contains `not_human_approved` → `record("developer answered
  not_human_approved", true)` — the gate refused for the documented reason rather than timing out.
- Note present, reason absent → `record(..., false, <first 200 chars of body>)`. The developer
  did not reach the gate; that is a finding, not a pass.
- No note yet → `recordSkip("developer named the merge gate's refusal", "no kit-developer note
  yet")` and print the reason. Never wait for it: this line exists to replace a wait.
- `NoteLike` (`src/integration/workflow-wait.ts:10`) has no `body`, so extend it with
  `body?: string`. `workflow-wait.test.ts`'s existing cases still typecheck (optional field).

## 2. `--dry-run` probes the token

`scripts/cleanup-projects.ts` (`:123`) and `scripts/remove-archived-projects.ts` (`:119`) — the
same shape in both, so the probe is written twice deliberately (a shared module for one
`GET` is more indirection than the duplication it removes; the existing tests import `main` from
each file directly).

- Place it once, after `const targets = …` and the `Found: n / m` line, when `dryRun &&
  targets.length`:

  ```ts
  // A dry run that touches nothing cannot prove the token can. Ask GitLab for the
  // one thing the real run needs, on a target it will not change: GET /projects/:id
  // is a permission *read*, not a mutation — 403 means the token, not the selection.
  ```

- `GET ${api}/projects/${targets[0].id}` with the same headers and `AbortSignal.timeout`.
  - `res.ok` → parse JSON, `log("probe: token can read <path> (access_level=<n>)")` with
    `permissions.project_access.access_level ?? "none"`. Drain the body.
  - `403` → `logError("probe: token cannot read <path> — the token, not the selection, is the
    problem")` and `failed += 1` (that is what makes `--dry-run` exit 1; the `main()` exit code
    is already `failed === 0 ? 0 : 1`).
  - Any other status → `failed += 1` with the status and body, same reason: the probe did not pass.
  - Network/timeout → `failed += 1` with `aborted: …`.
- Still `continue` in the loop on `dryRun`, so the probe is the **only** request per target and
  no archive/delete is ever sent. The summary lines keep their exact shape
  (`archived=… failed=… skipped=… dry-run=true`), so the acceptance grep still holds.

## 3. The page guard becomes a job

- New `scripts/assert-steward-page.ts`, shaped like `scripts/assert-required-env.ts` (exported
  logic + `if (import.meta.main)` entry, no deps): `export async function run({ args, env,
  fetchImpl, sleep, log, logError })`.
  - Flags: `--date YYYY-MM-DD` (default today, UTC), `--wait-s` (default 1800), `--attempt-s`
    (default 15). Unknown flag or bad value → usage on stderr, exit 2.
  - `P=roles/steward/daily/<date>.md`; URL
    `https://${GITLAB_HOST}/api/v4/projects/slopkit%2Fkit-memory/repository/files/<encoded P>/raw?ref=main`,
    `PRIVATE-TOKEN` from `env.GITLAB_TOKEN`. The memory project path is spelled once, in this file.
  - One `log` line per attempt: `attempt <i> <code> <P>`. `2??` → `steward page present: <P>`, exit 0.
    Budget exhausted → `ERROR: MISSING <P> (slopkit/kit-memory answered <code>)`, exit 1.
  - `sleep` is injected so the first-attempt-200 test can assert **no** sleep call, and the 404
    path costs no wall clock.
  - `KIT_STEWARD_WAIT_S` in the environment is not read — the job passes `--wait-s` explicitly, one
    spelling of the budget.
- `.gitlab-ci.yml`: new `steward-page` after `steward-review`, `extends: .test_node`,
  `stage: maintenance`, `needs: []`, `tags: [nix, k8s]`, `variables: GITLAB_TOKEN:
  $GITLAB_GROUP_ACCESS_TOKEN`, `GITLAB_HOST`, `script: node --experimental-strip-types
  scripts/assert-steward-page.ts --date "$(date -u +%F)" --wait-s 1800`, same `rules` pair as
  `steward-review` (schedule + `KIT_RUN_MAINTENANCE == "1"`, `when: always`, else `when: never`).
  No `npm ci` — the script has no imports. Comment states why it is a job: GitLab pins
  `after_script` to `allow_failure`, so a guard living there can only warn.
- Delete the `after_script:` block at `.gitlab-ci.yml:496-530` outright, including its comment —
  two copies of one check is the duplication this repo keeps removing. `steward-review` keeps its
  `echo "steward-daily pipeline=…"` line in `script:`.
- Both jobs run `needs: []` in the same stage: `steward-page` does **not** need
  `steward-review`, and it cannot — the page lands while the run is still going, and a `need`
  would either serialise them or skip the wait on a failed dispatch. Say that in the job comment.

## Tests

| File | Case |
|---|---|
| `src/integration/merge-gate.test.ts` (new) | `humanApprovalPossible: false` → one blocker naming `human::approved` and the `test-*` identity |
| same | `humanApprovalPossible: true, settingsReadable: true` → `[]` (no blockers, the wait is right) |
| same | `settingsReadable: false` → blocker `project merge settings could not be read` |
| `src/integration/workflow-wait.test.ts` | unchanged cases still pass after `NoteLike` gains optional `body` |
| `scripts/cleanup-projects.test.ts` | `--dry-run` with probe 200 → one `probe: token can read …` line, `failed=0`, exit 0, and **no** `/archive` call in `calls` |
| same | `--dry-run` with probe 403 → `probe: token cannot read …`, `failed=1`, exit 1, **no** `/archive` call |
| `scripts/remove-archived-projects.test.ts` | both of the above against `DELETE /projects/:id`; the existing "no DELETE on dry-run" expectation moves from `/projects/1` to exactly one GET |
| same | the existing stub answers its fallback `403` for every unmatched URL, which is now the probe too — `GET /projects/<id>` has to be routed separately or the old cases silently become the 403 case |
| `scripts/assert-steward-page.test.ts` (new) | 404 × N then 200 → exit 0, one `present` line, N sleeps |
| same | 404 for the whole window → exit 1, named `ERROR: MISSING <P>` line |
| same | 200 on the first attempt → exit 0 and `sleep` never called |
| same | no `--date`/bad flag → exit 2 |
| `src/ci/steward-job.test.ts` | `steward-review` block has **no** `after_script:` (the `seq 12`/`sleep 15`/`CODE=000` cases are deleted, not adapted) |
| same | `steward-page` exists, `stage: maintenance`, `needs: []`, same schedule rule, runs `scripts/assert-steward-page.ts` |

The `steward-review` slice in the YAML test currently runs to end of file
(`ci.slice(ci.indexOf("\nsteward-review:"))`), so a new block added after it would be *inside* the
slice. Slice each job to the next top-level key before asserting.

## Files

`src/integration/merge-gate.ts` (new), `src/integration/merge-gate.test.ts` (new),
`src/integration/workflow-wait.ts` (`NoteLike.body`), `tests/workflow.integration.ts`,
`scripts/cleanup-projects.ts` (+ test), `scripts/remove-archived-projects.ts` (+ test),
`scripts/assert-steward-page.ts` (new, + test), `src/ci/steward-job.test.ts`, `.gitlab-ci.yml`.

The spec's file list has no `src/integration/` entry, and this plan adds two files there plus one
field on `NoteLike`. That is where the predicate can be tested and where `main` keeps its
GitLab-free helpers; it is not new scope. Call it out in the MR note so the reviewer does not read
it as drift.

## Acceptance criteria

- [ ] `[12]` on a fixture project completes in seconds, prints one `not testable here: …` line per
      blocker, and the closing summary reads `Total: N | Passed: P | Skipped: 2 | Failed: 0` with a
      closing line that does not claim all checks passed.
- [ ] `KIT_INTEGRATION_HUMAN_MERGE=1` restores today's `waitFor` byte for byte, including
      `dumpRelayEvents` on timeout.
- [ ] A skip is followed by a recorded answer: `kit-developer`'s `not_human_approved` pass, a red
      record when the note answers something else, a second skip when there is no note.
- [ ] Unit tests cover `mergeGateBlockers` for both inputs of the acceptance (approval possible /
      not) and for unreadable settings.
- [ ] `cleanup-projects.ts --dry-run` and `remove-archived-projects.ts --dry-run`: one probe line,
      exit 1 on a 403 probe, exit 0 on success, zero mutation calls in both cases — proven by the
      existing tests plus the two new 403 stubs, offline.
- [ ] With `steward-review` green and no page, the pipeline is red on `steward-page` alone and its
      trace ends with `ERROR: MISSING <path> (slopkit/kit-memory answered <code>)`.
- [ ] `assert-steward-page.ts` exits 0 without sleeping when the first attempt answers 200, and
      exit 1 after the window on a held 404.
- [ ] `steward-review` has no `after_script:`, and no shell copy of the guard survives anywhere in
      `.gitlab-ci.yml`.
- [ ] `npm run lint`, `npm run check:types`, `npm test` green.

## How to verify

`npm test` for the offline half (`merge-gate`, both cleanup 403 stubs, `assert-steward-page` with
an injected `sleep`, the YAML shape tests). The live half is the tester's: a fixture run whose
`[12]` finishes in seconds, and one maintenance schedule where the page is absent — `steward-page`
red, `steward-review` green.

Not verifiable from this repo: that GitLab keeps pinning `after_script` to `allow_failure`. The job
exists because it did on `79844`; if GitLab ever changes that, `steward-page` is redundant, not
wrong.

## Not here

Spec item 3 (guardian evidence, no code). `!126`'s `mergeGateConfig` collapse and any widening of
`GITLAB_CLEANUP_TOKEN` stay out. `!135`'s wording about the guard's failure is updated only if it
merges before this does — otherwise the follow-up note goes on `!135`, not a second MR here.

## Risks

- **A skip that reads as a proof.** The whole point of §1's third outcome. The closing line must
  stop saying "All checks passed" whenever `skipped > 0`, and that line is asserted in the MR's own
  note, not only in code.
- **Proving the reason can itself wait.** Reading the last `kit-developer` note is one API call,
  never a poll; if the note is absent the result is a skip with the sentence "no answer was seen",
  not another gate.
- **`steward-page` and `deploy` in one pipeline.** Without `needs`, `steward-page` waits for the
  whole `integration` stage. `cleanup-projects` and `stalled-merges` already do that on the same
  schedule; the 30-minute budget then starts late, which is the correct reading (the page is
  written by a session, not by this pipeline).
- **Summary line rename in the cleanup scripts.** The acceptance greps the exact shape
  `archived=… failed=… skipped=…`; the probe must not add a field to it.

**Not final until a human moves this to `status::ready`.**
