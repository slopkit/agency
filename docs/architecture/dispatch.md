# Dispatch, preflight and the MR lanes

How a wake reaches a role and what the relay decides before it does. The event table, wake
markers and silent-wake detection live in [`relay/README.md`](../../relay/README.md); the roles
and statuses in [`docs/guide.md`](../guide.md).

## Sessions

One Rig session per `(project, MR, role)`, named `agency-{projectId}-{mrIid}-{role}`
(`agency-{projectId}-push-{role}` when there is no MR; `src/runtime/session.ts`). The session
clones the MR branch and runs warm Flue as a session service; `FLUE_AGENT_MODULE` is the agency
package path of the role's module (`agents/role.nix`), not a name resolved against the clone. The
steward, indexer and operator are conversation-scoped instead, named by conversation id.

Roles get rig's `--depth 1` snapshot except four (`cloneDepthForRole`). The janitor gets the full
history (`depth: 0` on the survey create, `workdirDepth=0` on the relay trigger): blame, deleted
code and how an abstraction grew are part of its survey. The reviewer, developer and documenter
get full clones too, because they diff an MR against `origin/<target>`. It also composes the `devenv` layer, so it runs the project's own
checks in the project's own shell.

Create recovery (`relay/session-lifecycle.ts`): a parked session (`stopped`, `suspended`,
`archived`) keeps its home and is resumed, a dead one is prompted first and recreated only when the
prompt fails, and a create that never becomes ready is recreated once in the background so the
GitLab webhook is not held.

A wake that meets a runtime rollout is sent again for up to 6:40 before the merge request is told it
failed (`relay/README.md` § While the runtime is away).

## Preflight

`src/agent-ci/preflight.ts` decides, before create or prompt, whether an MR role has anything to
do (split wakes and the conversation-scoped roles bypass it). A role's start notes and the relay's
"Dispatch to `<role>` failed" notes do not count as the role's posts. A role that already posted a
`bot-*` note is skipped unless one of these happened since:

- a person changed a `status::*`, `kit::*` or `human::*` label, or commented;
- another agent moved the status to one that maps back to this role (reviewer
  `changes-requested`, `deploy-approved` → developer merge);
- the operator named the role in a comment (`requestedByOperator`, see `docs/guide.md` § Operator
  dispatch);
- the nightly re-drive asked for the run (`redrive`, `relay/README.md` § The re-drive route);
- a pipeline result carried the wake (`pipelineResult`). This is the one wake the latch never
  skips, because the role's own "merging once the pipeline is green" note is exactly what precedes
  a pipeline wait;
- a listed blocker merged or closed for a waiting dependent task (`dependencyWake`); it reaches a
  planner whose newest post is its waiting comment, and `relay/README.md`'s event table says when
  the wake is sent.

The prompt carries the MR's discussions (threads and diff notes with `path:line`, up to 50 notes),
commits and labels.

## Staged split

Planning fans out on merge webhooks, not in a default-branch CI job. A `kit::spec` merge prompts the
warm scaffolder session in `split` mode (epics, or one tiny task); a `kit::epic` merge prompts it in
`epic-split` mode (that epic's tasks). Split wakes reuse the scaffolder session without a wipe,
work on the landing branch rather than the MR source, and bypass preflight. Any other merge wipes
the MR's sessions: the documentation step already ran on the branch; every merge also runs the
dependency scan, which may wake a waiting `status::draft` task's planner when its last blocker
merged (`relay/README.md`'s event table). A close that left the merge request unmerged runs the
same scan after the wipe.

## The small lane

A spec and a task are one artifact at two sizes. A draft spec that turns out trivial is retyped in
place to `kit::task` with `mr_retype` (same branch, same history), and the planner plans it next:
no spec merge, no split wake, no second MR. A spec whose split would open exactly one epic is
retyped to `kit::epic` the same way. Retyping also escalates: a planner or developer that finds a
task bigger than its description sends it back to `kit::spec` for the scaffolder to size. A
downgrade is refused once the MR has left `draft` (`src/tools/core/retype.ts`).

A person may file the task directly: an MR opened by a human with a `kit::*` kind wakes that
kind's state role, and the relay adds `status::draft` when the MR has none.

## Round budget

At most 10 review/test verdicts (`MAX_REVIEW_TEST_ROUNDS`, `src/gitlab/mr-history.ts`) since the
last human answer or `status::blocked`, counted from the MR's label history. `ROUND_STATUSES` in
`src/gitlab/status-machine.ts` holds verdicts only (`changes-requested`, `approved`,
`deploy-approved`), and the same list is gated and counted. At the cap the role calls
`mr_ask_human` with what keeps looping and stops; the answer opens a fresh budget.

A red pipeline wakes the kind's merge owner, and three consecutive failures switch to one "ask a
human" wake. A pipeline is CI-failed only when one of its jobs failed: a `failed` pipeline with every
job `success` or `skipped` (a reviewer or tester verdict check on a green run) wakes nobody and ends
the failure count the way a success does, while a job list that cannot be read keeps the failed
reading.

## Restarting a failed job

`mr_restart_job` (`src/tools/core/restart-job.ts`) restarts one failed job of the latest pipeline on
the session's merge request, on the same commit. Every role with `mr_ask_human` has it.

- **Two restarts per failure.** A failure is one job name on one commit: a push starts a new count, a
  second pipeline on the same commit does not. The count is over every role, wake and session, and a
  person's own Retry is not part of it.
- **The count is in the merge request's notes.** Each restart posts a note with a hidden mark naming
  the job, written before the restart. GitLab's list of retried jobs cannot hold the count: GitLab's
  own `retry:` attempts are in it under the same user, and a role needs the tool most when an outage
  has used those up.
- **Refused:** a job that did not fail (a manual job nobody started included), a job that is not in
  that pipeline, a merge request that is not open, a session without one (the steward, a daily run,
  an operator unless the console started it on a merge request), and a job whose environment tier is
  not `development`, `testing` or `staging`. The refusal says when to call `mr_ask_human`.
- **Afterwards:** a failure wakes the kind's owner as any red pipeline does. A pass wakes a role only
  where that role may merge, so the tool tells its caller to watch the job when it needs the result.
- **GitHub:** the tool (`pr_restart_job`) answers `not_supported` and says to ask.

GitLab needs the Developer role to retry a job; the `bot-*` accounts hold Maintainer.
