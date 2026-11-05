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

**Outcome:** three gates stop spending wall clock proving a known negative, and each names the reason instead. §1 goes further than the spec's "skip it": the suite issues the human approval during the run, so `[12]` tests the merge instead of skipping it, and the skip is kept only for the cases this harness cannot create.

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

## 1. `[12]` issues the human approval, so the gate opens

The approval can be issued during the run, and the relay already supports it. Only one of the
questions the gate asks is a real "no" — `humanApprovalPossible` — and that is the one the suite
can turn into a "yes". Read from the tree before planning this:

- `src/gitlab/client.ts:767` `approveMergeRequest` is `POST /merge_requests/:iid/approve`. It is
  console-only **by policy** (comment at `:760`), not by API: the suite already POSTs labels and MR
  creates with the same token, so Approve is the same class of write. The policy line stays true
  while no **agent tool** exposes it — this is the integration fixture, not an agent.
- `relay/server.ts:2093-2146`: an `approved` webhook from an actor whose username passes
  `isBotUsername` is mirrored into `human::approved`, then, if the MR is already
  `status::deploy-approved`, the developer is dispatched with `reason: human_approved`. So the
  suite can **order** the two events instead of racing them.
- The `test-*` projects are created under `CLEANUP_GROUP` and inherit the group's project template,
  so they already carry an approval rule. The run does not have to create one.

`tests/workflow.integration.ts`, step `[12]` (`:1003-1033`), in this order:

1. **[11] has already waited** for `status::deploy-approved` or `changes-requested`, so production
   order is available: the MR is deploy-approved before anyone votes.
2. **Ask the gate predicate what would stop `mr_merge`**, from what the project reports:

   ```ts
   const project = await apiJson<ProjectSettings>(`/projects/${projectId}`);
   const rules = await apiJson<ApprovalRule[]>(
     `/projects/${projectId}/approval_rules`,
   ).catch(() => null);           // 404 on an instance without approval rules
   const gate = mergeGateBlockers({
     approvalsRequired: rules === null ? "unknown" : rules.length ? rules.length : "none",
     humanApprovalPossible: false,          // true after the approve call, below
     settingsReadable: project.only_allow_merge_if_pipeline_succeeds !== undefined,
   });
   ```
3. **Approve once, when the human blocker is the only one.** `POST /projects/:projectId/
   merge_requests/:iid/approve` with the suite's token, then poll (bounded, `AGENT_POLL_MS`) for
   `human::approved` to appear on the MR's labels. That appearance is the relay's mirror; if it never
   comes, that is a **red** check — `record(..., false, "approval issued, relay did not mirror
   human::approved")` — because the mirror is a product behaviour this run now covers. Re-run
   `mergeGateBlockers` with `humanApprovalPossible: true`; any blocker left goes to the skip path
   below.
4. **Name the route in the check's detail**, e.g. `route=issued-approval`, so the summary says which
   path ran without a second line of output.
5. **Then today's merge wait, unchanged** (`waitFor`, `onTimeout: dumpRelayEvents`, the 900 s
   `AGENT_WAIT_MS`). This time it can actually come back. Record the merge as today; the developer's
   `not_human_approved` note should *not* appear on this path, and assert that it does not — a
   developer that refuses an MR this run approved is the regression worth catching.

**The skip stays, for the reasons this run cannot create.** `checkTotals` and `recordSkip` are still
needed:

- `KIT_INTEGRATION_HUMAN_MERGE=0` — a run that must not approve anything. Default is the real gate:
  unset or `1` approves, `0` skips, and the code comment says the consequence out loud (this run
  cannot be green on the strength of a merge).
- The approve call is refused `401`/`403` — the token's role cannot approve → skip with
  `not testable here: the token cannot approve this MR (403)`. A grant is a human action: do not
  retry it as a failure.
- `/approval_rules` answered `404` **and** the project says an approval is required
  (`approvals_before_merge > 0`) → skip, naming the instance setting. A 404 alone is not a "no".

### The third outcome

