---
title: "guardian 2026-11-04: the nightly cleanup fails on nothing but a status code"
kind: spec
mr_iid: 130
---
# Guardian review, 2026-11-04

## Layout check first

This project does not consume protector. On `main` at `57c4b83` there is no `.protector/`,
no legacy root `protector.stack.nix` or `protector.expect.nix`, and
`protector check --dir .` stops at `Could not read ./.protector/stack.nix`. The only
protector files in the tree are `layers/protector/{flake,default}.nix` and `SKILL.md`, which
ship the binary and the skill to this agent. That is a tool, not a stack.

So there is no layout to align, nothing to run `protector sync` on, and no `expect.nix`
backlog to rank. No `kit::protector` MR today. Enrolling the repo stays a human decision and
I am not raising it a fourth time.

## What the schedule says today

Maintenance pipeline `16599` (2026-11-04 02:00) ran three jobs. `stalled-merges` passed.
Two failed:

```text
cleanup-projects   deleted=0 failed=217   (217 × `403 {"message":"403 Forbidden"}`)
steward-review     failed
```

The `wait` job in the deploy stage failed too (`deployment "relay" rollout … 0 of 1 updated
replicas available`, timed out after 3 minutes), which is what turns a red maintenance run
red in `deploy` before any of that. I read all three and ranked them.

## Item 1: the cleanup reports a bare status with no way to tell which 403 it hit

**Where.** `scripts/cleanup-projects.ts:150` and the same line in
`scripts/remove-archived-projects.ts:133`.

**What happens.** Both sweeps print the response body of a failed archive/delete:

```text
  → 403 {"message":"403 Forbidden"}
```

GitLab returns that body for every permission failure. Seen in job `79661` (2026-11-04) and
in job `79467` (2026-11-02, same `403 Forbidden` on delete). The reader learns that the token
was refused and nothing about which of the possible refusals it was: token expired, token
missing the `api` scope, or the identity behind it lacking Owner on `slopkit/dev-agency`.
The `hint:` line already says "grants are a human action", so a human is being asked to act
on a message that cannot tell them what to do.

**Guessed consequence: medium.** The job fails honestly, so nothing is silently lost. What is
lost is the diagnosis: 217 identical 403s in a nightly job get read as noise, and the actual
fix (a grant, or a new token) waits. The `GITLAB_CLEANUP_TOKEN` grant is a human action by
design, so the one thing this job must get right is telling that human which action.

**Proposed change.** One small helper, `describeFailure(res)`, in `src/errors.ts` next to
`errorMessage`, used by both scripts' non-ok branches:

- default: `<status> <body trimmed to one line, 200 chars>` — the current text for the cases
  where GitLab does say something useful (404 with `{"message":"404 Project Not Found"}` and
  the like);
- 401: append `token rejected — check the token is present, not expired, and has api scope`;
- 403: append `token lacks permission — the identity needs Owner on <groupPath>`.

The last summary line (`archived=… failed=… skipped=… dry-run=…`, `deleted=… failed=…`) and
the exit codes stay exactly as they are, including the `--dry-run` always-zero rule. The
`hint:` line stays. Nothing about which projects are selected changes.

**Acceptance.** Against a stubbed fetch returning `403 {"message":"403 Forbidden"}`, both
scripts print the status, the body, and the Owner-on-`slopkit/dev-agency` sentence. Against a
`404` they print the same text as today. `npm test`, `npm run lint`, `npm run check:types`
pass.

## Item 2: `steward-review` is red and no code in this repo can say why

**Where.** `.gitlab-ci.yml`, job `steward-review`; job `79664` in pipeline `16599`.

**Guessed consequence: medium.** This was a reading failure on my side, not a defect: `glab`
in this session cannot read that job's trace (permissions), so I cannot put a cause in this
spec. I am naming it so it is not lost, not prescribing a change to it blind. The next
guardian run on a token that can read job `79664` should either fix it or drop the item.

## Item 3: `wait` fails when deploy reports success seconds earlier

**Where.** `.gitlab-ci.yml` `wait` job (the `./ci/run-wait.sh` step) and `deploy`
(`ci/apply`); job `79689` succeeded at `06:04:24`, job `79686` timed out at `06:07:37`.

**Guessed consequence: medium.** `deploy` says `deployment.apps/relay configured` and
`Job succeeded`. Three minutes later `wait` gives up on `0 of 1 updated replicas are
available`. On a roll that does not converge, `deploy` reports success and the pipeline reds
three minutes later in a different job with a different message. Whoever reads the pipeline
has to connect two jobs by timestamp to learn that the rollout never came up. This is the
same shape as `steward-green-nightly-that-fails`: a green job that means less than it says.
I am not prescribing the fix here because the right one (have `deploy` hold the rollout
status, or have `wait` name the pod and the last event it saw) depends on what the pod is
actually doing, and the trace I can read says only that it never became available. Wrong one
line is worse than a named item.

## Why three items and not five

There is no suppressor list in this repo, so "ranked violations" here are the failures the
schedule itself produces. I read every red job of the last three maintenance and default
pipelines. Item 1 is the only one with a code fix I can state, test, and ship without
guessing at an environment I cannot see. Items 2 and 3 are recorded so the next run starts
from evidence instead of rediscovering them.

## Not in this spec

- Enrolling `slopkit/agency` in protector.
- Making a red pipeline green by disabling a job, adding `allow_failure`, or retiring the
  archive/delete sweeps.
- Restating the sweep group-lookup work in !125/!129. That is separate and still open.

## Testers

Check `cleanup-projects.ts --dry-run` and `remove-archived-projects.ts --dry-run` still exit 0
with the same summary lines, and that a real 403 (the current schedule reproduces it nightly)
now ends with the Owner sentence. No project is archived or deleted differently than before.
