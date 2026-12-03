---
title: Publish refs the CLI accepts, and a refusal ends the run in one line
status: "status::draft"
kind: task
source_mr_iid: 271
mr_iid: 271
---
# A publish run either writes this commit's tags or ends in one line naming the ref the CLI refused

**Outcome:** every image ref a publish builds uses the grammar the current `rig` CLI accepts, the
trace opens with the CLI version beside the ref shape and the sha, and a run whose calls the CLI
refuses for their shape ends in one line — shape, CLI version, refused count — instead of
twenty-two per-role failures. After the first default-branch publish on the merged code,
`agency-<role>:latest` names the merged commit, so a session created afterwards runs the code that
merged.

This file is the whole brief. It supersedes the spec MR this branch started as
(`!271`, `.slopkit/specs/steward-a-publish-ref-the-cli-refuses/`, retained here with `RESEARCH.md`);
no other plan or spec item is behind it.

## Problem and evidence

`publish-agents` red the default branch on the last merge of 2026-12-02 and published nothing: not
one role, all eleven, in twelve seconds. Pipeline `19070`, job `95775`, sha `46e60336`:

```text
error: invalid image 'repo.slopkit.dev/agents/agency-developer@latest' — tags use ':' (name:tag); '@' names a runner
ERROR: publish failed for repo.slopkit.dev/agents/agency-developer@latest
… twenty-two calls, every one refused by the CLI before it read the registry
publish freshness: 0/22 tag(s) satisfied since 2026-12-02T23:18:24.000Z
publish-agents summary: roles=11 failed_calls=22 layers_reused=0 layers_not_reused=0 freshness=red
```

