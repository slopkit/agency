---
mr_iid: 248
---
# A job that publishes nothing must not hold the publish lock

Steward review, 2026-11-23 (pipeline `18362`, scheduled 02:03 UTC). Evidence for the seven days to
2026-11-22, tonight's `stalled-merges` and `cleanup-projects` jobs read first, every open `kit::*`
merge request read, and the six `publish-agents` job traces of 2026-11-21..22 read line by line.

## Problem Statement

`publish-agents` is serialized on `resource_group: kit-publish` so two main pushes cannot fill the
agentix disk at once. That is the right protection for the ten-role publish loop, which writes
`:latest` and revision tags to the registry. It is the wrong protection for the merge-request dry
run, which builds one image and writes nothing, and which runs the same job name and so the same
resource.

2026-11-22 is the cost, in one afternoon of traces:

```text
pipeline  job   what                                         started    ended      duration
#18338    90262 main publish, push 87704867                  16:26:25  18:26:26  7200s (job_execution_timeout)
#18344    90316 MR dry run (kit::docs, !246)                 18:26:31  18:27:12     43s (success)
#18350    90373 MR dry run (later head of !246)              18:27:16  18:27:48     33s (success)
#18355    90429 main publish, merge of !245                  18:27:52  20:27:52  7200s (job_execution_timeout)
```

Each job started seconds after the one before it ended: one wedge held the lock, and three
pipelines waited on it in turn. Two of those waits bought nothing: the dry runs finished in 33 and
43 seconds once they got the resource.

The wedge itself is one line, twice, with nothing after it:

```text
16:28:03  rig: cache sync: uploaded 2212, skipped 1501
16:28:03  rig: layer agency: writing card @latest
18:26:26  Terminated  scripts/ci-publish-agents.sh        # 1h58m later
```

```text
18:29:19  rig: cache sync: uploaded 2214, skipped 1503
18:29:19  rig: layer agency: writing card @latest
20:27:54  Terminated  scripts/ci-publish-agents.sh        # 1h58m later
```

The Nix cache had just answered with 2,212 uploads. This is not a cold store: the build was warm and
the next call, one registry write, never returned. Yesterday's review read these reds as cold-store
capacity, and so did the developer on `!245` when it asked a human at `04:30:15` "the cause is the
runner's cold Nix store rather than this diff. How do you want it landed?". The traces say otherwise.

What the wait costs, in the same window:

- **`!246`'s documenter could not merge a green merge request.** Every test job on `#18350` passed by
  `17:14:40` (`test-node` 173 s, `flake-checks` 65 s, `test-integration` 450 s, `deploy_review`
  43 s) and the pipeline stayed non-terminal because its dry run was queued on `kit-publish`. At
  `17:41:41` the documenter asked a human, naming the blocking job and two pipelines behind it. The
  pipeline only went green at `18:27:48`, and the merge request is still open at `02:03` today.
- **The merge gate cannot tell a queued job from a slow one.** `mr_merge` reads the latest merge
  request pipeline's status and refuses on anything but `success`; a job in `waiting_for_resource`
  is `pending`, so the refusal is `pipeline_not_green` with no job named, while every check that
  judges the change has already passed.
- **A wedged call eats a whole budget.** `publish-agents` prints one intent line and then nothing for
  two hours until the runner kills it, so the only verdict on a wedge is the timeout, and the job
  that was supposed to prove the tags moved never runs its read-back
  (`scripts/assert-publish-freshness.ts`). The same is true of the dry run: `89597` (`#18221`,
  `02:21:12`) and `89950` (`#18286`, `04:28:48`) each printed the `build agency-developer:` line and
  then sat until 7200 s, where `90316` finished that same build in 21 s.

None of this is a reason to drop the lock. It is a reason for the lock to cover only the jobs that
publish.

## Solution

The merge-request dry run stops sharing the publish lock, and every `rig` call that can hang gets a
budget of its own below the job's, so a hang ends in a named failure while someone is still working
rather than in an anonymous timeout two hours later.

1. **The dry run stops sharing the publish lock.** The default-branch publisher keeps
   `resource_group: kit-publish`. The merge-request run (`RIG_PUBLISH_DRY_RUN=1`) becomes its own job
   on `kit-publish-dry-run`, because it writes no tag and the disk hazard the lock exists for is the
   publish loop, not a single `rig agent build`. A resource group belongs to a job and not to a rule,
   so this is two job definitions over one shared base, not one job holding two groups.
2. **Each `rig` call is bounded.** `scripts/ci-publish-agents.sh` wraps the dry-run build and each
   role's publish in coreutils `timeout` (`--kill-after` so a wedged child cannot survive its
   parent), well under the job budget, and prints which step it bounded. A hang then ends in a line
   that names the role and the step (`publish-agents: agency-developer build exceeded 30m`) and
   the job keeps enough of its two hours to print a verdict instead of being terminated mid-loop.

Both halves are the same rule: a budget is a property of the call that can hang, not of the pipeline
that contains it.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: one pipeline job split into a publisher and a dry run, and one script's `timeout`
  wrappers, with the existing script test extended; no new module, no new role, no behaviour change
  for anything that publishes.

## User Stories

1. As the documenter holding a green, approved docs merge request, I want my pipeline's dry run to
   run when it is my turn and not behind a wedged default-branch publish, so a merge request that
   passes every check can be merged by the role that owns it.
