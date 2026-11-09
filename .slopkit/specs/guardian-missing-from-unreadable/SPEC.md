---
title: "guardian 2026-11-09: a guard that cannot tell missing from unreadable, and a preflight that cannot tell archive from delete"
kind: spec
mr_iid: 156
---
# Guardian review, 2026-11-09

## Layout check first

This project does not consume protector, and it has not for the whole week. On
`main` at `bf6f2966` there is no `.protector/`, no `.protector/stack.nix`, and no
legacy root `protector.stack.nix` or `protector.expect.nix`:

```text
$ ls .protector
ls: cannot access '.protector': No such file or directory
$ find . -name 'protector*' -not -path './node_modules/*' -not -path './.git/*'
./layers/protector
```

`layers/protector` is the layer that ships the binary and the usage skill to this
agent; it is a tool, not a stack. So there is no layout to migrate, nothing for
`protector sync` to regenerate, and no `.protector/expect.nix` backlog to rank.
No `kit::protector` MR today. Enrolling `slopkit/agency` in protector stays a
human decision, and it did not change this week.

There is no suppressor list, so the "ranked violations" here are the reds the
schedule itself produced. I read every job in the last three default-branch and
maintenance pipelines on `bf6f2966`.

## What the schedule says today

Pipeline `16803` (2026-11-09 02:03, maintenance) is red in one job:

```text
cleanup-projects   archived=5 failed=0        (5 × 201)
                   deleted=0  failed=235      (235 × 403 {"message":"403 Forbidden"})
```

`deploy`, `wait`, `kit:assert-secrets`, `stalled-merges` and `steward-review` are
green in that pipeline. Pipeline `16804` (the API-triggered full run, same sha)
finishes the integration suite green in 599s. Pipeline `16800` (2026-11-08) is
red in `test-integration-main`, and `16778` is red in `steward-page` and
`cleanup-projects`. `16779`'s `publish-agents` failure, the `writing` layer
importing a path outside its archive, was fixed on `main` by `1dc20ab`.

So two things are still red and both are real: the delete sweep has never
deleted anything, and two guards report a failure as a different failure. Two
open merge requests already own the adjacent work: !131 (the 403 body gains the
grant sentence) and !155 (the integration suite's turn probe gets a readable
source, and the merge-time split gets a landing check). Neither touches the two
items below.

## Item 1: the steward-page guard reports "unreadable" as "missing", after waiting 30 minutes for an answer no wait can change

**Where.** `scripts/assert-steward-page.ts`. The retry loop treats every answer
that is not `2xx` the same way, and the last line folds all of them into
`MISSING`.

**What happens.** Job `80847` (2026-11-08, pipeline `16778`) ran 120 attempts
over 1854 seconds and ended:

```text
ERROR: MISSING roles/steward/daily/2026-11-08.md (slopkit/kit-memory answered 404) after 120 attempt(s) (1854s)
```

A `404` is honestly "not yet": the steward session may still be writing. A `401`
or `403` is not. A revoked token, a lost `api` scope, or an identity removed from
`slopkit/kit-memory` produces the same retry for the same 30 minutes, then the
same `MISSING` sentence. A `5xx` or a connection error is GitLab being unwell,
which is also not the page being absent, and the loop spends the whole budget on
it before saying the page is missing. The guard exists so that "the session ran
and left no page" is a red pipeline with a name. It currently also says that
when the pipeline simply could not read the file.

**Guessed consequence: security-relevant medium.** The one failure the guard
cannot distinguish is the loss of the credential it reads with, and that is the
failure a human most needs named. The cost is 30 minutes of the nightly
maintenance job riding on an answer that cannot change, and a reader who goes
looking for a steward page when the fix is a token.

**Proposed refactor.** Classify the answer once, in the existing loop, and let
the class decide whether to retry:

- `2xx` — present, as today.
- `404` — not yet. Retry inside the budget, and keep the `MISSING … answered 404`
  sentence for the exhausted case. This is today's behaviour and it stays.
- `401` / `403` — cannot read. Stop on the first answer, do not sleep for the
  rest of the budget, and print one line naming the token and what to check on
  `slopkit/kit-memory` (`GITLAB_TOKEN` / `GITLAB_GROUP_ACCESS_TOKEN` presence,
  `api` scope, membership). Exit 1.
- Network error or `5xx` — could not read now. Retry inside the budget; when the
  budget ends, the line says `COULD NOT READ <path> (<status or error>) after N
  attempt(s) (Ns)` instead of `MISSING`.

Exit codes stay `0` present, `1` missing or unreadable, `2` misconfigured. The
job is red in exactly the cases it is red today; the change is that an
unreadable answer fails in seconds and says what is wrong.

**Acceptance.** With the existing injected `fetchImpl` seam:

- `401` and `403` produce one attempt, no sleep, exit 1, and a line naming the
  token and `slopkit/kit-memory`.
