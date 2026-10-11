# Steward review 2026-10-11: the agent images never finish publishing, so merged fixes never reach a session

Daily steward review of 2026-10-11. Window reviewed: 2026-10-04 → 2026-10-11, plus every open
`kit::*` MR in the `slopkit` group (54 open). Findings are ordered by impact.

## What landed since the last review

The 2026-10-09 spec (`.slopkit/specs/steward-session-tooling/SPEC.md`) and the 2026-10-08 spec
(`.slopkit/specs/steward-lane-plumbing/SPEC.md`) both merged and split. All six follow-up tasks
merged on 2026-10-09/10:

- `!19` relay dispatches agent-opened MRs, `!20` devenv layer on developer/tester,
  `!21` sessions resolve this GitLab instance, `!22` steward evidence query + wiki write path,
  `!23` ship the text tools the scripts call, `!27` docs for the tool set.
- Source is correct on `main` at `c866c20`: `SUBMISSIONS_SQL` compares in epoch milliseconds
  (`src/tools/session-transcripts.ts:53-60`), the three resolvers prefer `GITLAB_HOST`
  (`src/agents/shared.ts:225`, `src/memory/gitlab-api.ts:45`, `relay/dispatch.ts`), the agency
  layer carries `pkgs.gnused`/`gawk`/`diffutils`/`ripgrep`/`glab` (`layers/agency/default.nix:106`),
  and `accessForRole` gives the steward Maintainer on `slopkit/kit-memory`
  (`scripts/ensure-agent-identities.ts:32`).

None of it is in a running session. That is the finding below.

## Item 1 — `publish-agents` fails on every default-branch run, so `agency-*:latest` is stale and every session runs pre-merge code

**Observation.** `publish-agents` is red on every default-branch pipeline that carried the fixes.
The failure is `nix` running out of disk while building the tester's chromium closure, so the run
dies before it pushes any image, including the lightweight ones that build fine. A merge therefore
changes `main` and never changes the image a session boots. The daily `steward-review` job stays
green because it only creates the Rig session; the stale code only shows up inside the session.

**Evidence.**

- `publish/publish-agents` on main, last ten runs: `73482` failed (10-10T19:11, `script_failure`),
  `73427` failed (10-10T08:28, `job_execution_timeout`), `73328` failed (10-09T21:04, `!19` merge,
  `script_failure`), `73263` failed (10-09T20:10, `!20` merge, `script_failure`), `73235` failed
  (10-09T19:48, `!21` merge, `job_execution_timeout`), `73203` failed (10-09T19:36, `!22` merge),
  `72219` failed (10-08T14:32). The successes in that window (`73189`, `73173`, `73290`, `73392`)
  run on merge-request heads, where the job is a dry-run (`RIG_PUBLISH_DRY_RUN=1`,
  `.gitlab-ci.yml:publish-agents`) and pushes nothing.
- Job `73482` trace ends in
  `cp: error copying '.../sized_color_cube_pot_01.html' ...: No space left on device`, then
  `error: 1 dependencies of derivation '...chromium-152.0.7977.64.drv' failed to build`,
  `error: 1 dependencies of derivation '...kit-layer-chromium-root.drv' failed to build`. `73427`
  hit the job timeout on the same closure.
- `integration/test-integration-main` is `skipped` on all five pipelines because it `needs`
  `publish-agents`, so the live workflow has not run against the new code either.
- This session is the proof on the other side. Resolved env of the Flue server pid:
  `GITLAB_HOST=gitlab.techtailors.net`, `KIT_MEMORY_GROUP=slopkit`, `CI_API_V4_URL=https://gitlab.com/api/v4`,
  `FLUE_DB_MODULE=/lib/node_modules/@slopkit/agency/db.ts`. The agency package is image-baked, and
  it behaves as the pre-`!22` code:
  - `memory_read`/`memory_search` on `slopkit/kit-memory` return `401 {"message":"401 Unauthorized"}`.
    Pre-`!22` `memoryConfigFromEnv` took `CI_API_V4_URL` first, which is `gitlab.com` in that env,
    so the mounted tools post to the wrong forge. The same PAT returns `200` against
    `https://gitlab.techtailors.net/api/v4/user`.
  - `session_transcripts` returns `operator does not exist: bigint >= timestamp with time zone`,
    which is the exact pre-`!22` `SUBMISSIONS_SQL`. The fixed query cannot raise it.
  - `sed`, `awk`, `diff` and `rg` are absent from this session's sandbox, i.e. the pre-`!23` layer.

**Proposed change.** Two parts: stop one heavy image from blocking the rest, and give the runner
enough headroom to finish at all.