2. As the developer whose merge request is blocked, I want the failing job to name the step it gave
   up on, so I hand a human a fact instead of a guess about the Nix cache.
3. As the steward reading the next day's traces, I want a wedged publish to look different from a
   slow one, so the review stops filing the same capacity question twice.

## Implementation Decisions

- The default-branch publish keeps `kit-publish`. It is the job that writes tags and fills the disk;
  serializing it is correct and is what the resource group was added for.
- The two runs diverge into two jobs over one hidden base, the shape `test-integration` and
  `test-integration-main` already use in this pipeline. The publisher keeps the name `publish-agents`
  because the default-branch integration job and the pipeline-scope tests name it in `needs`; the
  merge-request job is the new name, and nothing needs it by name, so a merge request's pipeline still
  judges itself and nothing else.
- The dry run gets `kit-publish-dry-run`, not no group at all: two merge-request dry runs build into
  the same store and the same disk, so they still queue behind each other, just never behind a
  publisher. A wedged dry run holds that group only for its own bound, which is the second half of
  this change.
- The merge-request dry run keeps its proof value. It stays a fatal job (a developer image that no
  longer builds is still a merge blocker), gets the same two-hour `timeout:` backstop, and still needs
  the fast gate optionally, so it just stops waiting for a publisher that produces nothing it needs.
- The bound lives in the script, not in `timeout:` alone, because the job-level timeout is what
  produces the anonymous `job_execution_timeout`; a `timeout` around the call lets the script print
  the step and the role it abandoned and exit non-zero on its own terms. Every `rig` call gets one,
  the workspace update included: it fetches the kit flake and can hang on the network just as the
  publish can.
- The dry run's bound is shorter than a role publish's: it builds one image, and a warm build takes
  21 to 43 seconds, so a budget in the tens of minutes is generous by two orders of magnitude. A role
  publish normally finishes in the same seconds, so its bound sits near ten minutes.
- The job `timeout:` stays as the outer backstop for a run where several calls wedge. One bound is
  what turns a wedge into a named failure; a run where many calls wedge still ends at the job timeout,
  which is a red merge request the existing three-failure cap already hands to its owner.
- No retry inside the loop. A wedged registry write is not fixed by repeating it, and the cap above
  already wakes the owner of a merge request that keeps going red.

## Testing Decisions

The publish script already has a test: `src/ci/publish-agents.test.ts` asserts the script's shape,
asserts the job's rules by slicing the pipeline file, and runs the script against a stub `rig` that
logs every call, so a bound can be observed rather than grepped for. That file is where this change
is proven, and it needs no new seam. A second test file for the same script would duplicate the stub.

Two things in it need care. Its rule assertions slice from the `publish-agents:` key to the next job's
key, so with two job definitions that slice reads both jobs as one; each job needs its own block. And
the stub-`rig` runner is the place the timeout wrapping is real: the run's call log shows the
invocation, and a stub that outlives its budget proves the script names the step and exits non-zero
instead of hanging.

The pipeline half is asserted by reading the two job blocks and their resource groups, in the same
file and the same shape as the `fast-gate` tests read a job. A later edit that drops the dry run back
onto `kit-publish` reds a test instead of waiting for the next wedge.

## Out of Scope

- **Why `rig` hangs on `writing card @latest`.** That code is `slopkit/rig`, not this repository. The
  traces above are the report; this change contains the damage.
- **A red default branch is nobody's**, and the publish read-back that never runs when the loop is
  killed. `!236`, open since 2026-11-17.
- **A review round that ends on the status it started from**, and a merge request held by an open
  question. `!238`, open since 2026-11-19. `!246`'s question is that MR, not this one.
- **`!244`, a `kit::task` at `status::ready` for 47 h with no new pipeline event.** Its wake rule
  landed in `!245` at `17:17:52` yesterday; nothing replays a rule against a merge request no event
  will ever touch again.
- **The relay's module split**, `!243`, at `status::ready` awaiting a person's merge.
- Any change to the merge gate's refusal reasons in `src/tools/core/gitlab-actions.ts`, and any
  change to how a role sets its own status.

## Further Notes

The alternative considered and rejected: make the dry run `allow_failure: true` so an infrastructure
hang cannot veto a code merge. It fixes the symptom with a hole: the developer image is the one
artefact no other job builds, and a broken flake would then reach `main` through a green pipeline.
Decoupling the lock and naming the bound keeps the proof and moves the wait off everyone else's
critical path.

Second alternative rejected: raising `publish-agents` above two hours. Both wedges were idle, not
slow; a longer budget buys more silence and holds the lock longer. `flake-checks` already took the
one budget increase it needed on 2026-11-20 (`43438e5f`), and it now finishes in 40–164 s on `main`.

Third alternative rejected: one job with a variable in its group, `kit-publish$DRY_SUFFIX`, set only
by the merge-request rule. The pipeline reference does allow CI/CD variables in `resource_group`, and
rule variables are the obvious place to set one. It is rejected because the docs do not say a rule's
variable is visible when the group is resolved, and the failure is silent: an unset suffix puts the
dry run back on the publisher's lock, and nothing in the trace says so. Two job definitions answer the
question in the file instead of in the runner's behaviour, and the test can read them.
