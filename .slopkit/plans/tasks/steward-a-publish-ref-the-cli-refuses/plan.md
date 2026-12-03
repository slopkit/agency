---
title: Publish refs the CLI accepts, and a refusal ends the run in one line
status: "status::draft"
kind: task
source_mr_iid: 271
mr_iid: 271
---
# A publish run either writes this commit's tags or says in one line which ref the CLI refused

**Outcome:** every ref the publisher builds names its tag after `:`, for the eleven roles and for a
layer published alone. The trace's first line names the CLI version the run speaks beside the ref
shape, the sha, the mode and the run's start. A run whose refs the CLI refuses on shape abandons the
remaining calls and closes with one line naming the shape, the CLI version and the counts, instead of
twenty-two identical failures that each take their own budget. The freshness read-back keeps reading
the registry's `@` card address, and nothing about it changes. After the first default-branch publish
on the merged code every `agency-<role>:latest` carries that run's timestamp, so a session created
afterwards boots the code that merged.

This file is the whole brief. It supersedes the spec MR this branch started as
(`.slopkit/specs/steward-a-publish-ref-the-cli-refuses/`, retained here with `RESEARCH.md`); no other
plan or spec item is behind it.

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

The failure is also unreadable as a class: twenty-two identical per-role lines bury the one fact that
matters, and nothing in the job says which CLI version refused the ref.

One thing the old shape does still buy: the freshness read-back fetches tag cards as
`https://<host>/agents/agency-<role>@<tag>`, and that address is the only card form this registry
answers. Probed today:

```text
HEAD https://repo.slopkit.dev/agents/agency-developer@latest                 → 200, last-modified Sun, 29 Nov 2026 21:06:32 GMT
HEAD https://repo.slopkit.dev/agents/agency-developer:latest                 → 404
HEAD https://repo.slopkit.dev/layers/chromium/tags/latest                    → 404
HEAD https://repo.slopkit.dev/layers/chromium@latest                         → 200, last-modified Thu, 26 Nov 2026 07:55:39 GMT
```

So `@` is the CLI's old grammar and the registry's current card address at the same time. The publish
ref and the read-back address are two different forms on purpose, and the task has to keep them
apart rather than delete the character everywhere.

## In scope

- Every ref the publish builds names its tag after `:`, for the agent kind and the layer kind alike;
  one builder serves both, and no ref it emits contains `@`.
- A print mode on the publisher that prints the refs a run would write, one per line, and exits
  before the CLI download, before any credential or registry read, and before Node. It answers with
  an empty environment.
- The first trace line names the CLI version the run speaks, beside the ref, the sha, the mode, the
  run's start, and the ref shape the run will write. The version comes from the CLI's own answer.
- The first call whose output carries the CLI's invalid-image refusal for the ref just tried is a
  shape refusal. It ends the attempts: the loop does not spend a minute per remaining call, the run
  prints one line naming the shape, the CLI version and the number of refused calls, the summary
  reports what was attempted and what was skipped, and the job exits non-zero in seconds.
- Failures of any other kind keep today's behaviour: every target is still attempted, each is named
  once at the end, and the summary counts them.
- The decision that an outcome is a shape refusal, and that a run should stop, is one pure function
  over the per-call records the loop already holds, in the repo's `scripts/*.ts` style: exported,
  tested over recorded outcomes, with no registry and no CLI. A merge request that changes the
  publisher runs that test, so a ref shape this CLI refuses reds the MR that introduces it rather
  than the default branch three days later.
- The read-back keeps reading tag cards on the form this registry answers, with that address built
  in one place and pinned by a test.
- The maintenance doc that already quotes the publisher's first line gains one sentence naming the
  print mode as the offline way to see what a run would write.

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
- A new CI job for the offline check. The merge-request test job already runs on a publisher change,
  and the dry-run publish job already speaks the real CLI.
- Publishing on a schedule or on a merge request to discover a moved contract earlier.

## Risks and unknowns

- **The refusal is recognised by the CLI's own line.** `bounded()` pipes a kept-output call through
  `tee` under `pipefail`, so the call's status survives; the *category* comes from the
  `error: invalid image` line in that output, not from the code, because a real failure also exits 1.
  If a later CLI rewords the line, the run falls back to today's twenty-two lines and stays red —
  degraded, not silent. The check that reveals it: the recorded-outcome test, plus the first real
  refusal after a CLI bump showing per-role lines again. The shape test is the primary defence.
- **Stopping early changes what the read-back sees.** Settled: the read-back is skipped only when the
  run stopped on a shape refusal and no call succeeded, because nothing was written and twenty-two
  `verdict=stale` lines would contradict the one line the run exists to print. Any run that wrote at
  least one tag still reads back. The check that would expose a wrong call here: the all-refused stub
  trace (no `read …verdict=` lines) and a mixed run (read-back lines present).
- **The stop decision needs code the script only resolves after publishing.** Node 26 comes from a
  flake-locked nixpkgs that the read-back resolves near the end. If the classifier becomes a hard
  dependency before the tags are written, a host without `nix` fails a run that used to publish.
  Fallback and check: when the classifier cannot run, the loop attempts every target and reports each
  failure as today, and the run is red for the publish failure alone.
