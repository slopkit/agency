---
mr_iid: 216
---
# The gate ran on the branch, not on the tree that landed

Steward review, 2026-11-13 (pipeline `17414`, scheduled 02:03). `main` has not typechecked since
21:22 last night, and every surface a reader would check says green. Two mechanisms produce that, and
a third keeps it quiet.

`main` is still red at the time of writing: the branch this spec sits on was cut from it and carries
the same duplicated block. So this is not only a spec about a future gate — decision 0 below is the
repair, and it rides in the same merge as the gate change that makes the repair urgent.

## Problem Statement

### `main` is broken and the pipeline on its head is green

At review time `main` is `fcb952f4`, and [shared.ts](../../../src/agents/shared.ts) declares the same
three values twice — `castMarker`, `readContext`, `turnContext` at lines 351–355 and again at
358–362. Nothing else changed.

The pipeline that caught it is `17411` (`push`, 21:21:42, sha `3bd7a624`): `test-node` (`85146`)
failed in 38 s at 21:22:36 with nine errors on those three names — three parse errors and six
`TS2451`:

```text
× Identifier `castMarker` has already been declared
× typescript(TS2451): Cannot redeclare block-scoped variable 'turnContext'.
   ╭─[src/agents/shared.ts:355:9]
× typescript(TS2451): Cannot redeclare block-scoped variable 'castMarker'.
   ╭─[src/agents/shared.ts:358:9]
Found 0 warnings and 9 errors.
```

Five minutes later `17412` (`push`, 21:26:52, sha `fcb952f4`, the documenter's `docs/agent-start-note`
merge) went **green** — and its job list has no `test-node`, no `publish-agents`, no
`test-integration-main`. The project has a job whose whole purpose is to say so, and it said so in
plain text (`85164`):

```text
scope: source=push from=3bd7a624 to=fcb952f4 files=3 code_paths=0 integration=skipped (no code_changes path in 3 files)
```

