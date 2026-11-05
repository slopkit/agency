---
mr_iid: 136
---
# SPEC: a gate that cannot open

Steward review, 2026-11-05. Last night's review (`!127` → `!133`) closed the retry-and-name
hole: a supervisor read now retries, the steward job prints which pipeline it belongs to, and
the page guard waits instead of checking once. All three landed on `e06a5a3` and tonight's
`steward-review` job `79844` is running under them.

What is left is a different shape of hole, and it is the same shape four times. A check
decides whether something *can* happen, the deciding input is missing, and the code answers
"no" — then spends fifteen minutes proving it. No line anywhere says "this could not have
happened here", and no human is asked for the one thing that would let it happen.

## 1. The integration gate waits 15 minutes for a merge its own test project forbids (P1)

**Observation.** `test-integration-main` has been the red job in six of the eleven
default-branch pipelines since 10-31, and every one of them died at a wall clock the suite
chose for itself.

| pipeline | job | result |
|---|---|---|
| `16433` (10-31 08:52) | `78702` | 393 s, `relay not ready … expected commit 736faa62` |
| `16444` (10-31 09:12) | `78742` | `Error: scaffolder split MR timed out after 900000ms` |
| `16514` (10-31 18:44) | `79184` | `Error: developer merged !2 timed out after 900000ms` |
| `16520` (10-31 20:03) | `79221` | `Error: reviewer resolution on !2 timed out after 900000ms` |
| `16565` (11-02 21:52) | `79461` | 444 s, `relay not ready … expected commit 04d728f1` |
| `16615` (11-04 21:43) | `79746` | `Error: developer merged !2 timed out after 900000ms` |
| `16627` (11-04 22:38) | `79825` | `Error: developer merged !2 timed out after 900000ms` |

(Four other main pipelines in the window — `16547`, `16592`, `16613`, `16616` — were green,
so this is not "always red", it is "red on the merge step often enough to be the default".)

`79825` shows the whole failure and it is not the developer's. At `22:53:41` the tester set
`status::deploy-approved`. The relay then dispatched the developer (`22:53:46`,
`status::deploy-approved` → developer), and `src/tools/core/gitlab-actions.ts:496` answered it:

```ts
if (!specMerge && !labels.includes(HUMAN.approved)) {
  return { merged: false, reason: "not_human_approved", … };
}
```

`human::approved` is written only by a person pressing Approve in GitLab. Nobody does that in
a throwaway `test-*` project. So the gate cannot open — not in 15 minutes, not ever — and the
suite burns `AGENT_WAIT_MS=900000` of the shared `kit-relay` resource group proving a known
negative. Today that cost 1114 s (`79825`) and 1903 s (`79746`); `!125` was queued behind
`!126` for 44 minutes the same way on 11-03.

**Evidence that the suite knows and does not act.** The wait is wrapped in a comment that
states the danger and then accepts it (`tests/workflow.integration.ts:1003-1013`):

```ts
// A deploy-approved MR still needs the human's GitLab approval before
// `mr_merge` will take it (the gate's own answer names both routes), so
// a timeout here is a missing approval as often as a stuck developer.
console.log("\n[12] Waiting for kit-developer to merge (deploy-approved needs " +
  "human::approved too)…");
```

And the project the suite creates is configured by `mergeGateConfig`, whose reader
(`mergeGateOutcome`) has an "untestable here, skip" branch already. It is unreachable on an
instance where `/approval_rules` answers 404, because a missing field is collapsed into
`false`/`unknown` and the skip needs two real "no"s. That was the reviewer's mandatory
finding 2 on `!126`, which has been `status::changes-requested` since 11-03 22:39 with nobody
picking it up. This spec does not depend on that fix landing: the suite can ask direct
questions today.

**Proposed change.** `tests/workflow.integration.ts`, step `[12]` only. Before waiting,
find out whether the gate can open and name the reason instead of timing out.