- **The version read must never be fatal.** An older CLI, or one whose `--version` exits non-zero,
  must not red a run that published fine. Check: a stub that answers `help` and `publish` but exits 1
  on `--version` still publishes every tag and prints `version=unknown`.
- **A blanket separator replacement is the tempting wrong edit.** The read-back's card addresses are
  pinned by the existing freshness suite (`…/agency-developer@latest`, `…/layers/chromium@latest`);
  if those move, a tag this run just wrote reads `absent` and the default branch reds for a second,
  unrelated reason. Check: that suite stays green with its expectations unchanged.
- **The stub has to be the CLI the script actually downloads.** The publisher fetches its binary from
  `RIG_CLI_URL` and runs `./rig`; a stub on `PATH` is never executed and proves nothing. The offline
  trace runs the whole script with `RIG_CLI_URL` pointing at the stub.
- **The print mode sits in a job that holds AWS credentials.** It must exit before the credential
  check and the `.env` write, and print refs and nothing else. Check: a print run with an empty
  environment, whose output holds no key names and no values.

## Dependencies

None. Nothing has to land first, and nothing here waits on `!236`.

## Approach

The publish script already knows everything the stop decision needs — each call's ref, status and
kept output — so the classification belongs at the end of that loop, not in a new publisher: one
exported function over those records decides whether an outcome is a shape refusal and whether the
run should continue, exactly as the freshness reader takes a supplied answer instead of a live
registry. The script asks it between calls and stays the only place that runs a CLI.

The ref shape is cheapest to hold where it is built: one builder in the script, used by both kinds,
with the print mode exiting before anything the run needs. Rejected: moving ref building into Node so
one TypeScript module owns both forms — it buys a shared module at the price of a Node dependency
before any publish, and the two forms (CLI ref, registry card address) are different grammars that
cannot share one string anyway.

The version comes from the CLI itself, read once after the download and printed in the header, so the
release a refusal belongs to is in the same line as the failure rather than something a reader has to
infer from the pipeline date. That read is best-effort: the run's job is to publish tags, and the
version is a label on the trace, never a gate.

## Acceptance criteria

- A default-branch publish of the merged code writes both tags for all eleven roles: the summary reads
  `roles=11 failed_calls=0 … freshness=ok`, the read-back satisfies `22/22`, every `latest`
  `last-modified` is inside that run, and the same holds for a `--layer chromium` run that publishes
  that layer.
- The publish trace opens with one line naming the ref, the sha, the mode, the run's start, the CLI
  version, and the ref shape the run will write, in both the agent and the layer run.
- A run whose refs the CLI refuses on shape stops after the first such call, prints exactly one line
  naming the shape, the CLI version and the number of refused calls, prints no per-target failure
  line, reports the attempted and skipped counts in the summary, and ends non-zero within seconds.
  The read-back is not run for that case.
- A run where a call fails for a reason other than the shape still attempts every target, names each
  failure once, and counts the failures in the summary.
- A run whose CLI cannot report a version still publishes every tag and reports the version as
  unknown; the version read alone never makes a run red.
- When the classifier cannot run at all, the run behaves as it does today — every target attempted,
  each failure named once — and does not fail earlier than it used to.
- The refs a run would write are printable with no CLI, no credential, no registry read and no Node,
  one per line; each carries `:` between name and tag and none contains `@`, pinned for one agent and
  for the chromium layer so a later edit to the builder cannot walk back into the old separator.
- A merge request that reintroduces an `@` publish ref is red before merge, without a registry call.
- The freshness read-back still decides each tag on the card address this registry answers, a tag the
  publish just wrote is not judged stale by it, and its existing expectations are unchanged.

## Proof

- The merge request's own `test-node` output: the new cases named in the passing run — the printed
  agent ref, the printed chromium layer ref, no `@` in either, and the verdict over an all-refused, a
  mixed and a clean set of recorded outcomes — plus the freshness suite green with its pinned card
  addresses untouched.
- A stub `rig` served the way the job gets its CLI (`RIG_CLI_URL` pointing at the stub), run through
  the whole script with an empty AWS and registry environment: paste the entire trace — header line,
  one verdict line, summary — so the shape, the single line, the seconds and the silence per target
  are visible in one screenshot. This is the check that would have caught tonight before the merge.
- The same stub answering `help` and `publish` but failing on `--version`: the trace shows the tag
  calls attempted and `version=unknown`, and the run is green when the stub's publishes succeed.
- A print run with an empty environment: one ref per line, no `@`, no credential names.
- The merge request's `kit-publish-dry-run` job, which downloads the real `rig/latest`: its first
  line carries `version: 0.5.1` and the shape, and the developer build stays green — the header works
  against the real CLI, not only the stub.
- The first default-branch `publish-agents` job on the merged code: its header line,
  `freshness=ok`, and `curl -sI https://repo.slopkit.dev/agents/agency-developer@latest` and
  `…-tester@latest` showing `last-modified` inside that run.

## Open decisions

None. Settled while planning: the print mode gets one sentence in the maintenance doc, because the
next person debugging a refusal reads that section; and the ADR link goes in the comment above the
decision rather than in the verdict line, which carries the shape, the version and the counts, while
the link is for whoever reads the code.