1. `scripts/ci-publish-agents.sh` — publish roles one at a time, cheapest first, and collect
   garbage between them, so the chromium closure is built last and its failure leaves the other
   images pushed. Verify the CLI accepts a role list before wiring this; `rig publish --all` today
   is the whole reason one failure is total:

```bash
  echo "disk before: $(df -h /nix/store | tail -1)"
  # Cheapest first: the tester's chromium closure is what OOMs the shared store.
  ROLES="${RIG_PUBLISH_ROLES:-agency-steward agency-planner agency-scaffolder agency-reviewer \
    agency-developer agency-documenter agency-guardian agency-tester}"
  for role in $ROLES; do
    echo "publish $role"
    ./rig publish "$role" "$HOST" --tag latest --tag "$TAG" --system "$SYSTEM" || {
      echo "ERROR: publish $role failed"; FAILED="$FAILED $role"; }
    nix store gc || true
  done
  [ -z "$FAILED" ] || { echo "ERROR: roles failed:$FAILED"; exit 1; }
```

   If the CLI only speaks `--all`, split the CI job instead: one `publish-agents` job that excludes
   the tester and one `publish-agents-tester` job, both `resource_group: kit-publish`, with the
   tester job not in the other's `needs`. Either way the point is that a chromium disk failure
   stops being a blocker for `agency-steward`, `agency-planner` and the rest.

2. Give the build auto-GC headroom so it can finish, and fail with a readable message when it
   cannot. In `scripts/ci-publish-agents.sh` before the publish loop:

```bash
  # The agentix store is shared; let Nix free space during the build rather than
  # dying mid-unpack. ~5 GiB floor, ~10 GiB ceiling.
  NIX_GC_OPTS=(--option min-free 5368709120 --option max-free 10737418240)
  free_kib=$(df -k --output=avail /nix/store | tail -1)
  if [ "$free_kib" -lt 10485760 ]; then
    echo "ERROR: <10 GiB free on /nix/store ($free_kib KiB); publish would die mid-build"
    exit 1
  fi
```

   Pass `${NIX_GC_OPTS[@]}` to the build. The `df` line is deliberate: the next failure prints the
   disk, not a copy error from `webgl/sdk/tests`.

3. Make staleness visible instead of silent. `test-integration-main` already exists for this, so
   the cheap addition is a check in `src/cli/steward-daily.ts` (and `guardian`) that reads the
   running session image's revision — `KIT_COMMIT_SHA` or the image tag — and posts one MR-comment-
   free line in the daily log when it is older than the deployed `KIT_COMMIT_SHA`. Today the daily
   job reports `success` while the session runs five-day-old code, which is why this recurred
   uncaught. Alternatively make `test-integration-main` non-optional on `publish-agents`, so a
   failed publish fails the pipeline loudly; that is the simplest version and needs no new code.

**Priority:** P1. Everything merged since 2026-10-08 is unreachable until a publish completes.

**Human/infra ask (not code):** the agentix runner's `/nix/store` is too small for the
`kit-layer-chromium` closure and is shared across projects. Even with gc, that ceiling is the
durable fix; flag it for the runner owner.

## Item 2 — the `!22` identity change was never applied, because `kit:ensure-identities` cannot run on the schedule

**Observation.** `!22` merged the steward to Maintainer on `slopkit/kit-memory` in code
(`scripts/ensure-agent-identities.ts:32`), and the job that writes that level is manual-only on the
default branch. It was not rerun, so the live project still holds Developer and the steward still
cannot push its daily page to `main`. The `memory_write` push path is rejected as a protected
branch, so daily pages go up as merge requests and pile up.

**Evidence.**

- `GET /projects/345/members/all`: `kit-steward` = 30. Every other `kit-*` identity = 40.
- `GET /projects/345/protected_branches`: `main` push = Maintainer (40).
- Open, unmerged steward pages in `slopkit/kit-memory`: `!1` `memory: steward daily 2026-10-08`,
  `!2` `memory: steward daily 2026-10-09`. `roles/steward/daily/` on `main` stops at
  `2026-10-04.md`; there is no `2026-10-05` … `2026-10-10` page at all.
- `.gitlab-ci.yml` `kit:ensure-identities` rules: `if default branch && source != schedule, when: manual`.
  A merged identity change therefore stays inert until a human clicks it, and nothing says so on
  the MR.

**Proposed change.** Let the daily maintenance carry it, so identity drift self-heals the next
morning after a merge. In `.gitlab-ci.yml`, allow `kit:ensure-identities` to run on the maintenance
schedule:

```yaml
  rules:
    - if: $CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_MAINTENANCE == "1"
      when: always
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"
      when: manual
  allow_failure: true
```

Then rerun it once now to apply `!22`. If a per-run wiki commit is unwanted, the alternative half
of that task is still open: on a protected-branch push rejection, `commitAndPush`
(`src/memory/repo.ts:124`) should push `HEAD:refs/heads/kit-memory/<role>/<ts>` and open an MR,
so a daily page is never silently lost. Pick one; the schedule is the smaller change.

**Priority:** P2. Blocks the steward's own wiki write path and leaves the group wiki with week-old
role history.

## Item 3 — the pre-`!19` docs MRs were never re-dispatched, so ten of them still have no reviewer

**Observation.** `!19` makes the relay wake the mapped role when an *agent* opens an MR. It only
fires on a fresh `open` event. The labelled MRs opened before that deploy were never revisited, so
the backlog it was meant to unstrand is still stranded. The documenter keeps opening new docs MRs
that do get reviewed (`!27` merged 2026-10-10T08:33 with two notes), while the older ones sit at
zero notes forever.

**Evidence.** Open `kit::docs,status::ready-for-review` MRs with `user_notes_count: 0`, all by
`kit-documenter`, none of which was opened after `!19` deployed:

- `slopkit/agency`: `!24` (10-09T19:38), `!25` (10-09T19:50), `!26` (10-09T21:06), `!16` (10-08),
  `!14` (10-08), `!13` (10-08).
- Older ones predate the identities and are owned by the `group_365_bot` user: `!6`–`!10`
  (2026-10-04/05).
- `!27`, opened after the deploy, has `user_notes_count: 2` and merged. The fix works forward only.

**Proposed change.** Add a one-shot backfill the relay runs at startup, guarded so it never
double-dispatches: for each open MR in the configured projects that carries a dispatchable
`kit::*` label set, has no `kit-*` note, and was last updated before the relay's deploy time, run
the existing `resolveDispatchRoles` path once. Reuse the preflight latch (`src/agent-ci/preflight.ts`)
for the "already handled" test rather than a new store. Keep it behind an env flag
(`KIT_BACKFILL_ON_START=1`) so it runs once and can be turned off. If a startup pass is judged too
broad, a `kit:dispatch-backlog` manual job that shells the same function is acceptable.

**Priority:** P2. Ten merged-intent docs MRs are one label-click from a human each, and the
documenter's work is invisible until they land.

## Also noted, no change proposed

- `slopkit/agency!4` (`kit::epic,status::ready`) still carries a human-enabled auto-merge on a red
  MR pipeline. `status::ready` maps to no role. Flagged since 2026-09-22; human decision.
- `test-integration-main` has been skipped for the whole window because its `publish-agents`
  dependency failed. Once Item 1 lands it will run again and should be watched for regressions.
- The daily dispatch itself is healthy: `steward-review` and `cleanup-projects` are `success` on
  the 2026-10-10 and 2026-10-11 schedule pipelines (`15461`, `15499`).
- The relay is on current `main` (`/health` → `ok c866c204…`), so the acceptor is not the stale
  half; only the agent images are.

## Sources

- safeguard.sh, "Outdated Container Images Still Running in Production" — nothing in a pipeline
  flags a base image as stale unless something is explicitly checking for it.
  https://safeguard.sh/resources/blog/outdated-container-images-still-running-in-production
- Atharva Unde, "Stop Using `latest` Tags" — a mutable `latest` hides deployment drift and makes a
  stale roll-out indistinguishable from a fresh one. Basis for Item 1.3.
  https://www.atharvaunde.com/blogs/stop-using-docker-latest-tag
- NixOS Wiki / NixOS Discourse on `min-free` and `max-free` — let Nix run its own GC during a build
  instead of failing on a full store mid-unpack; the same class of failure seen in job `73482`.
  https://nixos.wiki/wiki/Storage_optimization
  https://discourse.nixos.org/t/no-space-left-on-device-error-when-rebuilding-but-plenty-of-storage-available/43862
- GitLab Docs, "Control how jobs run" and `needs` — independent jobs in one stage should not be
  serialized behind an unrelated heavy one. Basis for the per-role publish split.
  https://docs.gitlab.com/ci/jobs/job_control/

## Delivery shape

- Size: medium
- Shape: epic + tasks (2) when this MR merges
- Rationale: Item 1 is a CI/publish change plus an infra ask; Item 2 is a `.gitlab-ci.yml` rule and
  one rerun; Item 3 touches the relay. They ship independently. If the human wants only the
  unblock, Item 1 alone is a single task and the other two can wait.
