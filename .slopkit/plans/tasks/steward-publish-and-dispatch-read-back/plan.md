---
title: Every image that changed ships, and a timed-out prompt says whether the turn is running
status: "status::draft"
kind: task
spec: steward-the-lanes-that-never-ship
source_mr_iid: 186
split_from_mr_iid: 186
mr_iid: 187
---
# Every image that changed ships, and a timed-out prompt says whether the turn is running

**Outcome:** the default-branch publish job writes both tags for all ten role
images, reusing the browser layer the registry already holds instead of
building it again, and goes red naming the role whose tag the registry did not
answer for with a timestamp from this run. A daily dispatch whose `prompt` or `create`
cannot be confirmed asks the runtime what happened, prints that answer in the
one line the job already writes, and exits red only when the answer is not
"working".

**Spec:** `.slopkit/specs/steward-the-lanes-that-never-ship/SPEC.md` (merged in
`!186`). Delivery shape: single task, two parts that do not depend on each
other. Either can land first; two commits so each half reads alone.

## Problem and evidence

Both defects have the same shape: an action happens beside the pipeline, nobody
reads the result back, and the job reports a guess.

**A merged fix reaches seven images of ten, and the job stays green.**
Re-read today at 16:20 UTC, `curl -I
https://repo.slopkit.dev/agents/agency-developer@latest` answers `200` with
`last-modified: Sun, 08 Nov 2026 07:49:54 GMT`. Three days old, against a `main`
that merged eight commits since. Documenter, guardian, janitor, planner,
scaffolder, steward and tester moved that afternoon. Pipeline `17041`'s
`publish-agents` (`82382`) prints the reason and exits `0`:

```text
rig: skip agent agency-developer: composes chromium, agent-browser
rig: skip agent agency-operator: composes chromium, agent-browser
rig: skip agent agency-reviewer: composes chromium, agent-browser
rig: skip agent agency-tester: composes chromium, agent-browser
```

[scripts/ci-publish-agents.sh](../../../scripts/ci-publish-agents.sh) publishes
with `rig publish --all`, sees the four skips, and republishes only the tester
by name. Developer, reviewer and operator compose the same browser layer and
nothing republishes them. The cost lands on `!180`, where a developer session
quoted `mr_merge returned: not_human_approved`, a string `!172` deleted from
`main` the day before; the operator and reviewer images were never exercised
since 2026-11-08.

The check that should catch this asserts the defect. `src/ci/publish-agents.test.ts`
pins the literal `rig publish --all "$HOST" --tag latest --tag "$TAG" --system`,
and its role list holds nine roles with `operator` missing, while `flake.nix`
declares ten. A fix that leaves that check passing has not fixed anything.

The heavy half of those three images is already published on its own. The
registry answers `200` with `last-modified` `2026-10-31` for
`layers/agent-browser@latest` and `2026-11-07` for `layers/chromium@latest`,
while `layers/agency@latest` moved on 2026-11-11 at 15:48. So the bytes that
make those roles expensive did not change in the window that froze them, and a
publish that writes the closure again writes a copy this registry already holds.

The reuse is the CLI's own layer skip, and that corrects this plan's first
reading of it. `rig publish` of an agent publishes every layer the agent
composes, and one whose store path the registry already holds is skipped with
`rig: layer <name>: unchanged (<storePath>)`
(`rig-cli/src/registry/publish.rs`, `publish_layer_image`), uploading nothing.
A `rig pull` of a layer image would not have helped: it realizes the card into
rig's own data store (`rig-core/src/registry/pull.rs`,
`realize_pulled_image`), not the store a `nix build` reads, and `rig layer add`
declares a flake input this workspace never consumes, because its layers come
from the kit flake. So the job reads the CLI's `unchanged` line back instead of
pulling: that line is what says the expensive half was reused, and its absence
says a copy was written again.

**A prompt the edge timed out reds the job and says nothing about the turn.**
Pipeline `17149`'s `steward-review` (`83181`) failed at 15:58:40 with
`RuntimeHttpError: session/prompt failed: 524`. Cloudflare answers `524` when
the origin did not answer inside its 125 s read timeout, so the prompt reached
the runtime and whether the turn was accepted is unknowable from that error.
The job prints a stack trace with no session name.

[src/runtime/daily-session.ts](../../../src/runtime/daily-session.ts) refuses to
retry `prompt` or `create` on purpose and that stays: without an idempotency
key, a retry is a second request. The gap is that after the single attempt
throws, nothing is read. The three daily callers (`guardian-daily`,
`janitor-survey`, `steward-daily`) then print nothing of their own, because the
throw happens before their one summary line.

## In scope

These two parts are independent; each is a behaviour plus the evidence that it
holds.

