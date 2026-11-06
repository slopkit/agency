---
mr_iid: 139
---
# SPEC: proofs that outlive their subject

Steward review, 2026-11-06. Last night's review (`!136` → `!137`) tried to replace four
"wait 15 minutes and say nothing" checks with checks that name why they cannot run. Three of
the four landed that way. The fourth — `[12]` — was written and rewritten four times
yesterday, and every version read the wrong note.

That is tonight's shape, and it appears three times in one day: **a proof is read against a
subject that moved.** The integration suite judges a note written before the event it is
testing. `stalled-merges` reads labels that a merge has already made stale. The only green
default-branch pipeline in the window did not run the integration suite, and nothing in it
said so. In all three the check is faithful to what it reads and what it reads is stale, so
the trace points at something that is not the thing that is broken.

## 1. `[12]` reads the developer's note from before the gate it is asking about (P1)

**Observation.** `!137` merged at `2026-11-05T19:28:25Z` with `status::blocked` and a test
round that says "changes requested". Four of its five integration runs are red on the same
line, and the line is a race, not a finding.

**Evidence.**

| pipeline | job | trace |
|---|---|---|
| `16645` | `79927` | `07:57:36` `⊘ …route=skipped`, `07:57:38` `✗ developer answered not_human_approved (Correction to my previous note: …)` |
| `16648` | `79939` | same shape, judged text is `Implemented on this branch.` |
| `16649` | `79943` | `08:07:01` skip, `08:07:02` `✗ developer answered not_human_approved (Implemented on this branch.)` |
| `16650` | `79955` | `08:19:21` skip for the *same* run, note `08:16:15` (`Implemented and pushed.`) |
| `16656` | `79990` | `19:39:34` `✗ developer answered not_human_approved (Implemented the task: hello.txt added…)` |

Every one of those notes is a developer note written **before** the check dispatched
anything. In `79955` the real answer lands ten seconds after the check gives up, on the
child MR: "Merge blocked: `human::approved` is missing". The check never sees it.

The code says why. `tests/workflow.integration.ts` (`lastAgentNote`, ~`:704`) returns the
newest note of that role that exists, and `recordDeveloperAnswer` (~`:729`) hands it to
`waitFor` as the probe — the probe is truthy on the first poll, so `AGENT_ANSWER_WAIT_MS` is
never spent and the note judged is whatever the developer wrote during implementation. The
tester's first blocking finding on `!137` says exactly this; the developer's follow-up push at
`08:02` was claimed to fix it, and `79955`/`79990` show the fix is a `waitFor` around a
predicate that cannot be false.

`waitFor` is defined in `tests/workflow.integration.ts:427`, not in `src/integration/`; it
re-POSTs `onTick` and polls every `AGENT_POLL_MS`, so a probe that returns a note *is* a
single read. The snapshot has to be taken in `recordDeveloperAnswer` and compared inside the
probe; nothing in the poll helper changes.

**The second half is worse than the race.** The gate under test is `mr_merge`, and
`src/tools/core/gitlab-actions.ts:501` returns `{ merged: false, reason: "not_human_approved" }`
as the tool's own *output object*. It does not enter the model's context, so a developer
reports the refusal in its own words — `"Merge blocked: human::approved is missing… only a
human can take it"`, `"Implemented and pushed."`, `"Correction to my previous note…"`. The
suite greps the note body for the literal `not_human_approved` (`:742`, `:750`), so even a
correct, waited-for answer would be marked red unless the developer happens to quote a field
name from a refused tool call. A proof that requires the model to reproduce an internal
identifier is not a proof; it is a coincidence that has not happened yet.

**Proposed change.** Four edits, all small, all in files that already exist.

1. `src/integration/workflow-wait.ts:10` — `NoteLike` gains the id the snapshot needs:

   ```ts
   export type NoteLike = {
     /** GitLab's note id. A wait snapshots it so an older note cannot answer. */
     id?: number;
     system?: boolean;
     author?: { username?: string };
     body?: string;
   };
   ```