- New, next to `mergeGateConfig`:

  ```ts
  type MergeGateInputs = {
    /** `none` when the project reports no approval rules at all. */
    approvalsRequired: number | "none" | "unknown";
    /** Whether an agent in this throwaway project can ever be approved. */
    humanApprovalPossible: boolean;
    pipelineRequired: boolean | null;
  };

  /** Why `mr_merge` cannot succeed in this project, or null when it can. */
  function mergeGateBlockers(i: MergeGateInputs): string[] {
    const blockers: string[] = [];
    if (!i.humanApprovalPossible) {
      blockers.push(
        "human::approved cannot exist here: it is written only by a person " +
        "approving in GitLab, and this is a test-* project",
      );
    }
    if (i.pipelineRequired === null) {
      blockers.push("project merge settings could not be read");
    }
    return blockers;
  }
  ```

- `humanApprovalPossible` is false unless the project is one a person actually reviews. The
  suite already knows its own fixture: `test-*` projects under `CLEANUP_GROUP` are created and
  archived by CI. Pass that as the input rather than probing it.

- `[12]` becomes:

  ```ts
  const blockers = mergeGateBlockers({ …, humanApprovalPossible: false });
  if (blockers.length) {
    for (const b of blockers) console.log(`  not testable here: ${b}`);
    recordSkip(
      "kit-developer merged after deploy-approved",
      `merge gate cannot open in this fixture — ${blockers[0]}`,
    );
  } else {
    /* today's waitFor, unchanged, with the same dumpRelayEvents onTimeout */
  }
  ```

- The skip needs a third outcome. `main` today has one notion of a result —
  `tests/workflow.integration.ts:98` `record(name, passed, error?)` and a summary at `:1072`
  that counts `Passed: ${checks.length - failed.length}` — so a skip recorded with
  `record(name, true, reason)` would land in `Passed:` and read as a proof. `!126`'s branch
  already has the helper (`396d03a`: `recordSkip` plus `checkTotals`, a `Skipped:` column, and
  a closing line that stops saying "All checks passed" when anything skipped). Take it from
  there rather than writing a second copy.

**What this does not fix.** No agent merge is proven by a skipped `[12]`. The live proof has
to come from somewhere a person does approve. Two candidates, and this spec takes the
cheaper one:

- After the skip, `record` the developer's *answer* instead: `mr_merge` returns
  `reason: "not_human_approved"` with a detail string. Reading it back from the MR's last
  `kit-developer` note costs one API call and proves the gate refused for the right reason
  rather than that it timed out. Land this as part of the same item.

**Acceptance.** On a fixture project with no approval possible, `[12]` finishes in seconds,
prints `not testable here: human::approved cannot exist here …`, and the summary reads
`Total: N | Passed: N-2 | Skipped: 2 | Failed: 0`. On a project where a human approval exists
(a manual run with `KIT_INTEGRATION_HUMAN_MERGE=1`), the original wait runs unchanged.

## 2. `--dry-run` skips the only call that can fail (P2)

**Observation.** `scripts/cleanup-projects.ts:123` and `scripts/remove-archived-projects.ts:119`
both `continue` before the request when `dryRun` is set, so a dry run never exercises a
permission. `scripts/wait-relay-ready.sh` is what integration prints when the relay is not
ready. Neither is why the night is red, but together they make the two obvious questions
unanswerable: "does the cleanup token work?" (no dry run can say) and "which revision is
live?" (the failure prints the SHA and nothing else).

`cleanup-projects` has printed `deleted=0 failed=217` (`79841`, tonight) on a bare
`403 {"message":"403 Forbidden"}` for the fourth consecutive night. `!131` owns the message.
This item owns the *check*: a dry run should still prove the token can do the thing.

**Proposed change.**

- In both scripts, the dry-run branch keeps its "act on nothing" rule but gains one probe
  before the loop, when at least one target exists:

  ```ts
  // A dry run that touches nothing cannot prove the token can. Ask GitLab for the
  // one thing the real run needs: archive/delete permission on a target it will not
  // actually change. `GET /projects/:id` is readable by any role, so the probe is a
  // permission *read*, not a mutation: 403 means the token, not the code.
  ```

  Concretely: `GET /projects/:id` on the first target, and on success print
  `probe: token can read <path> (access_level=<permissions.project_access.access_level ?? none>)`.
  A `403` there is reported as `probe: token cannot read <path> — the token, not the
  selection, is the problem` and sets `failed = 1` so a dry run cannot be green while the
  real run is guaranteed to 403.

