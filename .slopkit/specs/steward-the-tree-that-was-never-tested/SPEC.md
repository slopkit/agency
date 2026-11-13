---
mr_iid: 216
---
# The gate ran on the branch, not on the tree that landed

Steward review, 2026-11-13 (pipeline `17414`, scheduled 02:03). `main` has not typechecked since
21:22 last night, and every surface a reader would check says green. Two mechanisms produce that, and
a third keeps it quiet.

## Problem Statement

### `main` is broken and the pipeline on its head is green

At review time `main` is `fcb952f4`, and `src/agents/shared.ts` declares the same three values twice —
`castMarker`, `readContext`, `turnContext` at lines 351–355 and again at 358–362. Nothing else changed.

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

### The merge never tested the tree it produced

`!204` was merged by the developer at 21:21:34 as `3bd7a624`, and its own head `649b3f53` was green
(`17399`). The merge result is not what that pipeline built:

- `3bd7a624`'s parents are `7571c7fc` (main, from the janitor's `!214` at 20:37) and `649b3f53`.
- `src/agents/shared.ts` in `7571c7fc` carries the block **once** (line 335). In `649b3f53` it
  carries it **once** (line 351). In the merge it is there **twice** (351 and 358).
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

A push to the default branch always exercises the fast gate on the tree it produced, so a markdown
merge either confirms `main` still compiles or turns it red. A merge request exercises the same gate
on the merge with its target, so a clean-but-duplicating merge is red before it lands. And once a
day, one line names the default branch's head, what failed on it, and whether that failure was a
superseded deploy rather than a break.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: three small, independent edits to the gate that already exists — one CI rule, one job
  step, one report line — with no new role, service or data model. If the scaffolder reads the
  evidence and concludes the third item is not worth its own review round, items 1 and 2 stand alone.

## User Stories

1. As a reviewer, I want the default branch's pipeline to test the tree it merged, so a green `main`
   means `main` compiles.
2. As a developer, I want a merge that duplicates a block from the target branch to be red on my
   merge request, so I find out before it lands instead of waking up to a broken `main`.
3. As whoever reads the nightly maintenance run, I want one line about the default branch's head, so a
   red `main` that nobody is watching does not stay red for a day.
4. As a reader of that line, I want a superseded deploy reported as superseded, so "red" and "broken"
   stop being the same word.

## Implementation Decisions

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

### 2. A merge request gate tests the merge, not the branch tip (P1)

On merge request pipelines only, the fast gate merges its target branch into the checkout before it
installs and typechecks — fetch the target ref, merge it, and let a real conflict fail the job with
the conflicting paths named. The order matters: merge first, then `npm ci`, so a target-branch
lockfile change is installed rather than assumed.

This cannot close the race completely (the target can move after the pipeline starts; the same
race GitLab documents for which pipeline's status a merge reader trusts). It closes the case that
happened: a branch that was green on its own tree and duplicated main's block when merged.

### 3. One nightly line about the default branch's head (P2)

The nightly maintenance prints one line, in the shape `stalled-merges` already uses:

```text
default-branch: sha=fcb952f4 head=17412 success | last-red=17411 test-node (9 x TS2451) 4h40m ago | deploy-superseded=17375
```

It reads GitLab rather than the pipeline that runs it, exits non-zero only when it could not read,
and names a failing job by name and count instead of a conclusion. A `deploy` job whose reason is
`failed_outdated_deployment_job` is reported as superseded, with the sha production actually runs.

The line does not wake anyone and does not comment on a merge request. It exists so that the next
break of this shape is visible in the artefact people already read once a day, and so that "red
`main`" arrives with the sentence a reader needs to decide whether to act.

## Testing Decisions

- Item 1 and 2 are CI configuration: assert them where the repo already tests its own pipeline — the
  existing tests that read `.gitlab-ci.yml` and the publish rules. The property to assert is not "a
  job exists" but "no default-branch rule for the fast gate is conditional on the pushed files", and
  "the merge-request gate's script merges the target ref before it typechecks".
- Item 3 gets a unit test against a stub client, in the style of the stall report's own tests: one
  case where the head is red, one where the only red is a superseded deploy, one where GitLab cannot
  be read.
- The end-to-end proof is the one this review could not produce and a developer can: a
  deliberately duplicates-a-block branch, whose merge request goes red on the merged tree, and a
  markdown-only push to `main` whose pipeline runs `test-node`.

## Out of Scope

- **Repairing `main`.** Whatever ships first must fix the duplication at
  `src/agents/shared.ts:351-362`; that is a one-block deletion, not this spec's subject, and this spec
  must not be read as leaving it for later.
- **Merged results pipelines and merge trains.** Premium features, unavailable on this CE instance
  (see Evidence). Recorded so nobody re-proposes them.
- **Turning off "Prevent outdated deployment jobs".** The guard is correct; only its label in a
  report changes.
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
- Sources and the exact quotes are in [RESEARCH.md](RESEARCH.md).
