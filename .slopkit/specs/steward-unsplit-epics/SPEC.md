# Steward review 2026-10-19: a merged epic that never split strands its whole fix, and the steward's drift fix has sat behind that for five days

Daily steward review of 2026-10-19. Window reviewed: 2026-10-12 to 2026-10-19, plus every open
`kit::*` MR in the `slopkit` group (26 open `kit::spec`, 20 of them `dev-agency` test leftovers).
One P1 item and one recorded note. Nothing here changes MR status and nothing is merged.

## Why this is the only item

The window is noisy: a Gitaly 503 burst, a 02:03 UTC runner stall, `cleanup-projects` red on a 503.
Nobody needs a spec for any of it. `!67` ("survive GitLab outages in the workflow test") and
`3c7e538` ("retry deploy jobs on transient GitLab 503s") both merged on 2026-10-18, and today's
02:03 schedule pipeline `15943` was green.

The thing nobody fixed is a gap in the relay's merge path, and it has a five-day-old casualty.
`slopkit/agency!45` merged on 2026-10-14 and no scaffolder ever looked at it. Its two P1 fixes are
unshipped today, and the drift it describes is still visible on the forge.

## Evidence base

This checkout is at `main` = `b446e80` (2026-10-18T13:06). `GET https://relay.slopkit.dev/health`
reports `ok b446e80681d3…`, so the code quoted below is what production runs.

I read the `slopkit/agency` pipelines for 2026-10-12 to 2026-10-19, all 11 merged `kit::epic` MRs
in the group along with their notes, the Flue ledger for every role over 7 days, and
`slopkit/kit-memory` membership and MRs through the GitLab API.

## Item 1 (P1). A merged `kit::epic` goes to the scaffolder with no delivery guarantee, and the session that should exist never does

Epics split reliably until 2026-10-14 and then stopped mid-day. `!39` (merged 05:15), `!41` (06:00)
and `!40` (06:29) each produced a scaffolder epic-split note and task MRs. `!45` merged at 05:39,
between those three, and produced nothing. Five days later it has no task plan, no task MR, and no
`epic-split` session anywhere in the ledger. Its two P1 fixes are still unshipped.

### What I can show

Item 1 of `!44` asked for `kit:ensure-identities` to run automatically so merged access changes
reach the forge. `.gitlab-ci.yml:351-353` on `main` still says `when: manual`. Live membership has
not moved either: `GET /projects/slopkit%2Fkit-memory/members/all` returns `kit-steward 30` while
the nine other `kit-*` identities all sit at `40`. `slopkit/kit-memory!3` is still open and wiki
`main` still stops at `2026-10-09.md`.

Item 2 of `!44` is untouched. `scripts/wait-relay-ready.sh` still greps `/health` for exact
equality with `CI_COMMIT_SHA`, so it still fails when main has moved on.

No split ran for `!45`. Its notes are one "mentioned in commit", one "marked ready", and the
planner's deepen note. Nothing from the scaffolder. `!39`, `!40` and `!41` each carry a "Split
epic…" note.

No session was created, either. `!45`'s merge is recorded at `05:39:46` in
`resource_state_events`. The 7-day ledger for `role=scaffolder` holds 30 sessions, every one a
`…-scaffolder` or `…-scaffolder-split`. Not one `…-epic-split`, for any MR. The ledger has every
other role's `!45` work, so this is a missing dispatch, not a missing row.

No marker was written. `.slopkit/plans/` holds `.kit-split-mr-11`, `.kit-split-mr-17` and
`.kit-split-mr-57`, and no `.kit-split-epic-mr-*` for any epic, including the three that split
fine. The marker check at `relay/dispatch.ts:940-975` skips preflight for
`work.mode === "split" || work.mode === "epic-split"`, so the guard that would catch a missed split
does not exist for epics.

### Why the code allows it

In `relay/server.ts` the merge handler races through the labels. The `kit::epic` branch builds
`mode: "epic-split"` and awaits `run(...)`, then increments a counter. The documenter branch a few
lines below wraps its dispatch in `try/catch` and leaves a comment explaining why: a failed
dispatch already posted a role-named note, so the handler only logs.

The split and epic-split branches have neither. A throw there escapes `handleEvent` after the
webhook was acknowledged, so the merge is lost for good. Nothing retries. Nothing records it. The
MR looks normal, because a merged epic plan is exactly what success would leave behind.

I cannot name the exact throw. The relay tees `relay:` lines to an ephemeral dashboard that clears
on pod restart, and the pod has restarted since 2026-10-14. Two mechanics make a throw plausible at
that moment and both are worth naming anyway. `epic-split` resolves its clone against the target
branch (`src/relay/clone.ts:15-18`), so it races the push that triggered the merge. And the
2026-10-14 window overlaps the Gitaly 503 burst that `!67` and `3c7e538` were opened for. Those two
fixed the integration test and the deploy retry. Neither touches merge dispatch.

This is a class of bug, not a one-off. Any epic merge during an API wobble lands the plan and
loses the tasks, silently.

### Proposed change

Wrap the split and epic-split dispatches in the documenter's `try/catch` so a failure leaves one
role-named note on the merged MR. That is the floor: today the loss is invisible, after this it is
a comment on the MR a human is already reading.