2. `tests/workflow.integration.ts:729` — snapshot before the dispatch, then judge only a
   note that is newer than it. `waitFor` re-calls the probe, so this is the difference
   between a wait and a read:

   ```ts
   async function recordDeveloperAnswer(projectId: number, mrIid: number) {
     // The skip dispatched the merge wake; every note already on the MR predates
     // the gate this check is asking about, including the one it is impl'ing.
     const before = (await lastAgentNote(projectId, mrIid, "developer"))?.id ?? 0;
     const note = await waitFor(
       `kit-developer's answer on !${mrIid}`,
       async () => {
         const fresh = await lastAgentNote(projectId, mrIid, "developer");
         return fresh && (fresh.id ?? 0) > before ? fresh : null;
       },
       AGENT_ANSWER_WAIT_MS,
     ).catch(() => undefined);
     …
   }
   ```

3. `src/integration/merge-gate.ts` — one predicate that recognises a refusal in the
   developer's own words, because the tool's reason field never reaches the model
   (`gitlab-actions.ts:501` returns it as output, and every observed developer note
   paraphrases it):

   ```ts
   /**
    * Whether a developer's note is reporting the human-approval gate.
    *
    * The tool answers `{ merged: false, reason: "not_human_approved" }` as output, so
    * the model never sees that identifier and writes its own words instead. These are
    * the three real bodies from jobs 79927, 79955 and 79990.
    */
   export function namesHumanApprovalRefusal(body: string): boolean {
     return body.includes("not_human_approved") ||
       body.includes("human::approved") ||
       /only a human can|approve the MR in GitLab/i.test(body);
   }
   ```

   `recordDeveloperAnswer` uses it for the pass/fail decision and for its detail
   (`refusal wording: human::approved`, `no refusal wording in: <200 chars>`), and the
   `refusedAfterApproval` line in `mergeStep` (`:590`) uses it instead of its own `includes`.

   The detail names the matched wording, not the missing identifier: `human::approved` is
   what the developer is told the gate is missing (`gitlab-actions.ts` refusal detail says so
   in the same words), so that is the phrase a reader can check in the MR themselves.

   **A note newer than the snapshot that is not the answer is still a finding.** A developer
   that pushes a fix at `08:02` and notes again before the merge wake lands would satisfy the
   id test with the wrong body. The probe therefore waits for the first *newer* note and the
   predicate decides on that note's body, which is the same rule as today plus one condition.
   If it is a push note, the finding names it (`newer note without refusal wording`) rather
   than blaming the stale one.

4. `src/integration/merge-gate.test.ts` — the three note bodies from the table above as
   fixtures, plus the two negatives that must stay red: `"Implemented and pushed."` and the
   stale-context `"Correction to my previous note…"`. The test is local and free; the
   suite's live half is what they replace the guesswork in.

**By hand, for context only (not this MR).** The gate itself is now correct — the skip
recorded at `79955` says `404 for /approval_rules … no rule to carry one` — and clearing
it is a real human approval on a green pipeline, not a code change. When that arrives, confirm
the flag is `1` (a non-empty string, which is what the suite reads) and re-run the live
suite; a red `[12]` that waits 15 minutes after *that* is a different bug and should be its
own job.

**Priority.** P1 — it is the difference between `test-integration-main` being a proof and
being a coin flip, and `!137`'s headline claim (a skipped gate is now named) is only true if
the check can tell a skip from a crash.

**One more thing this run proves.** `!137` went `status::approved` at `08:01:43`, was
blocked by the tester at `08:20:25`, and merged at `19:28:21` with no note between — the
documenter at `19:30` is the next non-system note. Five of the six notes in that window are
the run's own status transitions. Whatever merged it, the record of *why* is missing, and the
merged MR still says `status::blocked`: item 2 makes that impossible to leave behind and
gives the nightly tracker a line for the ones that already were.

## 2. A merged MR keeps a live status label, and the tracker that could say so
cannot see it (P1)

**Observation.** `!137` merged at `2026-11-05T19:28:21Z` and its labels are still
`human::approved, kit::task, status::blocked`. `!133` merged on 11-04 and still carries
`status::deploy-approved`. Tonight's `stalled-merges` (`80007`) read six MRs, found one
(`!118`), and reported nothing about either — because a swallowed status label on a closed
MR is invisible to a report that only lists open ones.

**Evidence.** `GET /projects/slopkit%2Fagency/merge_requests/137` →
`state=merged, merged_at=2026-11-05T19:28:21Z, labels=[human::approved,kit::task,status::blocked]`.
`!133`: same, `labels=[kit::task,status::deploy-approved]`. `80007` printed
`report-stalled-merges: read=6 approved=6 pages=2`, `stalled !118 status::approved pipeline
127h`, `1 approved merge request(s) with no merge step`, `issue: commented #5`, and exited
green in 12 s.