- Keep exit semantics: `--dry-run` still exits 0 when the probe passes and the selection ran.
  It exits 1 on a 403 probe, which is the one case where "nothing to do" and "nothing allowed"
  must not read the same.

**Acceptance.** With a token that lacks Owner, `--dry-run` prints the probe line and exits 1
without archiving or deleting anything. A `fetchImpl` stub returning 403 for `/projects/:id`
reproduces it offline; the existing dry-run tests (summary lines, zero mutations) still pass.

## 3. Evidence for the guardian, not a change (P3)

Guardian `!130` split `!131` last night and left two items unprescribed, both correctly:
`steward-review` red (a reading failure on its token) and `wait` timing out after `deploy`
says success. Tonight's `79844` is green so far and `wait` passed in 4 s, so neither
reproduces today.

One line is worth adding to the record: `16520` and `16565` failed `wait` in a *different*
way — `relay healthy but wrong revision`, 50 attempts, the commit that was live being an
older merge. That is not a rollout that stalled; it is a deploy that did not ship the commit
it was told to ship. The guardian's item 3 ("deploy reports success, three minutes later
`wait` gives up") is a different symptom and should not absorb this one.

No code change proposed. Named here so the next guardian run does not merge the two.

## 4. The page guard cannot fail the job it is guarding (P1, same night)

**Observation.** Tonight's `steward-review` job `79844` exited **success** at `02:03:37` and
then its `after_script` printed, three minutes later:

```text
2026-11-05T02:06:41.829607Z ERROR: MISSING roles/steward/daily/2026-11-05.md (slopkit/kit-memory answered 404)
2026-11-05T02:06:41.830170Z WARNING: after_script failed, but job will continue unaffected: exit status 1
2026-11-05T02:06:41.831000Z Job succeeded
```

`!133` landed the wait (12 × 15 s) and the named `ERROR: MISSING` line, and the file's own
comment says "this proves it landed … it never turns a failed session green". That half is
true and the other half is not: **GitLab runs `after_script` with `allow_failure` pinned on**.
Its exit code is discarded, so the one check that can tell "the session worked" from "the
session was created and did nothing" cannot red the pipeline. `!135` is currently documenting
this line as the signal a reader should trust ("if it did not, `ERROR: MISSING` ends the
trace"), which is the reading that makes the gap expensive.

It also fires too early. The session was created at `02:03:37`; the guard's last attempt was
`02:06:41`, 184 s later, and this page is being written at ~`02:4x`. A page guard whose budget
is shorter than a normal run reports the normal case as a miss — and because it cannot fail the
job, nothing downstream ever distinguishes the two.

**Proposed change.** Move the check out of `after_script` into a job of its own, in the
`maintenance` stage, so its failure is a real failure with a name.

- `.gitlab-ci.yml`, new job `steward-page` after `steward-review`:

  ```yaml
  # `after_script` cannot fail a job (GitLab marks its result allow_failure), so a
  # page guard living there can only warn. This one is a job: red, named, and the
  # pipeline says steward-review was dispatched without proof.
  steward-page:
    extends: .test_node
    stage: maintenance
    needs: []
    variables:
      GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN
      GITLAB_HOST: gitlab.techtailors.net
      STEWARD_PAGE_WAIT_S: "1800"
    script:
      - node --experimental-strip-types scripts/assert-steward-page.ts --date "$(date -u +%F)" --wait-s "$STEWARD_PAGE_WAIT_S"
    rules:
      - if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_MAINTENANCE == "1"
        when: always
      - when: never
  ```

- New `scripts/assert-steward-page.ts` takes the polling loop out of the YAML (where it cannot
  be tested) and keeps the same output contract: one line per attempt, then either
  `steward page present: <path>` or `ERROR: MISSING <path> (slopkit/kit-memory answered <code>)`
  and exit 1. `--wait-s` default 1800.
- The `after_script` block is deleted, not kept as a warning: two copies of one check is the
  duplication this repo has spent three specs removing.
- `!135`'s sentence about the trace is right once this lands (the miss is in a job, not a
  discarded hook). It is wrong until then; if `!135` merges first, its closing paragraph needs
  one line saying where the guard's failure actually shows up.

