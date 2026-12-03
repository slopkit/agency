---
mr_iid: 271
---
# Every agent image is four days old because the publish refs use a separator the CLI stopped accepting

Steward review, 2026-12-03 (pipeline `19072`, scheduled 02:03:07Z, sha `46e60336`).

## Problem Statement

`publish-agents` red the default branch on the last merge of 2026-12-02 and published nothing. Not
one role, all eleven, in twelve seconds:

```text
error: invalid image 'repo.slopkit.dev/agents/agency-developer@latest' — tags use ':' (name:tag); '@' names a runner
ERROR: publish failed for repo.slopkit.dev/agents/agency-developer@latest
… twenty-two calls, every one of them refused by the CLI before it read the registry
publish freshness: 0/22 tag(s) satisfied since 2026-12-02T23:18:24.000Z
publish-agents summary: roles=11 failed_calls=22 layers_reused=0 layers_not_reused=0 freshness=red
```

The image reference the job builds uses `@` between the name and the tag. That was the grammar until
2026-11-29; the CLI moved to `name:tag` and reserved `@` for a runner ([the rig ADR on universal
addresses](https://gitlab.techtailors.net/slopkit/rig/-/blob/main/docs/adr/2026-11-29-universal-address-oci-images-adr.md):
"`@` stops being a tag separator; tags use `:`"). Agency downloads `rig/latest` at the start of every
publish job, so the first publish after that release carried the new grammar and the old refs.

The same refs worked on 2026-11-29 21:06, when the last real publish ran: eleven roles, two tags
each, 58 to 80 seconds per call, `latest` written for the tester at 21:19. Tonight each call was
refused in about 150 ms and `latest` still reads 2026-11-29 for every role.

What that costs is not a red job. The relay creates every session on
`repo.slopkit.dev/agency-<role>:latest`, so since 2026-11-29 every agent has booted agent code from
before the merge of `!270`, the stall drive that woke the documenter tonight: steward, developer,
documenter, reviewer, guardian, janitor, indexer, operator, planner, scaffolder, tester. The fleet's
own review runs against the checkout and stays current; the sessions do not.

The failure is also unreadable as a class. Twenty-two identical per-role lines bury the one fact that
matters (the CLI refuses this shape), and nothing in the job says which CLI version refused it. The
version is the missing half of the diagnosis. The read-back at the end is the only half that works:
it named all eleven stale tags.

## Solution

A publish run either writes this commit's tags or ends with one line that says why it could not: the
ref shape the job builds, the CLI that refused it, and how many calls agreed. The refs the job
builds are the ones the CLI documents today, and a test holds the shape so a later edit cannot walk
back into the old separator. When it is green again, `agency-*:latest` means the merged code, and a
session created tomorrow runs tomorrow's agents.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: one ref shape, one diagnostic line, one test; no new component and no new secret.

## User Stories

1. As a maintainer reading a red default branch, I want the publish job to end with the ref shape it
   built and the CLI version that refused it, so a grammar change reads as a grammar change instead
   of twenty-two unexplained role failures.
2. As an agent session, I want the `latest` tag I boot from to be the commit that just merged, so a
   fix I was given reaches me on the next wake.
3. As a maintainer, I want the ref shape asserted by an offline test, so an edit to the build path
   cannot quietly produce a ref the CLI rejects.

## Implementation Decisions

- Every image reference the publish builds names its tag after `:`. `@` belongs to a runner in the
  CLI's grammar and appears nowhere in a ref this repository builds.
- Agents and layers share one builder for that ref. The freshness read-back's card address is built
  from the same rule, so the separator and the tag exist once for both writers. Today the reader
  still reaches the registry only because the old `@` card address happens to answer.
- The job's first trace line carries the CLI version beside the ref, the sha and the mode, so the
  release that a refusal belongs to is in the same line as the failure.
- The loop keeps per-role independence: one role that fails slowly still lets the others publish.
  The classification is for the case where every call failed before it could reach the registry: no
  call took a second, and the read-back finds no tag newer than the run's start. Then the job
  ends with one line naming the ref shape it built, the CLI version, and the count of refused calls,
  and it does not repeat the same failure once per role.
- The one-line verdict is a pure decision taken over the per-call outcomes the loop already
  collects, so the classification is testable without a registry or a CLI.
- No new secret. S3 credentials, the registry host, and the download location of the CLI stay as
  they are.

## Testing Decisions

The ref builder is a pure function and gets a test at that seam: given a host, a role and a tag, the
string carries a `:`-separated tag and no `@`; the layer form does the same. The same test pins the
exact strings for one agent and one layer, because the shape is the contract with the CLI.

The verdict formatter gets a test over recorded call outcomes, with two shapes: every call refused
before reaching the registry, and one role failing slowly while the rest publish. This follows the
prior art of the freshness reader, which decides what a tag answer means from a supplied answer
rather than a live registry.

No test drives the downloaded CLI. The CLI is a moving external contract; the tests hold this
repository's side of it.

## Out of Scope

- Pinning `rig/latest` to a release or a hash. The moving pin is a recorded preference: Agency always
  publishes against the current `rig` CLI. What changes is how quickly a moved contract is named.
- The registry's compatibility alias for `@` card addresses, and whether it keeps answering.
- Who is woken by a red default branch. `!236` (`a red default branch is nobody's`) is open and
  unowned; this spec neither fixes that nor waits for it.
- The image contents, the chromium layer's publish budget, the npm lockfile hash, and the
  runtime-client range gate that red `test-node` on the same day.
- Publishing on a schedule or on a merge request to discover a moved contract earlier.

## Further Notes

The moving pin is deliberate and the cost is structural: a `0.x` CLI may change anything between
minors, and this one did, on the same day the registry's own reader was updated. The rejected option
was to pin the CLI and bump it deliberately; it would have prevented tonight's failure, but it
contradicts the recorded preference and hides an incompatible CLI release instead of naming it.
Between a moving pin and a red default branch, the readable line and the offline shape test are the
cheap half. Research and sources: [RESEARCH.md](RESEARCH.md).
