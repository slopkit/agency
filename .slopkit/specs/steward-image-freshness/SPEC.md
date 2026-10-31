---
mr_iid: 28
---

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
    The 2026-10-11 scaffolding session reproduces this: `sed` is not on PATH here.

**Proposed change.** Two parts: stop one heavy image from blocking the rest, and give the runner
enough headroom to finish at all.

1. `scripts/ci-publish-agents.sh` — publish roles one at a time, cheapest first, and collect
   garbage between them, so the chromium closure is built last and its failure leaves the other
   images pushed. Today the last line is `./rig publish --all "$HOST" --tag latest --tag "$TAG"
   --system "$SYSTEM"`, and the CLI's role-list support is unverified from this session (no `rig`
   binary here), so confirm it against `./rig help` before wiring the loop:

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

   Keep the `.env` S3-credential block (`secretspec.toml` needs it for `rig publish`) and the
   `RIG_PUBLISH_DRY_RUN` early exit ahead of the loop. If the CLI only speaks `--all`, split the CI
   job instead: one `publish-agents` job that excludes the tester and one `publish-agents-tester`
   job, both `resource_group: kit-publish` (the existing lock; the publish is disk-heavy and must
   stay serialized), with the tester job not in the other's `needs`. Either way the point is that a
   chromium disk failure stops being a blocker for `agency-steward`, `agency-planner` and the rest.
   `src/ci/publish-agents.test.ts` asserts the exact `rig publish --all ... ` string (line 20) and
   `rig agent build agency-developer`, so the test changes with the script.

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

