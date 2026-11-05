---
mr_iid: 136
---
# SPEC: a gate that cannot open

Steward review, 2026-11-05. Last night's review (`!127` → `!133`) closed the retry-and-name
hole: a supervisor read now retries, the steward job prints which pipeline it belongs to, and
the page guard waits instead of checking once.

What is left is a different shape of hole. A check decides whether something *can* happen, the
deciding input is missing, and the code answers "no" — then spends fifteen minutes proving it.
No line says "this could not have happened here", and nobody is asked for the one thing that
would let it happen.

## Delivery shape

- Size: medium
- Shape: single task (three files of tests/scripts, no product code, no new subsystem)
- Rationale: every change here is inside `tests/workflow.integration.ts` and two cleanup
  scripts; the merge gate, the relay, and every agent tool stay untouched. One developer MR
  ships all of it.

An epic with one child would add a planner, reviewer and tester round for nothing. If the
human would rather keep the CI-fixture work (item 1) and the cleanup probe (item 2) apart, say
so and I will split it into two tasks before `status::ready`.

## 1. The integration merge wait chases an approval its own fixture forbids (P1)

**Observation.** `test-integration-main` has been the red job in six of the last seven
default-branch pipelines, and the merge step is the usual place it dies.

| pipeline | job | result |
|---|---|---|
| `16433` (10-31 08:52) | `78702` | 393 s, `relay not ready … expected commit 736faa62` |
| `16444` (10-31 09:12) | `78742` | `Error: scaffolder split MR timed out after 900000ms` |
| `16514` (10-31 18:44) | `79184` | `Error: developer merged !2 timed out after 900000ms` |
| `16520` (10-31 20:03) | `79221` | `Error: reviewer resolution on !2 timed out after 900000ms` |
| `16565` (11-02 21:52) | `79461` | 444 s, `relay not ready … expected commit 04d728f1` |
| `16615` (11-04 21:43) | `79746` | `Error: developer merged !2 timed out after 900000ms` |
| `16627` (11-04 22:38) | `79825` | `Error: developer merged !2 timed out after 900000ms` |

Four other main pipelines in that window (`16547`, `16592`, `16613`, `16616`) were green, so
this is not "always red" — it is "red on the merge step often enough to be the default".

`79825` shows the whole failure and it is not the developer's. At `22:53:41` the tester set
`status::deploy-approved`; the relay dispatched the developer at `22:53:46`; and
`src/tools/core/gitlab-actions.ts:496` answered:

```ts
if (!specMerge && !labels.includes(HUMAN.approved)) {
  return { merged: false, reason: "not_human_approved", … };
}
```

`human::approved` is written only when a person presses Approve in GitLab. Nobody does that in
a throwaway `test-*` project. The gate cannot open — not in 15 minutes, not ever — and the
suite burns `AGENT_WAIT_MS=900000` of the shared `kit-relay` resource group proving a known
negative: 1114 s on `79825`, 1903 s on `79746`.

The suite already writes the danger down and then accepts it
(`tests/workflow.integration.ts:1003-1013`):

```ts
// A deploy-approved MR still needs the human's GitLab approval before
// `mr_merge` will take it (the gate's own answer names both routes), so
// a timeout here is a missing approval as often as a stuck developer.
console.log("\n[12] Waiting for kit-developer to merge (deploy-approved needs " +
  "human::approved too)…");
```

**Change.** In step `[12]` only, decide whether the gate *can* open in this fixture and name
the reason instead of timing out. No new probing of GitLab: the suite creates and archives its
own `test-*` project, so it knows a person will never approve there.

- Add a pure predicate next to the wait loop:

  ```ts
  type MergeGateInputs = {
    /** True only for projects a person actually reviews. */
    humanApprovalPossible: boolean;
    /** False when the suite holds no token to read the project's merge settings. */
    settingsReadable: boolean;
  };

  /** Why `mr_merge` cannot succeed in this fixture, or [] when it can. */
  function mergeGateBlockers(i: MergeGateInputs): string[] {
    const blockers: string[] = [];
    if (!i.humanApprovalPossible) blockers.push(
      "human::approved cannot exist here: it is written only by a person " +
      "approving in GitLab, and this is a test-* project",
    );
    if (!i.settingsReadable) blockers.push("project merge settings could not be read");
    return blockers;
  }
  ```

  `humanApprovalPossible` is `false` unless `KIT_INTEGRATION_HUMAN_MERGE=1` is set, which is
  how a human-run suite against a project they do approve declares itself. Default is the CI
  fixture: false.

- `[12]` branches: with blockers, print `not testable here: <reason>` and record a skip; with
  none, run today's `waitFor` unchanged, keeping `onTimeout: dumpRelayEvents`.