- `500` and `ECONNRESET` retry to the budget and end with `COULD NOT READ`, never
  with `MISSING`.
- `404` for the whole budget still ends with today's exact
  `ERROR: MISSING … after N attempt(s) (Ns)` line.
- A first-attempt `200` and a page that lands mid-budget still exit 0 with
  unchanged text. `npm test`, `npm run lint`, `npm run check:types` pass.

## Item 2: the sweeps' dry-run preflight reads the token's access level and then throws the number away, and the 403 hint names one grant for two different ones

**Where.** `scripts/cleanup-projects.ts` and `scripts/remove-archived-projects.ts`,
in the `--dry-run` probe and in the `403` branch of the mutation loop.

**What happens.** Both probes `GET /projects/:id`, read
`permissions.project_access.access_level`, and print it:

```text
probe: token can read g/test-a (access_level=50)
```

Nothing compares that number with what the run is about to do. Job `80892`
(today, pipeline `16803`) is the gap in one line: the same token archives five
projects (`201`) and deletes none (`235 × 403`), because archiving needs
Maintainer and deleting needs Owner. A dry run of that delete sweep would have
printed a green `token can read … (access_level=…)` and a clean summary. The
`hint:` sentence has the same problem from the other side: it says `token lacks
Owner` for both scripts' `403`s, including the archive `403` in
`cleanup-projects.ts`, where the missing role is Maintainer.

**Guessed consequence: medium.** The delete sweep is the only path that empties
the test-project backlog, it has been red every night since at least 2026-11-02,
and 235 archived projects are waiting on it. The grant is a human action, so the
one thing this code must do is name the grant exactly. Today the only self-check
it has says the token is fine, and the hint names the wrong role when archiving
is the call that failed.

**Proposed refactor.** One small table, in one place, that says what each action
needs and what to tell a human when the level is short:

| Action | Minimum level | Sentence |
| --- | --- | --- |
| archive | Maintainer (40) | archiving needs Maintainer on `<group>` — grants are a human action |
| delete | Owner (50) | deleting needs Owner on `<group>` — grants are a human action |

Both scripts use it for the probe verdict and for the first `403` hint. The
probe keeps its existing line unchanged (an existing `grep 'probe: token can
read'` and its tests keep working) and adds one line only when the level it read
is below the minimum for the sweep it is dry-running:

```text
probe: token can read g/test-a (access_level=40)
probe: access_level 40 is below the 50 this run needs to delete — the identity needs Owner on slopkit/dev-agency
```

A known level below the minimum counts as a failed probe in a dry run, which is
the rule both scripts already document ("a dry run … exits 1 when its read probe
fails: a token that cannot act fails the run"). An unreadable or absent level
(`project_access` null and no `group_access`) prints as `unread` and fails
nothing, so a listing shape this code does not understand cannot invent a red.
Real runs keep their selection, their ordering, their per-project counting and
their exit code; only the tooltip changes.

**Acceptance.** In both scripts' existing stub seams:

- The delete probe with `access_level: 40` prints the Owner line, exits 1, and
  issues no `DELETE`.
- The delete probe with `access_level: 50` prints today's line and exits 0.
- The archive probe with `access_level: 40` prints today's line and exits 0.
- A probe body with no `permissions` prints `unread` and exits 0.
- An archive `403` in a real run hints Maintainer; a delete `403` hints Owner.
- The existing `access_level=50` assertions still pass unchanged.

Neither script is silenced: a real run still exits 1 on a failed archive or
delete, and the `deleted=… failed=… skipped=…` line keeps its shape.

## Why two items, not five

The three items at the top of the ranking this week are already owned: !131 for
the `403` body and !155 for the integration suite's unreadable turn probe and the
merge-time split. Writing them again would be a duplicate merge request, not
work. What is left, and what these two items are, is the same defect in two
guards: a check whose answer folds together cases that need different actions.

## Not in this spec

- Enrolling `slopkit/agency` in protector. Raised before; still a human decision.
- Granting the delete sweep its Owner role. That is a human action on
  `slopkit/dev-agency`, not a code change. Item 2 makes the code name the grant
  precisely; it cannot make it.
- Quieting the nightly cleanup by skipping the sweep or adding `allow_failure`.
  The sweep should be red until it can delete; a red that is explained is worth
  more than a green that does nothing.
- The split lane and the integration evidence probe in !155, and the 403 body
  sentence in !131.

## Testing

Both items are testable at seams that already exist: the injected `fetchImpl` in
`scripts/assert-steward-page.test.ts` and in the two sweep test files, both of
which already stub the probe response. No new seam, no network, no product
surface.

Testers: the only surfaces that change are job and script output, plus an early
exit where waiting cannot help. What is archived, deleted, selected, or reported
as present is unchanged. The nightly `cleanup-projects` run will still be red
until the Owner grant lands, and its last lines should now say which role is
missing rather than printing a green probe.