3. Make the image's age visible **to the agent that is running in it**, instead of failing a job
   somewhere. (Replaces an earlier draft of this item that made a daily job check staleness; a CI
   check cannot see the drift that matters, and `test-integration-main` is the wrong lever anyway —
   it already lists `publish-agents` under `needs` with `optional: true`, and a failing `needs` job
   *skips* its dependent, so flipping `optional` only changes what happens when the publish job is
   absent from the pipeline.)

   Every agent session should carry, in its context, the revision it is actually running and whether
   that revision is behind:
   - `imageBuildDate` — when the image was built,
   - `imageCommitSha` — the `slopkit/agency` commit baked into that image,
   - `staleImage` — `true` when `main` has moved past `imageCommitSha`.

   Two halves, and they land in different tasks because they touch different trees:
   - **Bake it at publish** (Task 1): `scripts/ci-publish-agents.sh` has `CI_COMMIT_SHA` and can
     stamp it, so the published image carries its own revision and build date as env. This is what
     makes the value *true* rather than *assumed*.
   - **Surface it at dispatch** (Task 2): the agency layer already maps context keys into session
     env via `contextEnv` (`layers/agency/default.nix:45-50`), and the relay builds the agent's
     context in `mrEvent`/`mrPayload` (`relay/dispatch.ts:147-180`). Add the three keys to both, so
     the agent sees them in its prompt context and its env. Steward and guardian create paths
     (`relay/dispatch.ts:274`, `src/cli/steward-daily.ts`, `src/cli/guardian-daily.ts`) carry the
     same three keys — the daily runs are the ones that boot the stalest images.

   Open decision (planner's call). Lean: compute `staleImage` in-session at agent start, comparing
   the baked `imageCommitSha` against the current default-branch tip of `slopkit/agency` fetched over
   the GitLab API with the session's own token. The alternative — computing it in the relay — is the
   weaker fit: the relay knows the deployed tip but not the image's revision unless it queries
   `repo.slopkit.dev` for the `:latest` manifest, and it cannot describe a session whose image
   predates the relay. Define staleness as "the image revision is not the current tip of
   `slopkit/agency`", not "the tip touched image inputs": it is a hint in the prompt, not a gate, and
   `main`-tip drift is the honest reading of `!22`/`!23` sitting unpublished for two days. If the tip
   moves without touching image inputs, a `staleImage: true` is a false positive the agent can ignore
   — the reverse (a stale image reported as fresh) is the bug being fixed here.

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

Then rerun it once now to apply `!22`. Two details the task must respect: the job reads
`GITLAB_TOKEN: $GITLAB_TOKEN` (the admin PAT) and `node scripts/ensure-agent-identities.ts` is
idempotent, so a scheduled re-run is safe but must keep `allow_failure: true` — an identity hiccup
must not fail the daily maintenance. `src/ci/integration-changes.test.ts` counts occurrences of the
default-branch-non-schedule rule string, so keep the second rule verbatim.

If a per-run wiki commit is unwanted, the alternative half of that task is still open: on a
protected-branch push rejection, `commitAndPush` (`src/memory/repo.ts:124`) should push
`HEAD:refs/heads/kit-memory/<role>/<ts>` and open an MR, so a daily page is never silently lost.
Pick one; the schedule is the smaller change.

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
`kit::*` label set, has no `kit-*` note, and was last updated before the relay's start time, run
the existing `resolveDispatchRoles` path once. Reuse the preflight latch (`src/agent-ci/preflight.ts`)
for the "already handled" test rather than a new store. Keep it behind an env flag
(`KIT_BACKFILL_ON_START=1`) so it runs once and can be turned off.

Two implementation facts the task has to settle, both visible in the repo:

- The relay has no project list. It is event-driven and derives `projectId` from each webhook
  (`relay/server.ts`), so the backfill needs an explicit scope — `KIT_BACKFILL_PROJECTS`
  (comma-separated paths or IDs, default empty = disabled) is the lean. Do not enumerate every
  project the relay token can read.
- The entry point is the startup hook at `relay/server.ts:1245`
  (`createServer(createRelayHandler()).listen(port, …)`), which today only logs. Run the backfill
  detached after `listen` resolves so a slow API pass never delays webhook serving, and log one
  line per dispatched MR plus a total.

If a startup pass is judged too broad, a `kit:dispatch-backlog` manual job that shells the same
function is acceptable.

**Which of the two, and why.** The startup pass is the recommendation, for four reasons:

- The failure is a *deploy-time* gap. The MRs were skipped because `!19` landed after they were
  opened; the correct fix is for the acceptor to notice its own backlog the first time it runs with
  the fix, which is exactly a startup pass. A manual job re-introduces the "someone must remember"
  step that caused the ten stranded MRs, and the next relay deploy will not have a human attached.
- Cost is one pass over a bounded list. Scope is explicit (`KIT_BACKFILL_PROJECTS`), and the preflight
  latch means every subsequent start is a cheap no-op, so the flag is a one-way door opened once.
- The blast radius is the same either way. Both options call the same `resolveDispatchRoles` path
  against the same MRs; the only difference is who triggers it. A manual job is not safer, it is just
  later.
- The flag is the escape hatch. If a pass turns out to dispatch something unwanted, `KIT_BACKFILL_ON_START=0`
  on the relay deployment (and a restart) stops it without a code revert, which a manual job does not
  give you without deleting the job.

What the manual job buys, and when it is the better call: the scope is visible in one place before it
runs. If the human would rather see the dispatch list in a pipeline log and click once, the manual
job is right; that is a one-time cost for a one-time backlog. The tasks may ship either, and the
acceptance criteria below are written so either shape passes.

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
- NixOS Wiki / NixOS Discourse on `min-free` and `max-free` — let Nix run its own GC during a
  build instead of failing on a full store mid-unpack; the same class of failure seen in job `73482`.
  https://nixos.wiki/wiki/Storage_optimization
  https://discourse.nixos.org/t/no-space-left-on-device-error-when-rebuilding-but-plenty-of-storage-available/43862
- GitLab Docs, "Control how jobs run" and `needs` — independent jobs in one stage should not be
  serialized behind an unrelated heavy one, and a failed `needs` job skips its dependents rather
  than failing them. Basis for the per-role publish split and the Item 1.3 correction.
  https://docs.gitlab.com/ci/jobs/job_control/

## Delivery shape

- Size: medium
- Shape: epic + tasks (2) when this MR merges
- Split: one epic, two tasks —
  1. **A merged fix has to reach the runner.** Item 1.1/1.2 (per-role publish + disk headroom),
     Item 1.3's publish half (stamp `imageBuildDate`/`imageCommitSha` into the published image), and
     Item 2 (the `kit:ensure-identities` schedule rule). All of it is `.gitlab-ci.yml` plus one
     script, all of it is the same bug class — a green default-branch pipeline that never applies
     what merged — and Items 1 and 2 as separate MRs would edit the same file concurrently for a
     five-line rule change. Item 1.1 is the P1 unblock, so the developer lands that first.
  2. **Say what the session is running.** Item 1.3's dispatch half (the three keys in the session
     context and env, for MR dispatches and for the steward/guardian daily runs) plus Item 3 (the
     relay startup backfill). Both are `relay/` and `src/relay/` changes with their own tests, and
     neither is worth a third MR against the same files.