- A skip needs a third outcome. Today `record(name, passed, error?)` (:98) and the summary at
  :1072 (`Passed: ${checks.length - failed.length}`) have two states, so a skip recorded as
  passing reads as a proof. Add `recordSkip` plus `checkTotals`, a `Skipped:` column, and a
  closing line that stops saying "All checks passed" when anything skipped. See §4 on where
  that code comes from — do not depend on an unmerged branch.

- Prove the *reason* rather than a timeout. After the developer's turn, read the MR's last
  `kit-developer` note and record the gate's answer (the `mr_merge` refusal names both doors).
  One API call; if the note is missing, record the skip only and note that no answer was seen.

**Acceptance.** On the CI fixture, `[12]` finishes in seconds, prints
`not testable here: human::approved cannot exist here …`, and the summary reads
`Total: N | Passed: N-2 | Skipped: 2 | Failed: 0`. With `KIT_INTEGRATION_HUMAN_MERGE=1`, the
original wait runs unchanged. A unit test covers `mergeGateBlockers` for both inputs.

**What this does not fix.** A skipped `[12]` proves no agent merge. The live proof has to come
from a project where a person approves, which is the manual run above.

## 2. `--dry-run` skips the only call that can fail (P2)

**Observation.** `scripts/cleanup-projects.ts:123` and `scripts/remove-archived-projects.ts:119`
both `continue` before the request when `dryRun` is set, so a dry run never exercises a
permission. Two questions then have no answer: "does the cleanup token work?" and "which
revision is live?".

`cleanup-projects` printed `deleted=0 failed=217` (`79841`) on a bare `403 Forbidden` for the
fourth night running. `!131` owns the message; this item owns the *check*.

**Change.**

- In both scripts, keep the "act on nothing" rule and add one probe before the loop when at
  least one target exists: `GET /projects/:id` on the first target.
  - Success → `probe: token can read <path> (access_level=<n>)`.
  - `403` → `probe: token cannot read <path> — the token, not the selection, is the problem`
    and `failed = 1`, so a dry run cannot be green while the real run is guaranteed to 403.
    A probe 403 does not claim write permission; the line says "read", and the summary still
    says what the real run would attempt.
- Exit semantics hold: `--dry-run` exits 0 when the probe passes, 1 on a probe 403. That is the
  one case where "nothing to do" and "nothing allowed" must not read the same.

**Acceptance.** With a token that lacks Owner, `--dry-run` prints the probe line and exits 1
without archiving or deleting anything. A `fetchImpl` stub returning 403 for `/projects/:id`
reproduces it offline; the existing dry-run tests (summary line, zero mutations) still pass.

## 3. Evidence for the guardian, not a change (P3)

Guardian `!130` correctly left two items unprescribed last night: `steward-review` red on a
token read, and `wait` timing out after `deploy` reported success. Tonight's `79844` is green
and `wait` passed in 4 s, so neither reproduces.

One line belongs in the record: `16520` and `16565` failed `wait` a *different* way — `relay
healthy but wrong revision`, 50 attempts, the live commit being an older merge. That is a
deploy that did not ship the commit it was told to ship, not a stalled rollout. The guardian's
item 3 is a different symptom and should not absorb it.

No code change in this spec.

## 4. What must not be re-opened

- `!133` landed the supervisor 522 retry (`src/runtime/dispatch-retry.ts`) and the named
  `steward-review` page guard.
- `stalled-merges` is doing its job: `79842` printed `read=5 approved=5 pages=2` and stayed
  green; `!118` sits approved since 10-31 with `approved_by: []` because nobody pressed
  Approve. That is the human gate working, not a defect.

## Not in this spec

- `!126`'s `mergeGateConfig` / `mergeGateOutcome` collapse. That MR is `changes-requested` and
  owns its own fix; the `recordSkip` / `checkTotals` helper referenced in §1 is
  `changes-requested` code on an unmerged MR, so this spec writes the small helper here
  instead of depending on it. Item 1 stands either way: the fixture check is about identity
  (the project no human approves), not about settings.
- Widening `GITLAB_CLEANUP_TOKEN`. Grants are a human action; item 2 makes the ask legible
  instead of making it smaller.
- Enrolling `slopkit/agency` in protector.

## Testers

- Run the integration suite against a fixture project: `[12]` skips in seconds with the reason
  line, and the summary's `Skipped:` count grows by two.
- Run `cleanup-projects.ts --dry-run` with a token that lacks Owner: one probe line, exit 1,
  zero archive calls in the trace.
- Nothing here changes a merge, a label, or an agent's tool surface.