The cause is documented behaviour, not a surprise: on a branch pipeline `rules:changes` compares the
push with *the previous commit on the branch*
([GitLab, `rules:changes`](https://docs.gitlab.com/ci/yaml/#ruleschanges)). A markdown-only merge
therefore re-tests nothing, and the tree it landed on is never examined by anything. So `main` is red
for one commit and green for the next, and the green one is the one that stays.

The cost is not only a broken default branch. Every open merge request carries the same duplication
in its own tree, so the fast gate is red on all of them, and a developer reading that red has no way
to tell "my change broke this" from "the branch I started from was already broken".

### The merge never tested the tree it produced

`!204` was merged by the developer at 21:21:34 as `3bd7a624`, and its own head `649b3f53` was green
(`17399`). The merge result is not what that pipeline built:

- `3bd7a624`'s parents are `7571c7fc` (main, from the janitor's `!214` at 20:37) and `649b3f53`.
- `shared.ts` in `7571c7fc` carries the block **once** (line 335). In `649b3f53` it carries it
  **once** (line 351). In the merge it is there **twice** (351 and 358).
- Both sides added the same three declarations at different places, so git joined both additions
  without a conflict, and the branch-tip pipeline stayed green on a tree that does not exist on
  `main`.

The feature that exists for exactly this — merged results pipelines, "test a temporary merged commit
that combines code from the source and target branches … catch integration issues before merging" —
is Premium and above ([GitLab](https://docs.gitlab.com/ci/pipelines/merged_results_pipelines/)) and
this instance is CE: `GET /api/v4/version` answers `{"version":"18.11.12","enterprise":false}`. The
fix has to be a step in the job, not a project setting.

### Nothing names a red default branch, and one of that night's reds was not a failure

`17411` went red at 21:22 and no job, note, issue or wake has mentioned it since; it is 4 h 40 m old
at review time and the next `main` pipeline after it was green. The nightly report reads merge
requests, not the default branch (`report-stalled-merges.ts` prints `read=0 approved=0 pages=2
merged-since=0 closed-since=0`, `issue: none` tonight), so the only thing that noticed the break was
this review reading the file.

The same night also produced a red that means nothing: `17375`'s `deploy` (`84875`, the documenter's
push, sha `848cd838`) ended `failed_outdated_deployment_job` without ever starting, because
deployment `16287` for the *older* pipeline (`262627dd`) ran first and succeeded at 19:38:07, and
`16286` was failed at 19:38:27. Production was right — it runs `262627dd` — and the pipeline was red.
That is the setting working as documented ("When an older deployment job starts, it fails and is
labeled **failed outdated deployment job** … Job age is determined by the job start time, not the
commit time, so a newer commit might be prevented in some circumstances",
[GitLab](https://docs.gitlab.com/ci/environments/deployment_safety/)). A report that cannot tell this
apart from a broken `main` is not worth reading.

## Solution

`main` compiles again, and then a push to the default branch always exercises the fast gate on the
tree it produced, so a markdown merge either confirms `main` still compiles or turns it red. A merge
request exercises the same gate on the merge with its target, so a clean-but-duplicating merge is red
before it lands. And once a day, one line names the default branch's head, what failed on it, and
whether that failure was a superseded deploy rather than a break.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: four changes that have to land in one merge — a one-block repair, one rule condition,
  one merge step in the gate, one nightly line — because the repair is what stops the tightened
  merge-request gate from turning every open merge request red on the day it lands.

## User Stories

1. As a developer, I want a branch cut from a green `main` to have a green fast gate, so a red gate
   means my change, not the tree I started from.
2. As a reviewer, I want the default branch's pipeline to test the tree it merged, so a green `main`
   means `main` compiles.
3. As a developer, I want a merge that duplicates a block from the target branch to be red on my
   merge request, so I find out before it lands instead of waking up to a broken `main`.
4. As whoever reads the nightly maintenance run, I want one line about the default branch's head, so a
   red `main` that nobody is watching does not stay red for a day.
5. As a reader of that line, I want a superseded deploy reported as superseded, so "red" and "broken"
   stop being the same word.

## Implementation Decisions

### 0. `main` compiles again, in this merge (P0)

The block `shared.ts` declares twice is declared once, and `npm run check:types` is green on the
default branch again. It is the first commit of the delivery, not a follow-up, because decision 2
puts the target branch into every merge request's tree: shipping the stricter gate on top of a red
`main` reds every open merge request at once. With the repair in the same merge, a branch cut from
the old red `main` repairs itself the first time it merges the fixed target — which is the same
mechanism decision 2 describes, not a special case.

This is a deletion, not a refactor. The duplicated declarations are identical text, so nothing chooses
between two behaviours: the file keeps one copy and the nine errors go. Tidying the hook around it is
a different work item.

The owner chose this path over landing the repair on `main` ahead of the gate work (2026-11-13), so
there is no separate repair ticket and nothing else waits on one. That makes this delivery the only
route from red to green, and it puts a straight line on the ordering: the first commit on the branch
is the deletion, before any rule or script changes, so the gate the rest of the work touches is one
that has been seen green on the repaired tree.

### 1. The default branch always runs the fast gate (P1)

`test-node` keeps `changes: *code_changes` for merge request pipelines and drops it for the default
branch, becoming `when: always` on a non-schedule `main` push. Cost is measured, not guessed: this
job's runs in the last week took 38 s to fail and 102 s and 151 s to pass; it shares the `npm ci`
cache keyed on `package-lock.json`.

`flake-checks`, `publish-agents` and `test-integration-main` keep their path gates: on a docs merge
there is no new layer or image input to build, and the image that would be published is the one the
previous pipeline already made from the same code. Only the fast gate is cheap enough to run
unconditionally, and only the fast gate is the thing whose absence turned the break green.

The `pipeline-scope` line stays as it is. It already reports `code_paths=0`; after this change that
also means the gate ran, so the line stops being the only thing that knows nothing was tested.

**Accepted consequence: a red fast gate now stops the production deploy.** `deploy` and
`test-integration-main` need `test-node` optionally, which today means "wait for it if it ran". Once
it always runs on a non-schedule `main` push, a docs merge waits ~40–150 s for it, and a typecheck
failure on `main` blocks that pipeline's deploy instead of shipping anyway. That is the intended
direction — production should not ship a tree that does not compile — and the owner deferred on the
coupling rather than vetoing it (2026-11-13): the change ships as written, and if the deploy block
turns out to be unwanted it is a change to that `needs` shape, not a redesign of the gate.

### 2. A merge request gate tests the merge, not the branch tip (P1)

On merge request pipelines only, the fast gate merges its target branch into the checkout before it
installs and typechecks — fetch the target ref, merge it, and let a real conflict fail the job with
the conflicting paths named. The order matters: merge first, then `npm ci`, so a target-branch
lockfile change is installed rather than assumed.

Two consequences of doing it in the job rather than in a project setting:

- **The checkout is shallow.** CI clones a few dozen commits by default and this job merges a ref it
  has to fetch; the fetch has to bring enough of the target's history that the merge is a real
  three-way join rather than a refusal or a fast-forward-shaped guess. If the merge cannot be made
  (no common history, a refused fetch), the job fails and says so — a gate that quietly skips itself
  is the bug this spec is about.
- **No resolution is attempted.** The gate merges and reports; a conflict is a red job naming the
  paths, never an auto-resolved "ours" or "theirs". A job that guesses is a job that can guess green.

This cannot close the race completely (the target can move after the pipeline starts; the same
race GitLab documents for which pipeline's status a merge reader trusts). It closes the case that
happened: a branch that was green on its own tree and duplicated main's block when merged.

### 3. One nightly line about the default branch's head (P2)

The nightly maintenance prints one line, in the shape `stalled-merges` already uses:

```text
default-branch: sha=fcb952f4 head=17412 success | last-red=17411 test-node (9 x TS2451) 4h40m ago | deploy-superseded=17375
```

It runs as its own scheduled job beside `stalled-merges`, on the maintenance gate, reading GitLab
rather than the pipeline that runs it, and naming a failing job by name and count instead of a
conclusion. It is green whatever the line says — a report that reds every night is a report nobody
reads — and exits non-zero only when it could not read `main` at all.

The count is the only part that needs a job's log, so it has a budget: failed jobs only, a bounded
read of the trace, and when the trace is too large, expired, or over budget the job is named with no
count rather than the line is dropped. This repo already has a 29-minute job whose log limit is its
own problem; a report must not inherit it.

A `deploy` job whose reason is `failed_outdated_deployment_job` is reported as superseded, with the
sha production actually runs — that is the deployments API, not a guess from timestamps.

The line does not wake anyone and does not comment on a merge request. It exists so that the next
break of this shape is visible in the artefact people already read once a day, and so that "red
`main`" arrives with the sentence a reader needs to decide whether to act.

## Testing Decisions

- Decisions 0–2 are configuration and shell: assert them where the repo already tests its own
  pipeline — the suite that parses the CI file rather than running GitLab, the same prior art as the
  `pipeline-scope` report's own anchor read. The properties worth asserting are behavioural, not
  structural: "no default-branch rule for the fast gate depends on the pushed files", "the
  merge-request gate merges the target ref before it installs", and "the default-branch rule for the
  deploy consumers still describes the job as optional".
- Decision 3 gets a unit test against a stub client, in the style of the stall report's own tests:
  one case where the head is red, one where the only red is a superseded deploy, one where the trace
  is unreadable (job named, no count), one where GitLab cannot be read (non-zero). No test drives a
  live pipeline.
- The end-to-end proof is the one this review could not produce and a developer can: a deliberately
  duplicates-a-block branch, whose merge request goes red on the merged tree, and a markdown-only
  push to `main` whose pipeline runs `test-node`. Both are written into the merge request's proof
  section with the pipeline ids, because the whole subject here is a green that lied.

## Out of Scope

- **Keeping `main` green between now and then.** Decision 0 repairs the known break; it is not a
  standing guard, and it does not attempt to make the base branch self-healing.
- **Merged results pipelines and merge trains.** Premium features, unavailable on this CE instance
  (see Evidence). Recorded so nobody re-proposes them.
- **Turning off "Prevent outdated deployment jobs".** The guard is correct; only its label in a
  report changes.
- **Making the fast gate cheaper** by splitting types, lint and tests into parallel jobs. Decision 1
  spends 40–150 s per `main` push on the current single job; optimising that is a separate change and
  would blur this one.
- **`publish-agents`'s log limit and the 29-minute red runs.** Already specified in `!208`; that spec
  merged on 11-12 and its split never ran (see Further Notes), so nothing here duplicates it.
- **Why `!204`'s branch could be green while main had moved.** The developer merged main and resolved
  a conflict in `3597131f`; whether the agent's local merge differed from GitLab's is a question
  about that session, not about the gate.
- **The flaky 5000 ms timeout in `relay/dispatch.test.ts`.** Real (one red `main` push on 11-12) and
  unrelated.

## Further Notes

- `!208`, merged 2026-11-12 12:19, produced no split: no epic or task above `!215` exists, no plan
  directory for it, 14 hours later. That is the third confirmed case of a lost merge fan-out, after
  `!70` and `!171`; `steward-unsplit-epics` (`!68`) is the spec for it and is still unbuilt. Recorded
  here because it means the previous two steward specs' items are unowned, not because this spec is
  the place to fix it.
- The nightly schedule ran twice on one sha again (`17413` 00:21 and `17414` 02:03), and
  `cleanup-projects` (`85173`) was still `created` 90 s after its pipeline started, waiting behind
  `deploy`'s single runner slot. Both are existing open questions, not findings.
- Sources and the exact quotes for the pipeline and merge evidence above are in this MR's discussion
  and the pipelines it names.