- `type Check` (`:96`) gains an outcome; the summary block (`:1069-1080`) counts it:

  ```ts
  type Outcome = "pass" | "fail" | "skip";
  type Check = { name: string; outcome: Outcome; detail?: string };
  function record(name, passed, error?)   // outcome pass|fail, as today
  function recordSkip(name, reason)       // outcome skip, prints `⊘ name (skipped: reason)`
  function checkTotals(checks)            // { total, passed, skipped, failed }
  ```

  Keep `record` additive so its 30 other call sites do not move.
- Summary `Total: N | Passed: P | Skipped: S | Failed: F`; the closing line is
  `✓ All integration checks passed` only when `skipped === 0`, otherwise
  `✓ checks ran, S skipped — a skip is not a proof`.

## 1b. Prove the reason when `[12]` does skip

After a skip, read the MR's notes and find the last non-system note from `kit-developer`
(`isKitAgentNote` from `workflow-wait.ts`, already imported for `agentDidWork`):

- Note present and its `body` contains `not_human_approved` → `record("developer answered
  not_human_approved", true)` — the gate refused for the documented reason rather than timing out.
- Note present, reason absent → `record(..., false, <first 200 chars of body>)`. The developer did
  not reach the gate; that is a finding, not a pass.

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
| `src/integration/merge-gate.test.ts` (new) | `humanApprovalPossible: false` → one blocker naming `human::approved` and the identity that cannot create it |
| same | `humanApprovalPossible: true, settingsReadable: true` → `[]` (nothing blocks; the merge wait is the right thing to do) |
| same | `settingsReadable: false` → blocker `project merge settings could not be read` |
| same | `approvalsRequired: "unknown"` never becomes a blocker on its own — a 404 is not a "no" |
| `src/integration/workflow-wait.test.ts` | unchanged cases still pass after `NoteLike` gains optional `body` |
| `scripts/cleanup-projects.test.ts` | `--dry-run` with probe 200 → one `probe: token can read …` line, `failed=0`, exit 0, **no** `/archive` call in `calls` |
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

Item 1's approve step is live, not unit-testable: its only offline check is that the suite still
compiles and that `mergeGateBlockers` answers correctly for the four inputs above. The proof that the
route works is the tester's live run.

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

- [ ] `[12]` **tests the merge honestly**: on a fixture with an approval rule, the suite issues the
      approval after `deploy-approved`, waits for the relay to mirror `human::approved`, and the
      developer merges — the check records `route=issued-approval` and a real merge.
- [ ] An approval issued without the relay mirroring it is a **red** check naming the mirror, not a
      timeout and not a skip.
- [ ] A developer that answers `not_human_approved` on a run that issued the approval is a red
      check: the route was taken and the gate still refused.
- [ ] `KIT_INTEGRATION_HUMAN_MERGE=0` skips `[12]` with `not testable here: …`, and the closing
      summary reads `Total: N | Passed: P | Skipped: S | Failed: F` with a line that does not claim
      all checks passed.
- [ ] A refused approve (`403`) skips with the status named, rather than failing the run; a 404 on
      `/approval_rules` with `approvals_before_merge > 0` skips with the instance setting named.
- [ ] On every skip, `kit-developer`'s last answer is recorded: `not_human_approved` passes, other
      text fails, no note yields a skip that says no answer was seen.
- [ ] Unit tests cover `mergeGateBlockers` for approval-possible, approval-impossible,
      unreadable-settings, and `"unknown"`-approvals.
- [ ] `cleanup-projects.ts --dry-run` and `remove-archived-projects.ts --dry-run`: one probe line,
      exit 1 on a 403 probe, exit 0 on success, zero mutation calls in both cases — proven by the
      existing tests plus the two new stubs, offline.
- [ ] With `steward-review` green and no page, the pipeline is red on `steward-page` alone and its
      trace ends with `ERROR: MISSING <path> (slopkit/kit-memory answered <code>)`.
- [ ] `assert-steward-page.ts` exits 0 without sleeping when the first attempt answers 200, and
      exit 1 after the window on a held 404.
- [ ] `steward-review` has no `after_script:`, and no shell copy of the guard survives anywhere in
      `.gitlab-ci.yml`.
- [ ] `npm run lint`, `npm run check:types`, `npm test` green.

## How to verify

`npm test` for the offline half (`merge-gate`'s four inputs, both cleanup 403 stubs,
`assert-steward-page` with an injected `sleep`, the YAML shape tests).