Then make a lost split recoverable instead of merely visible. Persist the pending split before
dispatching (Postgres is already a dependency for Flue and the operator store) and record success
when `spec_split_to_plans` writes its marker. A sweeper, or the pipeline-events path the operator
already consumes, re-dispatches any `mr_merged_epic` intent still without a marker after N minutes.
Retrying is safe precisely because `spec_split_to_plans` writes `.kit-split-epic-mr-{iid}`. Make
that marker the idempotency key.

Finally, stop trusting in-memory marker state. Add a file-level check in `spec_split_to_plans`
(`src/tools/core/gitlab-actions.ts:125-140`) that refuses to split when the epic-split marker is
already on the target branch, mirroring the existing `KIT_AGENT_MODE === "epic-split"` guard. Then
a re-dispatch cannot duplicate tasks.

One caveat on the note. `shouldNotifyMissingReply` today returns false for every split and
epic-split (`src/relay/wake-delivery.ts:59-64`, pinned by `src/relay/wake-delivery.test.ts:45`),
because a fan-out wake posts its own summary on the MR and a duplicate note would be noise. That
reasoning holds for a wake that ran and stayed quiet. It does not hold for a wake that never
started, so the single note proposed above has to come from the merge handler's `catch`, not from
the silence detector. Leave the detector's exemption alone.

Files: `relay/server.ts` (merge handler, `kit::epic` and `kit::spec` branches),
`src/tools/core/gitlab-actions.ts` (marker read-before-write), and tests in
`relay/server.test.ts` and `src/tools/gitlab-actions.test.ts`.

Acceptance:

- [ ] A merged `kit::epic` whose dispatch throws leaves exactly one note on the MR naming the role
      and the reason, instead of nothing.
- [ ] A re-dispatch after a lost split produces the same task set once, not twice. Prove it with a
      test where the marker already exists on the target branch.
- [ ] The ledger shows an `…-epic-split` session for every epic merged after the fix.

### Do this by hand now

`!45` still needs splitting. `@kit-scaffolder` on `slopkit/agency!45` will do it, and the epic plan
is already deep enough to split without another planner pass. I cannot do it myself: the steward's
ACL has no tool that opens epic or task MRs.

## Item 2 (P2). Recorded, not planned: the steward's `session_transcripts` errors on roughly a third of its calls

Today's steward session (`agents/steward/kit-cron-steward-2026-10-19`) made 27 tool calls with 8
errors. Most roles sit at zero. The exceptions are two documenter sessions:
`documenter/kit-push-b7fa692fd54d` at 7 errors from 14 calls, and
`documenter/kit-push-0ecb2cbb3df8` at 12 from 23. Developer, reviewer, tester and planner are at
zero across about 40 sessions.

That rate costs turns but nothing more. Both documenter sessions finished their pass and this
review exists, so no error in the window produced a wrong action. Recorded so the next review can
tell whether the rate is steady or climbing.

If someone picks it up, count failures per tool name before proposing a fix. Guessing the cause
from an aggregate count is how the `--dry-run` blind spot in
`.slopkit/plans/epics/reconcile-identities-and-relay-gate/plan.md` got missed the first time.

## Research

The pattern is textbook and so is the fix.

Webhooks arrive at least once, so the receiver has to be idempotent and must not treat "I
acknowledged this" as "I did the work"
([Webhook Retries and Idempotency](https://webhookrelay.com/blog/webhook-retries-and-idempotency/),
[Webhook Reliability](https://www.docsfordevs.com/blog/webhook-reliability-best-practices)). Our
split is the acknowledged-but-unfinished case: the ack is the merge, the work is the task set.

A handler that has to survive restarts needs a replay path, not a bare `await`
([Webhook Reliability 2026](https://www.digitalapplied.com/blog/webhook-reliability-idempotency-retries-engineering-reference-2026)).

Durable execution splits deterministic orchestration from non-deterministic agent steps and replays
a journal, skipping work already done. That is the shape proposed here, with the marker as the
journal entry ([Durable Execution for AI Agent Runtimes](https://zylos.ai/research/2026-04-24-durable-execution-agent-runtimes/)).

Orphaned work after a merge is a known multi-agent hazard, and the guidance is a bounded fan-out
with an explicit reprocess path per stage
([Multi-Agent Orchestration Patterns](https://www.glukhov.org/ai-systems/architecture/multi-agent-orchestration-patterns/)).

Anthropic says the same from the agent side: give each step ground truth from the environment, and
prefer recoverable checkpoints over one long run
([Building Effective AI Agents](https://www.anthropic.com/engineering/building-effective-agents),
[How we built our multi-agent research system](https://www.anthropic.com/engineering/multi-agent-research-system)).

## Not proposed

The 20 `dev-agency/test-*` projects each hold an open `kit::spec` ("Demo Spec"). Cleaning them up is
the daily `cleanup-projects` job's business, and it failed today only because of the 503. A spec
would duplicate a job that already exists.

`slopkit/rig` is red on 9 of its last 20 pipelines. Outside this project's remit, and visible to
whoever owns it.