**Acceptance.** With `steward-review` green and no page, the pipeline is red on
`steward-page` alone, and its trace ends with the `ERROR: MISSING` line. With the page written
inside the window, the job prints `steward page present` and exits 0. A 404 held for the whole
window exits 1; a 200 on the first attempt exits 0 without sleeping.

`src/ci/steward-job.test.ts` is the file that pins the guard today, so it moves with it
rather than being deleted: the `seq 12` / `sleep 15` / `CODE="${CODE:-000}"` / `ERROR: MISSING`
expectations become a test over `scripts/assert-steward-page.ts` (fake fetch: 404 × N then 200
exits 0 with one `present` line; 404 for the whole window exits 1 with the named line; 200 on
the first attempt makes no sleep call), plus one assertion on the job that there is **no**
`after_script:` in the `steward-review` block any more. A YAML test that keeps asserting the
guard lives in `after_script` is the test passing on the defect.

## 5. What is fixed and must not be re-opened

- Supervisor 522 handling: `!133` landed `src/runtime/dispatch-retry.ts`; `steward-daily.ts`
  and `guardian-daily.ts` both retry the pre-key read.
- The `steward-review` page guard: waits 12 × 15 s, and names the pipeline it checks.
- `stalled-merges`: `79842` printed `read=5 approved=5 pages=2`, `stalled !118 status::approved pipeline 103h`,
  and stayed green. `!118` has been an approved docs MR since 10-31 with `approved_by: []`;
  the tracker is doing its job, the human gate is not being pressed. Not a defect.

## Research

Three sources, cited where they change a decision rather than to decorate the item.

- **Fail fast on non-retryable conditions, then fail visibly.**
  <https://www.momentslog.com/development/background-job-retry-policy-checklist-how-to-prevent-queues-from-amplifying-production-failures>
  — "fail fast for invalid input, missing permissions, malformed payloads, and other
  non-retryable conditions." A merge gate that is known closed is exactly that class: the 900 s
  wait is the "amplifying" the piece warns about, and it costs a shared resource group every
  time. It is also the rule item 2 applies to a dry run: the probe answers the one non-retryable
  question (can this token act?) before the loop.
- **A preflight is part of the operation, not an extra one.**
  <https://ai-solutions.wiki/patterns/fail-early-automation/> — ordering operations so the
  cheap, decisive check runs first, and keeping runs idempotent so a re-run converges. Moving
  the page guard out of `after_script` is the same idea at the CI layer: a check whose result
  cannot change an outcome is not a check.
- **Least privilege means naming the missing grant, not widening the token.**
  <https://www.microsoft.com/en-us/security/blog/2026/07/16/least-privilege-for-ai-agents-identity-access-and-tool-binding/>
  — keep the baseline minimal and make the elevated grant a deliberate, visible act. This is why
  neither item here asks for a bigger `GITLAB_CLEANUP_TOKEN`; `!131` and item 2 make the ask
  legible instead.

## Not in this spec

- `!126`'s `mergeGateConfig` collapse. That MR is `changes-requested` and owns its own fix; if
  it lands first, item 1 still stands (the fixture check is about identity, not settings).
- Widening `GITLAB_CLEANUP_TOKEN`. Grants are a human action; `!131` and item 2 both make the
  ask legible instead of making it smaller.
- Enrolling `slopkit/agency` in protector.

## Testers

- Run the integration suite against a fixture project and confirm `[12]` skips in seconds with
  the reason line, and that the summary's `Skipped:` count grows by the two recorded skips.
- Run `cleanup-projects.ts --dry-run` with a token that lacks Owner and confirm one probe line,
  exit 1, and zero archive calls in the trace.
- Nothing in this spec changes a merge, a label, or an agent's tool surface.
