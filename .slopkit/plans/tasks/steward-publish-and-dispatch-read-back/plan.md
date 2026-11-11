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

**Outcome:** the default-branch publish job republishes all ten role images and fails naming the role when a tag it wrote is not the tag the registry answers for. A daily dispatch whose prompt cannot be confirmed asks the runtime what happened and prints that answer, instead of dying on a stack trace.

**Spec:** `.slopkit/specs/steward-the-lanes-that-never-ship/SPEC.md` (spec MR !186), delivery shape: single task, two parts that do not depend on each other. Either can land first.

## Problem and evidence

Two actions happen beside a pipeline and nobody reads the result back.

**Publishing.** On 2026-11-11 at 15:58 UTC the registry answered `@latest` `last-modified` `2026-11-11T15:50` to `15:55Z` for documenter, guardian, janitor, planner, scaffolder, steward and tester, and `2026-11-08` for developer, reviewer and operator. [scripts/ci-publish-agents.sh](../../../scripts/ci-publish-agents.sh) publishes with `rig publish --all`, which drops every agent composing the `chromium` layer, and then republishes the tester by name. The tester is not the only one: developer, reviewer and operator compose `layers.agent-browser`, so their three images sat three days stale while `main` merged eight commits. Pipeline `17041`'s `publish-agents` (`82382`) prints the four skips and exits 0.

The cost shows on `!180`, where the developer session quoted `mr_merge returned: not_human_approved`, a string deleted from `main` by `!172` on 2026-11-10T13:16. Sessions run the published image, so a role image that does not move keeps enforcing rules the repository dropped.

**Dispatching.** Pipeline `17149`'s `steward-review` (`83181`) failed at 15:58:40 with `RuntimeHttpError: session/prompt failed: 524`. Cloudflare answers 524 when the origin did not respond inside its 125 second read timeout. The prompt reached the runtime; whether the turn was accepted is unknowable from that error, and the job reports the unknown as a red with a stack trace and no line naming the session. [src/runtime/daily-session.ts](../../../src/runtime/daily-session.ts) deliberately does not retry `prompt` or `create`, and that stays.

## In scope

Part A, publish:

- The publish step walks the workspace's role list (every directory under `agents/`, ten today) and publishes each image by name with both tags, collecting failures so one role cannot hide the others, ending red naming the ones that failed. The single `--all` call and the tester's named exception both go.
- After the loop, each published `@latest` and `@<commit>` tag is read back from the registry and its last-modified time compared with this pipeline's start. A tag older than the start, past a small skew tolerance, or a tag the registry does not answer for, makes the job red with one line naming the role and the timestamp the tag still carries.
- That comparison is a pure decision over the read answers and the start time, so it is checked with an injected fetch over four answers: moved, stale, absent, unreadable.
- The layout check pins the new invocation: one publish per role directory, both tags, no `--all`, and a role list that agrees with the agents tree.

Part B, dispatch:

- A `prompt` that fails with an answer the existing retry policy calls retryable is verified with a read, never re-sent. The dispatch re-reads the session by name through the retried read path and decides from the status: `running` or `creating` means the turn is in flight and the dispatch passes.
- A failed `create` is verified the same way, by a session now existing under this run's name.
- `idle` after a failed prompt, and an unreadable session, both fail with one line naming the session, its status and the pipeline.
- The line every daily dispatch already prints gains a verdict rather than a second format beside it, and all three callers print the same shape because the shared dispatch produces it.

## Out of scope

- Why three maintenance pipelines started inside 87 seconds. That is a person clicking, and nothing here should fork a pipeline per click.
- The relay's MR lane, which has its own retry-and-note contract for prompt failures.
- The reviewer and operator lanes' behaviour under a stale image. The freeze is the finding; their symptoms get their own spec if they cost a pipeline.
- The 125 second proxy read timeout. Raising it moves the failure later and lives at the edge, not in this repository.
- Layer sizes, registry cache policy, and anything that would make the chromium closure cheaper.

## Risks and unknowns