**Part A. Publish, then read the tags back.**

- The publish step walks the workspace's own role list, every directory under
  `agents/` (ten today, the same ten `flake.nix` declares), and publishes each
  image by name under its moving tag and its commit tag. The single `--all`
  call and the tester's named exception both go; the tester becomes one row of
  the loop.
- The browser-composing roles reuse the published browser layer instead of
  writing it again. A named publish already publishes every layer the agent
  composes and skips the one the registry holds, so the job's part is to assert
  that: for every browser layer of every role publish that lands, it reads the
  CLI's `rig: layer <name>: unchanged (<storePath>)` line back and prints the
  layer and the store path it covered (`reused layer agent-browser for developer
  (/nix/store/…)`). A reuse nobody reads is the same defect one level down.
- A layer that was not reused is named. The script moves the kit ref on every
  publish, so the workspace can resolve a browser layer the registry does not
  hold; the CLI then writes a new copy instead of logging `unchanged`. The run
  warns per role and layer (`WARNING: layer chromium was not reused for
  developer: this publish wrote a new copy`), lists each pair once at the end,
  and counts both in its summary line (`layers_reused=… layers_not_reused=…`),
  so the write shows in the trace rather than in the job's wall clock. Free
  space is printed before and after the loop for the same reason.
- The reused layer image keeps its tags. A skipped layer writes no tag at all,
  so `layers/agent-browser@latest` holds whatever it held before; a layer the
  publish wrote again is a layer change, and the trace says which happened.
- A tag that did not move is still a red, so the reuse path cannot hide a stale
  role: the freshness read-back covers the role images, the reuse lines cover
  the layer.
- A role whose publish fails does not stop the rest: the loop collects
  failures, and the job ends red naming every role that failed.
- After the loop, both tags of every role are read back from the registry and
  their modification time compared with this pipeline's creation time. A tag
  older than the pipeline start beyond five minutes of skew, a tag the registry
  answers `404`, and a read that cannot be answered at all each make the job red
  naming the role and what the registry said. The five minutes cover runner and
  registry clock skew; the drift this catches is days, so the tolerance cannot
  hide the failure.
- The read-back runs even when some publishes failed, so one run's log names
  both defects rather than hiding the second behind the first.
- The comparison is a decision over the read answers plus the start time, and
  its inputs are injected, so it is decided with no network.
- The layout check stops pinning `--all` and pins the new shape: one named
  publish per role per tag, no `--all`, and a role list that agrees with the
  workspace's role table. The check that now passes while the operator is
  skipped has to fail.
- The MR dry-run keeps building the developer image and publishing nothing; it
  writes no tags, so it has nothing to read back and runs no freshness check.
- The read-back's own log line prints the HTTP status of each probe, so "the
  registry refused or cached the answer" is distinguishable from "the tag did
  not move".

**Part B. A dispatch that cannot confirm its call reads the session.**

- A `prompt` that fails with an answer the retry policy calls retryable re-reads
  the session by name through the existing read path, retries included, and
  decides from the status. `running` or `creating` means the turn is in flight
  and the dispatch succeeds. `idle`, a `null` lookup, and a read that itself
  fails are each an unconfirmed verdict and fail.
- A `create` that fails the same way is verified the same way: a session that
  now exists under this run's name is reported as started; its absence is
  unconfirmed.
- A `prompt` or `create` that fails with a *non*-retryable answer (`401`,
  `403`, `404`) is not read back, because a read cannot turn a rejection into
  an acceptance. It is reported as rejected with that status named, exits red
  through the same one-line shape, and issues no verifying read, so a bad
  credential is not reported as a timeout.
- No dispatch sends `prompt` or `create` more than once. The verifying read is
  the only new call.
- The one summary line every daily dispatch already prints grows a verdict
  (action, id, pruned, then what the runtime answered), and the shared dispatch
  produces the verdict, so all three callers print the same shape without
  gaining a second format. The failing case prints that line as its error, with
  the session name, the pipeline and the status (or that the status could not be
  read); the stack trace alone no longer carries the failure.
- The verdict is about the turn, not the result: a verified dispatch says the
  runtime took the work, not that the review produced a page.

## Out of scope

- Raising or working around the 125 s proxy read timeout; it lives at the edge.
- Why three maintenance pipelines started inside 87 s.
- The relay's MR lane, which has its own prompt-failure contract.
- What the reviewer and operator lanes did under a stale image. The freeze is
  the finding.
- Making the chromium closure cheap in general: cache configuration, the
  developer-root build in `flake-checks`, layer sizes, and registry cache
  policy. Only the publish job reusing the layer that is already published is in
  scope.
- Pruning, the delete path, and session naming.

## Risks and unknowns

