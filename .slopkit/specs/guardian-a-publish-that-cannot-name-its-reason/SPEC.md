---
title: A publish that fails cannot name its reason
kind: spec
mr_iid: 222
---
# A publish that fails cannot name its reason

Guardian review, 2026-11-14. This project does not consume protector — no `.protector/`, no legacy
root `protector.stack.nix` / `protector.expect.nix` — so today's review ranked what the pipeline
itself produced. One red is both recent and unowned.

## Problem Statement

The job that builds and pushes the ten `agency-*` images failed twice in two days, and neither run
says why. The stored trace in both cases stops at exactly the runner's cap, and the visible tail is
the cache upload of the previous role:

```text
17390  2026-11-12T20:39  7571c7fc  publish-agents (84991) failed  trace 4194426 B  "error" matches: 0
17529  2026-11-13T14:05  2a5285b4  publish-agents (85826) failed  trace 4194426 B  "error" matches: 0
```

Both traces end in `Job's log exceeded limit of 4194304 bytes`. The lines that would name the
failure — `ERROR: publish failed for <ref>` and `publish-agents summary: roles=… failed_calls=…
freshness=…` — are printed after the loop, so they fall past the cut. A reader cannot tell a broken
image build from a registry or cache problem, and a retry is a guess.

The mechanism is visible in [the publish script](../../../scripts/ci-publish-agents.sh): each
`rig publish` call has its output kept in a temporary file, and the loop prints only
`ERROR: publish failed for <ref>` before deleting that file. Every `rig: cache …: uploading` line
goes straight into the job trace, so the one file holding the reason is thrown away while megabytes
of upload noise survive until the cap.

The cost is not only a red job. The last successful publish was `85624` (push `91fe5f3b`,
2026-11-13 11:12). Every pipeline since either skipped the job (a docs-only push at `1b96837a`, a
push at `e045c42b` that touched no publish path) or was a schedule, so the ten role images in use
by every agent session do not include `2a5285b4` and nothing says whether that commit can publish at
all.

This defect is not unidentified. Spec !208, "The reason is already on record, and the job that fails
does not print it", merged on 2026-11-12 with exactly this problem, and produced no epic and no task
plan; no plan under `.slopkit/plans/` names it. So the behaviour it described is still in the code,
and the 2026-11-13 failure landed a day after that spec merged.

## Solution

A failed publish names the role, the revision, and the reason, and the run's summary line survives
even a ten-role publish. Somebody reading a red job can tell whether to retry or to fix, without
re-running it.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: one script's failure reporting, with an existing stub-rig test harness as the seam.

## User Stories

1. As anyone reading a red `publish-agents` job, I want the failing ref and an excerpt of its own
   output, so I can tell a bad build from a flaky registry without retrying it.
2. As the person who retries a publish, I want the run's summary line to survive a full ten-role
   publish, so the verdict is not lost to the trace cap.

## Implementation Decisions

- A publish call's output no longer streams wholesale into the job trace. It is captured per ref,
  and the trace gets a short per-ref progress line plus the reuse lines the script already reports.
- When a call fails, a bounded excerpt of that ref's captured output is printed, headed by the ref.
  The bound is fixed (a tail plus lines matching failure patterns), so the worst case for ten roles
  stays far below the runner's cap.
- The captured output is read for layer reuse exactly as today before it is discarded; tags, role
  discovery, publish order, and the two-calls-per-role shape are unchanged.
- Tag read-back still runs after a failed publish, and the summary line remains the script's last
  output, reporting roles, failed calls, layer reuse, and freshness as now.
- The job's exit status is still non-zero on any failed call or red freshness.

## Testing Decisions

- The existing stub-`rig` harness in
  [the publish tests](../../../src/ci/publish-agents.test.ts) is the seam. A failing stub publish
  must show the ref and the excerpt in the script's own output, and the summary line last.
- A passing stub publish must not echo the upload noise, which is what pushed the summary off the
  trace in the first place.
- The static assertions on the CI job's rules stay as they are; this change does not move the job.

## Out of Scope

- Attributing `17529`: this spec makes the next failure legible; it does not claim what that one was.
- Republishing images for `2a5285b4` or any commit, and the freshness of the currently deployed tags.
- The runner's 4 MB trace cap, log retention, and any change to what other jobs print.
- Why spec !208 never split into work. That is a planning process question, not this behaviour.
- Enrolling this repository in protector, which stays a human decision.

## Further Notes

The acceptance evidence is physical: the next non-schedule default-branch push that touches a publish
path should show a trace well under the cap, with the summary line present. If that push fails, the
job must name the ref and carry its excerpt, and the first such trace is what closes this.