The live half is the tester's, and item 1 now has a live result to check rather than a skip:
`test-integration-main` should show `[12]` issuing the approval, the relay logging
`relay: approval mirrored approved=true actor=<suite>`, and the developer merging — or a named red if
either half of that chain did not happen. One maintenance schedule where the page is absent covers
item 4: `steward-page` red, `steward-review` green.

The token's role is the thing to confirm before relying on it: `GITLAB_GROUP_ACCESS_TOKEN` must be
able to approve in `slopkit/dev-agency`. If it is not, the first live run prints the `403` skip — a
named limit, not a mystery — and a human decides whether to grant it.

Not verifiable from this repo: that GitLab keeps pinning `after_script` to `allow_failure`. The job
exists because it did on `79844`; if GitLab ever changes that, `steward-page` is redundant, not
wrong.

## Not here

Spec item 3 (guardian evidence, no code). `!126`'s `mergeGateConfig` collapse and any widening of
`GITLAB_CLEANUP_TOKEN` stay out; so does any new grant the approval route might turn out to need —
that is a finding for the MR note, not an edit here. `!135`'s wording about the guard's failure is
updated only if it merges before this does — otherwise the follow-up note goes on `!135`, not a
second MR here.

## Risks

- **The suite now approves an MR.** It is a write with a meaning the repo otherwise keeps to people,
  so the reason must be in the code beside the call: this fixture exists to test the gate, and the
  policy that matters — no *agent tool* exposes Approve — is untouched. Say that in the MR note too,
  so the reviewer reads it as a deliberate exception in the harness, not a widening of the tool
  surface.
- **Ordering.** Approving before `deploy-approved` gets the approval recorded and no dispatch
  (`relay/server.ts:2130-2136`); issuing it after, as [11]'s existing wait allows, gets the merge
  wake. The plan takes the second; the first is why the approve call must come *after* the
  deploy-approved wait, not before.
- **A skip that reads as a proof.** The third outcome exists so a refused approve or a
  `KIT_INTEGRATION_HUMAN_MERGE=0` run cannot pass as a proven merge. The closing line changes
  whenever `skipped > 0`.
- **`steward-page` and `deploy` in one pipeline.** Without `needs`, `steward-page` waits for the
  whole `integration` stage. `cleanup-projects` and `stalled-merges` already do that on the same
  schedule; the 30-minute budget then starts late, which is the correct reading (the page is
  written by a session, not by this pipeline).
- **Summary line rename in the cleanup scripts.** The acceptance greps the exact shape
  `archived=… failed=… skipped=…`; the probe must not add a field to it.

**Not final until a human moves this to `status::ready`.**

## Implementation notes (developer, this MR)

- **`KIT_INTEGRATION_APPROVER`** (new, optional env): a *person's impersonation
  token*, sent as `PRIVATE-TOKEN` on the approve call so GitLab records the
  approval under that person. The relay mirrors an approval only when
  `approved_by` holds a non-bot name, so a machine-user
  `GITLAB_GROUP_ACCESS_TOKEN` alone records an approval nothing mirrors. Without
  the variable the suite approves as itself; `hasHumanApprover` then reads
  `approved_by` on the first poll and the run names the pair
  (`approved_by=[…] holds no person`) instead of waiting. The mirror wait is
  bounded (`MIRROR_WAIT_MS`, 60 s), so an approval that counted but was not
  mirrored is red in a minute, not 900 s. A 401/403 is a skip that says the token
  may not approve and that nothing was recorded.
- **`api()` defaults the token, it does not override it**: a caller may pass its
  own `PRIVATE-TOKEN`, which is how the approve call runs as the approver. An
  unreadable `/approvals` is red (`cannot tell whether the approval counted`),
  never folded into the no-person skip.
- **The approve call** is a plain `POST /merge_requests/:iid/approve` from the
  suite, not through `src/gitlab/client.ts`: the suite talks to the API with its
  own `api()`/`apiJson()` helpers, and that console method needs an agent
  context the script does not have.
- **Skips are counted, not subtracted**: `checkTotals` feeds the summary line;
  the closing line changes whenever `skipped > 0`.
- **Dry-run probe** is written twice on purpose (one file each), as the plan
  says: routing it through a shared module for one `GET` costs more than the
  duplication.