The refs come from one small function in `scripts/ci-publish-agents.sh`, written twice — once for
the layer kind and once for the agent kind — both emitting `name@tag`. That was the grammar until
2026-11-29; the CLI moved to `name:tag` and reserved `@` for a runner
([rig ADR](https://gitlab.techtailors.net/slopkit/rig/-/blob/main/docs/adr/2026-11-29-universal-address-oci-images-adr.md)).
Agency downloads `rig/latest` at the start of every publish job, so the first publish after that
release spoke the new grammar to the old refs.

I confirmed both halves today against the binary the job downloads (`rig --version` →
`version: 0.5.1`, built `2026-11-30T06:20:39Z`, commit `6384ed6`):

```text
$ rig pull repo.slopkit.dev/agents/agency-developer@latest
error: invalid image 'repo.slopkit.dev/agents/agency-developer@latest' — tags use ':' (name:tag); '@' names a runner
$ rig pull repo.slopkit.dev/agents/agency-developer:latest
error: could not pull 'repo.slopkit.dev/agents/agency-developer:latest' from 1 candidate(s)
```

The second fails later, in the registry client; the grammar was accepted. That is the whole
difference between tonight and the green publish of 2026-11-29 21:06, where the same script's refs
each took 58 to 80 seconds and wrote a tag.

The cost is not a red job. The relay creates every session on `repo.slopkit.dev/agency-<role>:latest`,
so since 2026-11-29 all eleven roles have booted agent code from before the merge of `!270`. The
fleet's own review runs against the checkout and stays current; the sessions do not.

The failure is also unreadable as a class: twenty-two identical per-role lines bury the one fact
that matters, and nothing in the job says which CLI version refused the ref.

One thing the old shape does still buy: the freshness read-back fetches tag cards as
`https://<host>/agents/agency-<role>@<tag>`, and that address is the only card form this registry
answers. Probed today:

```text
HEAD https://repo.slopkit.dev/agents/agency-developer@latest                 → 200, last-modified Sun, 29 Nov 2026 21:06:32 GMT
HEAD https://repo.slopkit.dev/agents/agency-developer:latest                 → 404
HEAD https://repo.slopkit.dev/layers/chromium/tags/latest                    → 404
HEAD https://repo.slopkit.dev/layers/chromium@latest                         → 200, last-modified Thu, 26 Nov 2026 07:55:39 GMT
```

So `@` is the CLI's old grammar and the registry's current card address at the same time. The
publish ref and the read-back address are two different forms on purpose, and the task has to keep
them apart rather than delete the character everywhere.

## In scope

- Every ref the publish builds names its tag after `:`, for the agent kind and the layer kind alike;
  one builder serves both, and no ref it emits contains `@`.
- That builder can print the refs a run would write, with no CLI download, no credential and no
  registry read — so the shape is reviewable and testable offline.
- The first trace line names the CLI version the run speaks, beside the ref, the sha, the mode and
  the run's start, taken from the CLI's own version answer.
- A failed call whose output carries the CLI's invalid-image refusal for the ref just tried is a
  shape refusal. When the run's failures are all shape refusals, the loop stops instead of spending
  a minute per remaining call, and the job ends with exactly one line naming the shape, the CLI
  version, the number of refused calls, and how many it did not attempt.
- Failures of any other kind keep today's behaviour: every role is still attempted, and each is
  named once at the end.
- The closing verdict is one pure decision over the per-call outcomes the loop already holds, in the
  repo's `scripts/*.ts` style: exported, tested over recorded outcomes, no registry and no CLI.
- The read-back keeps reading tag cards on the form this registry answers, with that address built
  in one place and pinned by a test.

## Out of scope

- Pinning `rig/latest` to a release or a hash. The moving pin is a recorded preference; what changes
  is how fast a moved contract is named.
- The registry's `@` card address and whether it outlives this task. Today it answers, so the
  read-back uses it; the day it stops, that is one function.
- Who is woken by a red default branch (`!236`, open and unowned).
- The image contents, the chromium publish budget, the npm lockfile hash, and the runtime-client
  range gate that also red `test-node` that day.
- Switching the publisher to the CLI's `--all --tag` bulk mode. The per-name loop exists because
  `--all` skipped a role and said so only on stdout; a rework of the loop is its own task.
- Publishing on a schedule or on a merge request to discover a moved contract earlier.

## Risks and unknowns

- **The refusal is recognised by the CLI's own line.** `bounded()` pipes a kept-output call through
  `tee` under `pipefail`, so the call's status survives; the *category* comes from the
  `error: invalid image` line in that output, not from the code, because a real failure also exits 1.
  If a later CLI rewords the line, the run falls back to today's twenty-two lines and stays red —
  degraded, not silent. The check that reveals it: the recorded-outcome test, plus the first real
  refusal after a CLI bump showing per-role lines again. The shape test is the primary defence.
- **Stopping early makes the read-back read `stale` for targets never attempted.** That is true (they
  are stale) and wanted, but it must not read as a second defect: the one-line verdict comes first
  and the summary reports `attempted=` and `skipped=`. Check: the all-refused recorded outcome set,
  and the stub-CLI run.
- **The closing verdict needs Node, and the script currently resolves it only after publishing.**
  Keeping the ref builder in the script (not in Node) leaves that ordering as it is; if the verdict
  moves the Node resolution earlier, a missing flake-locked Node would fail after the tags were
  already written. Check: a run with `nix` unavailable still refuses before any publish.
- **`--print-refs` must not sit behind `RIG_CLI_URL:?` or the S3 variables.** Otherwise the offline
  seam silently requires what it exists to avoid. Check: the test invokes it with an empty
  environment.

## Dependencies

None. No other MR has to land first, and nothing here waits on `!236`.

## Approach

The publish script already knows everything the verdict needs — each call's ref, status and kept
output — so the classification belongs at the end of that loop, not in a new publisher. The decision
of what the run's failures mean is a pure function over those records, exported and tested beside the
freshness reader, which takes the same shape: a supplied answer decides, a live registry does not.

The shape itself is cheapest to hold where it is built: one builder in the script, used by both
kinds, with a print mode that exits before the download. Rejected: moving ref building into Node so
one TS module owns both forms — it buys a shared module at the price of a Node dependency before any
publish, and the two forms (CLI ref, registry card address) are different grammars that cannot share
one string anyway.

The CLI version comes from the CLI itself, read once after the download and printed in the header, so
the release a refusal belongs to is in the same line as the failure rather than something a reader has
to infer from the pipeline date.

## Acceptance criteria

- A default-branch publish on the merged code writes both tags for all eleven roles: the summary reads
  `roles=11 failed_calls=0 … freshness=ok` and the read-back satisfies `22/22`, with every `latest`
  `last-modified` inside that run.
- The publish trace opens with one line naming the ref, the sha, the mode, the run's start, the CLI
  version, and the ref shape the run will write — for both the agent and the layer run.
- A run whose calls the CLI refuses for their shape ends in one line carrying the shape, the CLI
  version and the number of refused calls; none of those calls gets its own failure line; the job
  exits non-zero; the run reaches that line in seconds, not minutes.
- A run where one role fails for a reason other than the shape still attempts every role and names
  each failure once, as today, and its summary still counts the failures.
- The refs a run would write, printed without the CLI or credentials, carry `:` between name and tag
  and never `@` — pinned for one role and one layer, so a later edit to the builder cannot walk back
  into the old separator.
- The freshness read-back still decides each tag on the card address this registry answers, and a tag
  the publish just wrote is not judged `red` by it.

## Proof

- A stub `rig` on `PATH` that refuses `@` refs with the CLI's own message, run with an empty
  environment: paste the whole trace — header line, one verdict line, summary — so the shape, the one
  line, the seconds and the silence per role are all visible in evidence. This is the test that would
  have caught tonight before the merge, run by hand once and by the test suite after.
- The first default-branch `publish-agents` job on the merged code: its header line, `freshness=ok`,
  and `curl -sI https://repo.slopkit.dev/agents/agency-developer@latest` and `…-tester@latest` showing
  `last-modified` inside that run.
- The unit suite: the printed refs (pinned developer ref, pinned chromium layer ref, no `@` in any
  line) and the verdict over recorded outcomes (all refused, mixed, none failed).
- A dry-run MR job still builds `agency-developer` and stays green: the ref change does not disturb
  the build path.

## Open decisions

- Whether `--print-refs` is documented in `docs/maintenance-checks.md` as an operator knob or left as a
  test seam that only the suite calls. Either is cheap; the reviewer's call when the diff is visible.
- Whether the one-line verdict also prints the ADR's URL. The line already carries the shape and the
  version; the link is for the next reader, and it can go in the comment above the decision instead.