- **Dropping `--all` may drop a published layer.** `--all` publishes every agent
  whose layers allow it; a named publish uploads the layers its agent composes.
  If some layer was published only by `--all` and is composed by no role, it
  stops being refreshed and a session that cannot resolve it fails at create.
  Check: the first default-branch run's layer list against the previous `--all`
  run's. Fallback: publish that layer by name too, one more line in the loop.
- **The role list can drift from the images.** The layout check's current list
  is one role short (nine of ten), so a check built on it keeps passing while
  the operator is skipped. Check: the list comes from the agents tree, a role
  directory with no publish call fails the check, and the check's role set
  equals the workspace's role table.
- **Reuse only holds if the layer the workspace resolves is the one the registry
  holds.** The script moves the kit input to `rig?ref=main` on every publish, so
  the composed `agent-browser` and `chromium` derivations can move while the
  published layer images stand at 2026-10-31 and 2026-11-07. A moved derivation
  means a different store path, and the CLI writes the layer again instead of
  skipping it. Check: the first run's trace shows `reused layer …` for both
  browser layers, `layers_not_reused=0`, and zero chromium build lines. A moved
  layer shows up as the warning that names the role and the layer, and the role
  still publishes; the finding is either a layer that legitimately changed or a
  kit ref that moved, and the trace says which.
- **Reuse still spends disk, and the closure has filled this runner before.**
  The closure is realized into the store either way, and `--all` is serialized
  under `resource_group: kit-publish` because of it. Check: the job prints free
  space before the loop and after the last role. Fallback: collect once the
  roles are published, and raise the job budget in the same MR; never leave a
  role unpublished to save space.
- **A named ref writes one tag per call.** `--tag` is `--all`-only, so each role
  takes two calls and both tags carry the same build: twenty calls where today
  there are four. Only the roles whose own layers changed rebuild anything, so
  the cost is in uploads and time rather than in the closure. Check: the first
  run's wall clock against the previous `--all` run's, from both traces.
  Fallback: raise the job budget in the same MR.
- **A retried publish job rewrites an immutable commit tag.** Publishing the
  same commit tag twice may be refused by the registry, which would red a
  perfectly good re-run. Check: retry the publish job once on the same commit.
  Fallback: a refused write for a tag whose read-back shows this commit's
  timestamp is reported as already published, not as a failure.
- **Registry timestamps are the only cheap freshness signal.** A moving tag is
  mutable, so `last-modified` is what the registry says about the write, and an
  edge may answer from its own copy. Today's answer is anonymous (`200` without
  credentials) and carries `last-modified` with `cf-cache-status: DYNAMIC`.
  Check: a cached or refused answer surfaces as a distinct red with the status
  printed, not as a stale tag or a green. Fallback: a missing `last-modified` counts as
  unreadable and reds the job, which is loud rather than quiet.
- **A status read immediately after a timeout can still be too early.** `idle`
  may be a false red if the turn starts a second later; a `null` lookup after a
  failed `create` may be a session that becomes visible a moment later. Both
  still beat a stack trace: the line names the session, and the steward page
  guard remains the proof the review ran. Check: the named line, plus the
  session's own history in the Rig UI for the run in question.

## Dependencies

None between the parts; either can land first, and Part A's first real run is
the only thing that settles its layer list. The reuse needs the published layer
images to exist, and they do: `layers/agent-browser@latest` and
`layers/chromium@latest` answer `200` today.

## Approach

Part A keeps the shell as the loop and moves only the judgement out of it. The
loop publishes each role by name and collects failures instead of exiting on the
first; the freshness decision is a function over the read answers plus the
pipeline start that returns the stale and unreadable roles, with the fetch
injected, the same seam the steward-page guard uses, so a test needs no
registry. The role list is read from the agents tree rather than typed into the
script, because the typed list is already one role short. The browser layer is
reused rather than written again: a named publish already skips a composed layer
the registry holds, so the run reads that skip back and names the layer and the
store path it covered — or names the layer it wrote again — and the reuse is
asserted from the CLI's own line rather than inferred from the job's wall
clock. Rejected: writing the closure a second time, which is what `--all` plus
the tester exception did and what the disk budget cannot afford; a `rig pull`
step, which realizes into rig's data store and not the store the build reads;
and reusing the role images themselves, which would ship the stale code this
task exists to fix.

Part B changes the shared dispatch rather than its three callers: the
verification runs after the single attempt throws, and the verdict travels back
on the result the dispatch already returns, so each caller prints it inside the
line it already has. `isWorkingStatus` already means "running or creating",
derived from the live-status set the silent-wake detector reads; the new
decision reuses it instead of declaring a fourth copy.