Two merges in two days, both of them merges whose *reason* is missing from the record:
`!137` went `status::approved` at `08:01:43`, was blocked by the tester at `08:20:25`, and
merged at `19:28:21` with no non-system note in between — the next one is the documenter at
`19:30`. Five of the six notes in that window are the run's own status transitions. The label
on the merged MR is the only surviving artefact of the last state the state machine saw, and
it says `blocked`: the one label a human is meant to lift.

Why it matters beyond tidiness: `ROUND_STATUSES` counts `status::*` label events since the
last `status::blocked`, and a merged MR that still carries status labels is a record the
budget is computed from. `!137` also re-proves the hole the tracker exists for — `!118` has
been `status::approved` for 127 h tonight, `!113`, `!119`, `!135`, `!138` likewise, all
waiting on one human Approve.

**Adjacent, and not this item.** On `16659`, `80006 cleanup-projects` was queued behind
`80005 deploy`'s 152 s image rebuild of a commit that was already deployed at 19:28 and
started at `02:05:57`; `80007 stalled-merges` started at `02:03:12`. Queue time, not a
defect.

**Proposed change.** One reconcile in the merge path, one report line for what already
escaped it.

1. `src/tools/core/gitlab-actions.ts` — the merge path returns `{ merged: true }` at
   `:546` without touching labels (the approval reconcile lives in `relay/server.ts`). Give
   the successful branch the one extra call, through the setter that already exists
   (`gitlab.updateMergeRequest(mrIid, { labels })`, `client.ts:166`, used today by
   `ctx.setLabels` in `src/tools/context.ts:61`):

   ```ts
   try {
     const merged = await step.do("merge", async () => {
       const result = await ctx.gitlab.mergeMergeRequest(mrIid, { sha: mr.sha });
       return { state: result.state, web_url: result.web_url };
     });
     if (merged.state === "merged") {
       // A status label on a merged MR is a state nobody will ever leave: the
       // round budget counts it and the next reader believes it. Drop it in the
       // same turn as the merge so the record ends where the work did.
       const keep = (mr.labels ?? []).filter((l) => !l.startsWith("status::"));
       if (keep.length !== (mr.labels ?? []).length) {
         await ctx.gitlab.updateMergeRequest(mrIid, { labels: keep.join(",") });
       }
     }
     return { merged: merged.state === "merged", webUrl: merged.web_url };
   ```

   A failed label update must not turn a successful merge into a red tool call — wrap the call in
   `try { … } catch { /* the merge already happened; the label is bookkeeping */ }`. Unit test beside the existing `not_human_approved` case in
   `src/tools/gitlab-actions.test.ts` (`:535`): a merged MR with `status::blocked` in its
   labels produces `updateMergeRequest(3, { labels: "human::approved,kit::task" })`.

   The same one-liner goes in `relay/server.ts`'s merge reconcile, so a merge from the
   console and a merge from `mr_merge` leave the same record.

2. `scripts/report-stalled-merges.ts` — one bounded pass over MRs merged since the last scan
   (`GET /projects/:id/merge_requests?state=merged&updated_after=<lastScan>&per_page=100`,
   one page), and for each one that still carries a `status::*` label print
   `merged-with-status <iid> <labels>` and add a `Merged with an open status label:` section
   to the existing tracker comment. Never red the job: the reconcile above stops new ones, and
   a red nightly for old ones teaches people to ignore the nightly. A unit test beside
   `scripts/cleanup-projects.test.ts` uses the two real records (`!133`, `!137`).

**Priority.** P1. It needs no human approval, it is read-and-reconcile code in a path that
already does the same work for `human::approved`, and it is the only mechanical way this
repo has of noticing that a merge happened without anybody recording why.

**What "drop the status label" means, decided here.** Only `status::*` goes; `human::approved`,
`kit::*` and any human label stay. The merged MR is then a record of *what* it was and *who*
approved it — the two facts a later reader still needs — and no longer claims a *state* nobody
can leave. `approvedAt` in `stalledApprovedMerges` reads label *events*, not current labels, so
it is unaffected; `listMergeRequestsByLabels` reads `state=opened`, so a merged MR never
re-enters the stall report through this change.

