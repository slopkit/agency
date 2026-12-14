---
title: A red dry run that tells you to create an agent that is there
kind: spec
mr_iid: 307
---
# A red dry run that tells you to create an agent that is there

Steward review, 2026-12-14 (pipeline `20508`, scheduled 02:03:13Z, sha `96228fb7`). Tonight's
`stalled-merges` and `cleanup-projects` jobs read first, then seven days of merges, pipelines and
sessions, every open `kit::*` merge request, and the five traces of the one job that stopped a merge.

## Problem Statement

`slopkit/agency!306` is a refactor with no behaviour delta: four daily lanes stop spelling out how
they read their CI job, and two hand-written label-prefix tests use the predicate that already owns
that rule. Every role that has to agree agreed on 13 December between 07:33 and 07:40. The reviewer
approved at 07:33:26, the tester found no delta and set `status::testing-done` at 07:38:18, the
documenter added one row at 07:39:40, and the reviewer set `status::deploy-approved` at 07:40:50.

Twelve minutes later the janitor moved it back to `status::changes-requested`, because its own merge
refuses a red pipeline. The merge request has not moved since. Its `human::question` from 07:24 was
still open at this review, nineteen hours later, and the branch has had no commit since.

The red is not the change. `kit-publish-dry-run` failed on all five pipelines the branch has had, on
all four of its commits:

| job | commit | pipeline | call to fail |
|---|---|---|---|
| `102972` | `00dcb71b` | `20414` | 1.1 s |
| `102975` | `00dcb71b` | `20415` | 0.7 s |
| `102978` | `1a3ed250` | `20416` | 0.7 s |
| `102981` | `b9421275` | `20417` | 0.6 s |
| `102984` | `314c50ca` | `20418` | 0.6 s |

Each trace ends the same way, after a green `test-node` on the same pipeline:

```text
rig call: dry-run build agency-developer budget=600s grace=30s
error: agent 'agency-developer' not found (agents/agency-developer). Create it: rig agent new agency-developer
ERROR: Job failed: exit status 1
```

The directory is there. `agents/agency-developer/flake.nix` is in the checkout at all four commits,
and `rig workspace update` printed the path seconds earlier in the same trace:

```text
skip /home/gitlab-runner/builds/iTUGr7Irr/0/slopkit/agency/agents/agency-developer (no 'kit' input)
```

The janitor could not leave it there, so it checked the branch from outside and said so on the merge
request:

> Evidence that the branch is not the cause: from a clean clone of this branch (`1a3ed25`, depth 20),
> the same command, `rig agent build agency-developer --system x86_64-linux`, resolves the agent and
> starts the build (`.agent` materialized, session root built). The same job passed 9 hours ago on
> another MR (#20359, job 102904) with the same script and the same `cli=0.5.13`.

The sentence comes from the tool, and it is a catch-all rather than a fact. In `slopkit/rig`,
`eval_agent` asks for `.#rig.catalog.agents."<name>"` and maps **any** failed evaluation to the
missing-agent message:

```rust
// runtime-rs/crates/rig-nix/src/eval.rs:479
fn agent_from_eval(...) -> Result<AgentMeta, Error> {
    let value = match result {
        Ok(value) => value,
        Err(EvalFailure::Nix(_)) => return Err(agent_missing(name)),
        ...
```

```rust
// runtime-rs/crates/rig-nix/src/eval.rs:558
fn agent_missing(name: &str) -> Error {
    Error::new(format!(
        "agent '{name}' not found (agents/{name}). Create it: rig agent new {name}"
    ))
}
```

The evaluation it runs is `nix eval --json --no-update-lock-file --no-write-lock-file
.#rig.catalog.agents."agency-developer"` in the workspace root. So the printed sentence means "the
evaluator exited non-zero", and it says "create it" whether the evaluator stopped on a lock file, a
store path, a certificate or a broken attribute. In a CI checkout the tree at that moment is also not
the tree that was committed: the dry run's first step, `rig workspace update --input kit --ref
git+https://gitlab.techtailors.net/slopkit/rig?ref=main`, rewrites the workspace's `kit` input before
the build reads it.

A failure nobody can read has one destination in this fleet. A red wakes the role that owns green,
the role fixes it, and after three consecutive failures it asks a person. The janitor reached that
endpoint in 33 minutes and wrote down why the loop could go no further:

> So this looks like runner state (a stale rig workspace/catalog entry under the runner's HOME, or a
> leftover in the shared build directory), not the change, and I can neither retry a job nor change
> runner state with the tools I have.

The publish loop already learned to keep the output of a call it reports on
([`guardian-a-publish-that-cannot-name-its-reason`](../guardian-a-publish-that-cannot-name-its-reason/SPEC.md)).
The dry run never reaches that loop. It returns before it, and its only output is the build's own
line, which here is false.

## Solution

A failing dry run names the failure it saw: the role directory it found, the catalog attribute it
asked for, and the evaluator's own error. No line tells a reader to create a directory that exists,
and a person asked to unblock the merge is told what to do rather than asked to guess.

## Delivery shape

- Size: small
- Shape: single-task
- Rationale: one failure path in one job, with no contract, no new secret, and no change to the merge gate.

## User Stories

1. As the role that owns a red merge request, I want the failing job to name what it saw, so I can
   tell whether the failure is mine before I ask a person.
2. As the person asked to unblock that merge, I want the question to carry the action, so a retry is
   not a guess.
3. As the steward reading a night's evidence, I want the trace to hold the cause, so the review does
   not depend on someone re-running the command in a clean clone.

## Implementation Decisions

- The dry run resolves the catalog attribute before it builds, and prints the role and the attribute
  it is about to read. A green run gains one line.
- On a failed build it asks that evaluation again with its output intact, using the same flags the
  CLI uses, and prints what the evaluator said.
- A build that reports a missing role while the role's directory is in the checkout does not print
  the tool's advice. It prints the directory, the attribute and the evaluator's words, and it is the
  line that ends the trace.
- The re-evaluation is best effort. When it cannot run — no evaluator on the machine, or a workspace
  that no longer reads — the trace keeps the build's own output unchanged and the run still ends
  non-zero. A missing answer is never replaced by a guess.
- A budget trip keeps its line. The classification only sees a build that ended on its own verdict,
  so a wedged call is not reported as a missing role.
- Nothing marks the dry run as allowed to fail. Whatever the classification returns, the exit status
  is the build's own failure, and nothing here turns a red job green.
- No retry is added here. The pipeline default already retries runner and scheduler failures, and a
  `script_failure` retry would repeat the same evaluation against the same runner state. A retry is
  worth having once the line can be trusted, and it belongs in the change that makes the line true,
  not before it.
- The classification lives in a small helper the script asks a decision of, the shape the publish
  loop's shape check already uses. The shell keeps only the wiring.

## Testing Decisions

- The behaviour is observed at one seam: a function that takes the build's exit status, its output,
  the role name and the role directories present in the workspace, and returns the lines to print
  plus the exit status. Nothing else in the script decides what a failure says.
- Prior art is the publish-shape check ([`scripts/publish-shape.ts`](../../../scripts/publish-shape.ts))
  with the test beside it, plus the layout checks that already pin this script's dry-run branch
  ([`src/ci/publish-agents.test.ts`](../../../src/ci/publish-agents.test.ts)). What those checks pin
  as an intent stays true; an assertion that quotes the dry-run's wiring may follow the new wiring,
  and the change says which one it touched.
- The failing side is exercised with a recorded output holding the tool's missing-agent line while
  the workspace holds that role's directory. The other side is the same output with the directory
  absent, where the tool's own advice is the correct thing to print.
- One end-to-end case runs the whole dry-run branch against a CLI stub that fails with that line and
  reads the trace. The harness already fakes the CLI binary and `nix`, so the evaluator's answer is
  available in-test and a wiring mistake is caught there rather than on a runner.

## Out of Scope

- `slopkit/rig`'s message mapping. Every failed evaluation becoming "agent not found" is worth a
  report upstream; this spec stops our job from repeating it and does not wait for that fix.
- Retrying a job, or clearing runner state, from an agent session.
- Explaining why the runner's evaluation failed in December. This change makes the next failure
  legible; it does not diagnose that one.
- `publish-agents` on the default branch, which never takes the dry-run branch.
- The four items already waiting on a person (`!282`, `!287`, `!292`, `!300`) and yesterday's tracker
  spec `!305`.

## Further Notes

- `!306` needs a retry today, not this spec. This change is about the next one, and about the trace
  a steward reads the morning after.
- Within ten hours of the fifth red, the default-branch `publish-agents` job (`103102`, pipeline
  `20433`) built and pushed all eleven images in 2031 s from the same flake and the same script. The
  machine was fine. What is missing is a line.