- Rationale: the human asked for Items 1 and 2 folded (done) and for staleness to reach the agent
  instead of failing a job (done). The runner disk ask in Item 1 is a human/infra action, not a
  deliverable, so it does not get a task. Two tasks is the floor: the CI tree and the relay tree do
  not overlap, and Task 2 depends on Task 1 only for the env var names, which it can tolerate being
  absent (`staleImage` omitted, not `false`).

## Acceptance criteria

Item 1.

- A role build that fails leaves the other roles' `:latest` and `:<sha>` tags pushed; the job exits
  non-zero and names the failed roles.
- `df` output on `/nix/store` is printed before publishing, and a store under the floor fails with
  that message instead of a `cp: No space left on device` from a chromium test asset.
- The chromium closure is built last, with a GC pass between roles.
- The tester's failure cannot skip the lightweight roles' publish (loop or split job; either is
  fine, but a single `--all` failure mode is not).
- A published image reports its own build date and the `slopkit/agency` commit baked into it
  (`KIT_IMAGE_BUILD_DATE`, `KIT_IMAGE_COMMIT_SHA` or the names Task 2 settles on) with no network
  access at build time beyond what the publish already does.
- A session started from that image sees all three keys — `imageBuildDate`, `imageCommitSha`,
  `staleImage` — in its context and in its env, and `staleImage` is `true` after a merge that the
  publish did not reach and `false` on the image built from the current tip.
- The steward and guardian daily dispatches carry the same three keys.
- `npm test` passes with `src/ci/publish-agents.test.ts` updated to the new publish invocation;
  `flake-checks` stays green if image inputs change.

Item 2.

- On the maintenance schedule (`KIT_PIPELINE_SOURCE == "schedule" && KIT_RUN_MAINTENANCE == "1"`)
  `kit:ensure-identities` runs `when: always`; on a default-branch push it stays `manual`.
- `allow_failure: true` is unchanged, and `src/ci/integration-changes.test.ts` still passes.
- After one rerun, `GET /projects/345/members/all` shows `kit-steward` at 40 (Maintainer), and the
  next steward daily page commits to `roles/steward/daily/<date>.md` on `main` with no new
  `memory:` MR in `slopkit/kit-memory`.
- Either the schedule rule or the push-to-`kit-memory/<role>/<ts>` MR fallback lands; a daily page
  is never silently lost again.

Item 3.

- With the backfill enabled (`KIT_BACKFILL_ON_START=1`, or the manual `kit:dispatch-backlog` job),
  exactly one session is dispatched per open `kit::*` MR that has no `kit-*` note and predates the
  pass; a second run dispatches none.
- The stranded docs MRs (`slopkit/agency` `!24`, `!25`, `!26`, `!16`, `!14`, `!13`, plus the
  `group_365_bot` `!6`–`!10`) gain a `kit-*` note without a human label click.
- With the feature disabled, startup behaviour and API traffic are unchanged; existing relay tests
  pass.
- Scope comes from `KIT_BACKFILL_PROJECTS`, not a scan of everything the relay token can see.
- On the startup path the pass runs after `listen` resolves and cannot delay webhook serving;
  failures log and do not crash the relay.