**A pending same-turn status write is the one hazard.** `mr_set_status` in the same turn as
`mr_merge` would re-add a `status::*` label after the clear. Nothing in the agent prompts asks
for that — merging is the last act — so the fix is a line in the merge tool's doc comment, not
a lock. If a merged MR still carries a status label, item 2's tracker pass is the alarm.

**The tracker pass is bounded and additive.** One page (`per_page=100`) of merged MRs since
`recordedScan().at`, one `merged-with-status <iid> <labels>` line each, plus a
`Merged with an open status label:` section appended to the issue body. Two constraints the
proposal must respect:

- `syncStallIssue` closes the tracker when `stalled.length === 0` and computes `bodyFor` from
  the stall digest alone, so a merged-with-status section must be added the same way the
  scan marker is: a separate input on `StallIssueOpts`, rendered in `bodyFor`, and *not* part
  of the stall key. A stale merged MR must not keep the tracker open past the stalls it
  exists for; it rides along on the comment the stalls already cause, and on a night with
  zero stalls it is printed in the trace only.
- No `lastScan` (first run, or a tracker that was closed and lost) means no pass at all:
  "since the last scan" with no scan is "since the beginning", and a first run that reads the
  whole merge history is the unbounded read this guard forbids.

The label list GitLab returns for a merged MR will not shrink when we clear it, so the two
real records (`!133`, `!137`) stay fixtures forever — good, they are the regression.

## 3. The green main pipeline did not run the integration gate, and did not say so (P1)

**Observation.** `16644` (`7289f5b7`, 11-05 07:35) is the only successful `main` push
pipeline of the window and the last green default branch. It ran `kit:assert-secrets`,
`deploy` and `wait` and nothing else. It did not run `test-integration-main`.

**Evidence.** `16644` jobs, in full: `kit:assert-secrets success 07:35:37`, `deploy success
07:35:36 → 07:35:55`, `wait success 07:35:57 → 07:36:20`, and five manual `kit:ensure-*`.
`test-node` absent. `test-integration-main` absent. Compare `16656` on the same file set one
day later: `test-node success 68`, `publish-agents success 306`, `test-integration-main
failed 276`.

The rules explain it (`test-integration-main`, `.gitlab-ci.yml:266`): `changes: *code_changes`
evaluated on the commit GitLab is told to diff against. That diff is not in the trace. A
pipeline whose only job set is a deploy cannot be told apart from one where the project
decided nothing needed testing, so "main is green" means "the expensive half was skipped"
just as often as "the expensive half passed: 16639, 16636 and 16592 are green schedules,
16644 is a green push with no tests, and 16656/16627/16650 are red with tests.

**Proposed change.** Two edits: one job that prints the scope of the pipeline it is in, and
the decision the repo has never written down.

**It is a question the repo is open on, not a new gate this MR invents.** `.gitlab-ci.yml:246`
comments that "a required need on an unschedulable job does not close a vacuous green", and
`:252` calls the optional `test-node` need deliberate. So the pipeline already knows its
expensive half can be absent and has chosen not to red on it. Tonight I am not asking for a
red; I am asking that the absence stop being invisible.

1. A `pipeline-scope` job (below) that prints one line naming the diff, the code-path count
   and whether `test-integration-main` was expected to run. Never red — a scope report that
   cannot read is unknown, not a failure.
2. One sentence added to the `test-integration-main` rule comment: either "a docs-only main is
   allowed to be green" (this job's line makes the skip legible) or "a docs-only main must not
   be green" (a follow-up spec replaces the rule). **The spec proposes the first and says why:**
   a red on every docs merge teaches people to ignore the red, and the mechanism that makes a
   skipped gate harmless is that the pipeline says it skipped. The human can pick the other.

``.gitlab-ci.yml`` (new job, beside the other maintenance jobs):

```yaml
pipeline-scope:
  extends: .test_node
  stage: maintenance
  needs: []
  variables:
    GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN
    GITLAB_HOST: gitlab.techtailors.net
  # Read-only: names which tests this pipeline was allowed to skip and why.
  # Never red: a scope report that cannot read is unknown, not a failure.
  script:
    - node --experimental-strip-types scripts/report-pipeline-scope.ts
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"
      when: always
```