Rejected: retrying the prompt, which turns one unconfirmed turn into two; a
job-level `retry:` on `steward-review`, which re-runs the dispatch and creates a
second session; a second summary format for the failing case; and doing the
freshness check in a separate job, which would need its own credentials and
could not name a role whose publish it never saw.

## Acceptance criteria

Part A:

- A default-branch publish writes `latest` and the commit tag for every role
  directory under `agents/`, including the three browser-composing roles.
- A browser-composing role publishes without writing the chromium closure
  again: the CLI skips the layers the registry already holds, the trace carries
  no chromium build, and the run prints `reused layer <layer> for <role>
  (<storePath>)` for each one.
- The reused layer image keeps its tags through a role publish, and the trace
  names which layer was covered.
- A layer the workspace resolves that the registry does not hold says so by
  name for that role (`WARNING: layer <layer> was not reused for <role>`), is
  counted in the summary, and the role still publishes.
- A role whose publish fails does not stop the others; the job publishes the
  rest and ends red naming the failed roles.
- A published tag whose registry timestamp is older than this pipeline's start
  beyond five minutes ends the job red with one line naming the role and the
  timestamp the tag still carries.
- A tag the registry answers `404` for, and a tag the registry cannot answer
  for at all, both end the job red and name the role, and absent and unreadable
  read as distinct verdicts in the log.
- The read-back reports the tags of a role whose publish failed too, so one log
  names both the failed and the stale role.
- The publish step issues only named publishes, one per role per tag, and never
  `--all`; a role directory with no publish, or a role in the workspace's role
  table with no directory, fails the layout check.
- An MR dry-run still builds one image, writes no tag, and runs no read-back.

Part B:

- A `prompt` that fails with a retryable answer, followed by a read showing
  `running` or `creating`, exits 0 and its summary line says the turn was
  verified with that status.
- A `prompt` that fails and then reads `idle`, a lookup that returns nothing,
  and a read that cannot be answered, each exit non-zero with one line naming
  the session, the pipeline and the status (or that it was unreadable), printed
  as the error rather than as a stack trace alone.
- A `prompt` or `create` that fails with `401` is reported as rejected naming
  that status, exits non-zero, and issues no verifying read.
- A failed `create` with a session now present under this run's name is reported
  as started, with the same line shape.
- Every daily dispatch outcome prints `action`, `id`, `pruned` and a verdict, in
  the same shape for all three callers, so green and red are told apart from the
  line alone.
- No dispatch sends `prompt` or `create` more than once.

## Proof

- Unit cases over the freshness decision with an injected fetch: moved, stale,
  absent, unreadable, one tag inside the five-minute window and one just
  outside. Each asserts the returned verdict and the role named.
- The layout check, run in this MR after editing the script back to `--all` and
  after removing one role's publish call: both go red, and the pasted output is
  in the MR. This is the case that proves the check no longer blesses the
  defect.
- Dispatch cases in each of the three callers' existing fake-client suites: a
  fake whose `prompt` rejects with a `524`-shaped error and whose `getByName`
  answers `running`, then `idle`, then nothing; and a fake whose `create`
  rejects with a session present on the next read. Each asserts the dispatch
  verdict and the printed line.
- The first default-branch publish after merge: the job log lists one named
  publish per role with both tags, its layer list is compared with the previous
  `--all` run's, and the read-back prints a timestamp from that run for all
  twenty tags. `curl -I https://repo.slopkit.dev/agents/agency-developer@latest`
  then answers with that run's timestamp instead of `Sun, 08 Nov 2026`.
- The same run's trace for reuse: `reused layer agent-browser for <role>
  (<storePath>)` and the same line for `chromium`, `layers_not_reused=0`, zero
  chromium build lines counted out of the log, free space printed before and
  after the loop, and the job's wall clock beside the previous `--all` run's.
  `curl -I https://repo.slopkit.dev/layers/agent-browser@latest` still answers
  `2026-10-31`, which is the tag of the layer that was reused rather than
  rewritten.
- The next `KIT_RUN_MAINTENANCE=1` schedule prints a verdict in its dispatch
  line. A `524` cannot be forced on demand, so the fake-client cases carry that
  criterion and the scheduled run carries the line's shape.

## Open decisions

None open. Settled here, with the reason each was a choice rather than a
default:

- The browser-composing roles reuse the published browser layer instead of
  writing it again. That is the owner's call on this MR, and the registry backs
  it: `layers/agent-browser@latest` stands at 2026-10-31 and
  `layers/chromium@latest` at 2026-11-07, so writing it again recreates bytes
  that are already published. The mechanism is the CLI's own layer skip, not a
  `rig pull`, for the reason given above.
- Skew tolerance is five minutes; the drift this catches is days.
- The freshness check does not run on MR dry-runs, because a dry-run writes no
  tag and has nothing to read back.