- **`--all` may publish a layer no role composes.** Its publish would disappear with the flag, and a session that cannot resolve a layer fails at create. Check: the first real run records its layer list beside the previous `--all` run's. Fallback: publish the orphan layer by name too, one more line in the loop.
- **The layout check's role list names nine roles.** `operator` is missing, while `flake.nix` declares ten, so a pin built on that list keeps passing while the operator's image is skipped. Check: the list comes from the agents tree, and a new role directory with no publish call fails the check.
- **Registry timestamps are the only cheap freshness signal.** A moving tag is mutable, so last-modified is what the registry says about the write, not about the image, and a proxy may report its own copy time. Check: the first run reads all twenty tags by hand with `curl -I`; the skew tolerance covers the rest. Fallback: a missing last-modified counts as unreadable and reds the job, which is loud rather than quiet.
- **A status read taken right after a timeout can also be too early.** An `idle` verdict may be a false red while the turn starts a second later. That still beats a stack trace: the line names the session, and for the steward the page guard remains the proof the review ran.

## Dependencies

None. The two parts touch different code and can land in either order, or in one commit.

## Approach

Part A keeps the shell as the loop and moves only the judgement out of it. The loop publishes each role by name and collects failures instead of exiting on the first. The freshness check is a function over the read answers plus the pipeline start that returns the stale and unreadable roles, with the fetch injected, the same seam the steward page guard uses. The role list is read from the agents tree rather than hand-written, because the hand-written one is already one role short.

Part B changes the shared dispatch rather than its three callers: the verification runs after the last attempt throws, and the verdict travels back on the result the dispatch already returns, so each caller prints it in the one line it already has. `isWorkingStatus` in [src/runtime/session.ts](../../../src/runtime/session.ts) already means "running or creating", derived from the live-status set the silent-wake detector reads; the new decision reuses it instead of declaring a fourth copy of the statuses.

Rejected: retrying the prompt, which turns one unconfirmed turn into two, and a job-level `retry:` on `steward-review`, which re-runs the dispatch and creates a second session.

## Acceptance criteria

Part A:

- The default-branch publish republishes `latest` and the commit tag for every role directory under `agents/`, the three browser-composing roles included.
- A role whose publish fails does not stop the others: the job still publishes the rest and ends red naming the failed roles.
- A published tag whose registry last-modified is older than this pipeline's start, past the skew tolerance, ends the job red with one line naming the role and the timestamp the tag still carries.
- A tag the registry does not answer for ends the job red and names the role as unreadable.
- The publish step makes one publish call per role directory and no `--all` call; a return to `--all`, or a role directory with no publish call, does not pass the layout check.

Part B:

- A prompt that fails with a retryable edge answer, followed by a read showing `running` or `creating`, exits 0 and its dispatch line says the turn was verified.
- A prompt that fails and then reads `idle`, and a session that cannot be read, both exit non-zero with one line naming the session, its status (or that it was unreadable) and the pipeline, and that line is the error output rather than a stack trace alone.
- A failed create with a session now present under this run's name is reported as started, the same way.
- Every outcome prints the existing `action id=… pruned=…` line with a verdict appended, so a green and a red job can be told apart from the line alone and no caller prints a second format.
- No dispatch sends `prompt` or `create` more than once.

## Proof

- Unit cases for the freshness decision with an injected fetch: moved, stale, absent, unreadable, plus a tag inside the skew window and one just outside it.
- Dispatch cases for each of the three daily callers with a fake client whose prompt rejects with a 524-shaped error and whose lookup answers `running`, `idle`, and nothing.
- The layout check goes red when the script is edited back to `--all`, shown in the MR.
- The first default-branch publish after merge: the job log lists one publish per role with both tags, and its layer list is compared with the previous `--all` run's. `curl -I https://repo.slopkit.dev/agents/agency-developer@latest` then answers with a timestamp from that run.
- The next `KIT_RUN_MAINTENANCE=1` schedule prints a verdict in its dispatch line. The 524 cannot be forced on demand, so the fake-client cases carry that criterion.

## Open decisions

- The skew tolerance. Five minutes is the proposal; the gap this catches is days.
- Whether the freshness check also runs on MR dry-runs. Proposed: no, a dry-run publishes nothing and has nothing to read back.