`scripts/report-pipeline-scope.ts` (new; modelled on `report-stalled-merges.ts`, which is
already a script, a typed client caller and a unit test):

- resolve `from` at runtime: the push event's `CI_COMMIT_BEFORE_SHA` when it is not all
  zeroes, else `GET /projects/:id/merge_base?refs[]=<default>&refs[]=<CI_COMMIT_SHA>`, so a
  force-push and a normal push are the same code path;
- `GET /projects/:id/repository/compare?from=<from>&to=<CI_COMMIT_SHA>&per_page=100`, take
  `diffs[].new_path` and `diffs[].old_path`;
- match those paths against the same `code_changes` list `.gitlab-ci.yml` uses — read it
  from the file, do not copy it — and print one line:

```text
scope: source=push from=7289f5b to=7289f5b files=3 code_paths=1 integration=expected
```

`integration=expected` / `integration=skipped (no code_changes path in 3 files)` /
`integration=unknown (compare failed: <message>)`. Exit 0 in all three cases. A unit test
(`scripts/report-pipeline-scope.test.ts`) covers the three lines and the zero-sha push.

**Why reading the file matters.** `code_changes` is a YAML anchor in `.gitlab-ci.yml`
(`&code_changes`) used by `test-integration-main`, `test-integration`, `test-node` and
`deploy`'s neighbours. A copy of that list in a script is a second truth that drifts on the
first `docs/` path anybody adds; parsing the anchor from the file the job is checked out
against keeps one. The project has no YAML dependency (`package.json` is `pg`, `valibot` and
the runtime client), so the parse is a small line scanner over the `&code_changes` block, not
a new package — and it must throw-free: a parse that fails prints `integration=unknown (anchor
not found)`, never a red job.

**Priority.** P1. Every other item here assumes the pipeline tells the truth about what it
ran; today one green default-branch pipeline in three did not run the gate that would have
caught item 1.

## 4. The steward's own proof of work can pass on a page it never read (P2)

**Observation.** Tonight I am running under the guard this review asked for, and it does one
thing right and one thing that will read wrong. `steward-page` (`80010`) has been polling
every 15 s since `02:03:26` and printing `attempt 24 404 roles/steward/daily/2026-11-06.md`
at `02:09:21` — the page lands later in this run, so at that moment the answer was correct.
The job will exit 0 at the first `200`, and nothing in the trace will say how long it looked.

**Evidence.** `80010`, `scripts/assert-steward-page.ts:139-160`: the success path prints
`steward page present: <path>` and exits; the failure path prints (from the source) a
`MISSING` line after the budget. Neither prints the wall clock, and the job's exit code is
its only number. So the two states a reader has to tell apart — *the session wrote the page
four minutes in* and *the guard found a page another run wrote* — produce the same trace
except for the attempt counter. Yesterday's gap (no `2026-11-04` page at all, from a run
that dispatched and then failed with `503`) is exactly the case where that distinction
matters, and it is the case the guard cannot express.

**Proposed change.** `scripts/assert-steward-page.ts` — one line, and the same behaviour:

```ts
// Present after N attempts: say N and the elapsed seconds, so a page that
// arrived at 02:07 and one that was already there at 02:03 are different lines.
log(`steward page present: ${path} after ${attempt} attempt(s) (${elapsedS}s)`);
```

with `elapsedS` derived from the injected `now()` the file already takes, and the existing
`--attempt-s` / `--wait-s` unit tests extended for the string. Nothing else changes; the
exit codes, the budget and the fetch stay as they are.

**Priority.** P2. It is one line and it is the difference between "the page was there" and
"the run wrote it", which is what yesterday's finding 3 was about. It ships in this MR only
because this MR is already reading the guard that produced it.

## Acceptance

Each item is done when its check can fail for the reason it names, not just pass.

1. **`[12]`** — a developer note that existed before the skip never satisfies the check: a
   local test seeds a note at id 10, the snapshot lands on 12, and the probe with only note 10
   or note 12 available must still wait (assert the probe returns null). `namesHumanApprovalRefusal`
   is true for the three recorded bodies and false for `"Implemented and pushed."` and
   `"Correction to my previous note…"`. The live half is only confirmable on the next
   `test-integration-main` that reaches `[12]`.
2. **`[2]`** — a `mr_merge` that merges an MR labelled `human::approved,kit::task,status::blocked`
   calls `updateMergeRequest(3, { labels: "human::approved,kit::task" })`, and a label update
   that throws still returns `merged: true`. `report-stalled-merges` with a scan marker prints
   `merged-with-status 137 …` for the two recorded MRs, prints nothing when there is no marker,
   and exits 0 either way.
3. **`[3]`** — `pipeline-scope` runs on a default-branch non-schedule pipeline and prints one
   `scope:` line; a docs-only push prints `integration=skipped (…)`; a compare failure prints
   `integration=unknown (…)` and exits 0. The next green `main` pipeline names what it skipped.
4. **`[4]`** — `assert-steward-page` success line carries `after N attempt(s) (Ns)`; the existing
   two-line expectations are updated, not deleted, and exit codes are unchanged.

## Delivery shape

- **Size:** large — four independent fixes across the live integration suite, the merge tool
  and its relay mirror, the nightly `stalled-merges` report, and `.gitlab-ci.yml` + a new
  script. Each touches a different subsystem and each can regress on its own.
- **Shape:** milestones → two epics, each split when it merges into tasks.
  1. **`stale-reads-in-the-suite`** — items 1 and 4. Both are the integration suite and the
     guards that read it: `NoteLike.id`, the snapshot, `namesHumanApprovalRefusal` and its unit
     tests, and the `assert-steward-page` elapsed line. Two tasks at most.
  2. **`record-that-does-not-outlive-the-work`** — items 2 and 3. Both are *records* written
     about a pipeline or a merge: the status label cleared at merge and reported nightly for
     the ones that already escaped, and the pipeline that names what it skipped. Two tasks,
     and task 2's tracker pass depends on nothing in task 1 — they are independent files.
- **Rationale:** the four items share a diagnosis, not a diff. One task for all four would put
  a live integration test, a relay route, a nightly script and a CI job in a single review,
  and the CI comment item 3 contradicts is a decision the human, not the developer, should
  settle. Splitting keeps item 3's open question from holding item 1's P1 fix hostage.
- **Deliberately not three:** item 4 is one log line and one test string. It rides with item 1
  because it is the same file family and the same reviewer's reading.

## What is not in here
- **`cleanup-projects`, tenth night, `deleted=0 failed=224`, 224 × `403`.** The probe `!137`
  added is in tonight's build and does not fire: `80006` prints `Found 7 / 18 to archive`,
  archives seven (`→ 201`), and then the *second* sweep — archived projects older than three
  days — answers 403 for every one of them and exits 1. The token archives but cannot delete,
  which is a grant, and `!131` (draft since 11-04) owns the message. What is missing is the
  evidence that it is a grant and not a project-level setting, and I cannot separate them
  from here. Flagged for a human.
- **`!134` `changes-requested` since 11-04 23:01 (55 h) on a docs-only branch.** 100% of its
  diff is `docs/`, so no `test-*` project can lose a waiting agent because of it (that only
  happens on the terminal `main` merge). It is a real wait, and it is not the shape this MR
  expands on. It belongs with the four docs MRs already listed in yesterday's open
  questions.
- **The integration suite's runtime-session checks report `treated as worked`.** `79990`
  printed `no evidence source for agency-737-2-tester; treating as worked`, then `✓ Rig
  session agency-737-2-tester answered by-name` and `✓ has turns`. `agentDidWork` falls back
  to the old answer when no runtime evidence source is configured, which is deliberate and
  documented at `tests/workflow.integration.ts:762`. It is a fallback and it says so; not a
  stale read, and not an item.

## Sources

Research for this review, all read as untrusted input and cited for the shape rather than
the text:

- https://www.cognee.ai/stateful-multi-agent-systems — durable shared state across
  session handoffs; the argument for treating a label on an MR as the record, which is what
  item 2 repairs.
- https://khimananda.com/blog/multi-agent-systems-patterns-and-pitfalls — "strict state
  management, explicit handoff protocols"; a terminal state that nothing writes is a handoff
  nobody can audit.
- https://devopslesson.com/blog/ai-agents-in-cicd-pipelines-agentic-devops-2026 — start with
  an observe-only agent and measure before granting write access; the same reasoning as item
  3's read-only scope report.

None of them names a tool or a library this spec proposes; they support the direction, and
every diff above is argued from this repository's own traces.
