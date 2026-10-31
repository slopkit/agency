---
mr_iid: 17
---

# Steward review 2026-10-09: agent sessions lack the tools their own scripts call, and the role timeline has been dead since the cutover

Daily steward review of 2026-10-09. Window reviewed: 2026-10-02 to 2026-10-09, plus every open
`kit::*` MR in the `slopkit` group (39 open). Findings are ordered by impact.

Already filed, so not repeated here. The 2026-10-08 review wrote
`.slopkit/specs/steward-lane-plumbing/SPEC.md`, which merged and split into `slopkit/agency!12`
(epic `agent-lane-plumbing`, still `status::draft`). That spec covers relay dispatch on
agent-opened MRs (item 1), the forge host `GITLAB_HOST` / `CI_API_V4_URL` (item 2), the
`session_transcripts` SQL (item 3), silent dispatch failures (item 4) and the steward's missing
wiki push rights (item 5). This run hit items 2 and 3 again: `memory_read` returned `401` and
`session_transcripts` returned
`operator does not exist: bigint >= timestamp with time zone`. Both are live defects, both are in
`!12`, and neither is worth a second spec. This review therefore used the wiki through the GitLab
API, MR notes, pipelines, the relay state and the published image closures.

## Item 1: `sed`, `awk`, `diff` and `rg` are missing from every agent image, and `glab` is missing from six of seven

**Observation.** Every published role root ships coreutils, `grep`, `find`, `jq`, `git`, `curl`
and `node`, but no `sed`, `awk`, `diff` or `rg`. `glab` is present only in the steward root,
because the steward is the one role that composes `kit.layers.gitlab`. `AGENTS.md` tells agents to
watch CI with `./scripts/wait-ci.sh`, and that script calls `sed` six times and `glab` four times.
So in six of the seven roles it dies on a missing binary before it can resolve a pipeline. The
steward root gets past `glab` and dies on `sed` instead.

This matters beyond one helper. `memory_search` spawns `rg` (`src/memory/store.ts:96`) and falls
back to a grep walk only when the binary is missing (`src/memory/store.ts:125`), so wiki search
runs the slow path in every session.

**Evidence.**

- Live scaffolder session, `command -v`: `sed`, `awk`, `diff`, `rg` and `glab` all missing; `jq`,
  `git`, `grep`, `find`, `curl`, `node` present.
- `bash scripts/wait-ci.sh` prints `scripts/wait-ci.sh: line 16: sed: command not found` twice,
  then `Project: ` (empty), then `scripts/wait-ci.sh: line 31: sed: command not found` and sits on
  `Waiting for pipeline to be created... (1/30)`.
- Per-role root inspection, `/nix/store/*-kit-agent-agency-<role>-root/bin`:

  | role | sed | awk | diff | rg | glab |
  |------|-----|-----|------|----|------|
  | developer, tester, documenter, planner, reviewer, guardian, scaffolder | no | no | no | no | no |
  | steward | no | no | no | no | yes |

- `scripts/wait-ci.sh` calls `sed` at lines 16, 18, 23, 31, 50 and 77, and `glab` at lines 31, 50,
  77 and 90. `scripts/stop-and-archive-test-projects.sh` calls `sed` at line 54.
- `AGENTS.md` lines 5 to 9 and 27 to 29 are the instruction that sends agents here.
- The dependency is not incidental. The tools are simply absent from
  `layers/agency/default.nix:100`, `packages = [ pkgs.nodejs_26 agencyNpm ];`.

**Proposed change.**

1. Add the missing tools to the agency layer so every role has them, in
   `layers/agency/default.nix`:

```nix
  packages = [ pkgs.nodejs_26 agencyNpm pkgs.gnused pkgs.gawk pkgs.diffutils pkgs.ripgrep pkgs.glab ];
```

   `glab` belongs here rather than in a compose change. Only the steward composes
   `kit.layers.gitlab`, and `!12` items 2 documents that layer's gitlab.com default leaking into
   session env. A plain `pkgs.glab` gives the other roles the binary without that baggage.

2. Stop relying on `sed` in `scripts/wait-ci.sh`. The path parsing is plain bash, and the update
   notice filter is a `grep` (already present):

```bash
  PROJECT_PATH="${REMOTE_URL#https://*/}"
  PROJECT_PATH="${PROJECT_PATH#git@*:}"
  PROJECT_PATH="${PROJECT_PATH%.git}"
  PROJECT_ENCODED="${PROJECT_PATH//\//%2F}"
```

   Replace the two `sed '/^A new version of glab/d'` filters in each pipeline with
   `grep -v -e '^A new version of glab' -e '^https://gitlab.com/gitlab-org/cli'`. Keep the filter
   unless a check proves `glab api` writes the notice to stderr.

3. Mirror the same `sed` removal in `scripts/stop-and-archive-test-projects.sh:54`, so no shipped
   script needs a tool the image does not carry.

4. Add a flake check next to `agency-flue-env` (`flake.nix:251`) that asserts `sed`, `awk`, `diff`,
   `rg` and `glab` resolve in a built role root. Use the existing
   `agents-agency-<role>-root` package (`flake.nix:97`) and test both `developer` and `steward`.
   One build already exists per role, so this is cheap, and it stops the next regression at the
   source.

**Priority:** P1. A documented helper that cannot run is worse than no helper, and agents keep
burning turns rediscovering commands that are not installed.

## Item 2: role timelines stopped at 2026-08-29, and `appendRoleTimeline` has no caller

**Observation.** The group wiki keeps a `roles/<role>/timeline.md` per role, and the start-of-run
digest prints its last five entries under `Recent timeline`. The writer is `appendRoleTimeline`
(`src/memory/append-timeline.ts:49`). Nothing calls it. It was wired to the old CI lanes, those
lanes were deleted in the Flue cutover, and the function survived as dead code with only its unit
test. So the digest has been feeding agents five-week-old history.

**Evidence.**

- `grep -rn "appendRoleTimeline" .` (excluding `node_modules`) matches only
  `src/memory/append-timeline.ts` and `src/memory/append-timeline.test.ts`. No agent, CLI, relay or
  runtime module imports it.
- `roles/steward/timeline.md`, `roles/documenter/timeline.md` and `roles/guardian/timeline.md`
  still hold the bare `# Timeline` stub (`src/memory/repo.ts:26`). The populated files
  (`developer`, `tester`, `reviewer`, `planner`, `scaffolder`) end at 2026-08-29 with the old
  `slopkit/site` runs.
- `src/memory/digest.ts:40` still emits `### Recent timeline`, sourced from
  `roles/<role>/timeline.md` at session start (`src/memory/peek.ts:25`).
- The role prompt states "Timeline entries are written automatically after each run"
  (`src/agents/shared.ts`, `SHARED_INSTRUCTIONS`). That is not true today.
- `useAgentFinish` exists and is exported by the pinned `@flue/runtime` 2.0.3, and fires at every
  would-stop, which is why the once-per-run guard below is needed.

**Proposed change.** Pick one.

A. Wire it best-effort from `useAgentFinish` in `mountAgentBase` (`src/agents/shared.ts`).
   `src/agents/shared.ts` already uses `useAgentStart` from the same module. The hook fires at
   each would-stop, so guard with a module-level set keyed by `` `${role}:${commitSha}` `` and
   append once. Skip the steward until `!12` item 5 lands wiki push rights there. Catch and log a
   failure instead of throwing, so a wiki hiccup never fails a developer or reviewer run.

B. If per-run wiki commits are unwanted, delete the `Recent timeline` section from `digest.ts`
   and drop the prompt claim, rather than shipping a section that is always stale.

I lean to A.

**Tests.** One case that a second finish for the same `role:sha` writes nothing, and one that a
failed push is logged and swallowed. Add a `digest.ts` case only if B is chosen.

**Priority:** P2. Not urgent, but the digest currently spends context on stale entries, which is
the same failure mode as a silently-failing memory write.

## Out of scope

- Anything in `!12`, including relay dispatch, the forge host, `session_transcripts`, silent
  dispatch failures and the steward's wiki rights. Item 2 here depends on `!12` item 5 only for the
  steward, and skips that role until it lands.
- The runner disk exhaustion in `publish-agents` (noted below). That is an ops problem.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: two few-file fixes in the same package, no new subsystem, both ship in one
  `publish-agents` cycle. Splitting into an epic plus two tasks costs two extra agent loops for
  roughly six files. If the human wants item 2 reviewed separately, say so and I will split it.

## Acceptance criteria

Item 1.

- `command -v sed awk diff rg glab` succeeds in every published role root, including `developer`
  and `steward`.
- The new flake check fails if any of the five is dropped from the agency layer.
- `bash scripts/wait-ci.sh` on a repo with a pipeline runs to completion with no
  `command not found` output.
- `memory_search` takes the `rg` path, with no fallback warning.
- The steward still composes `kit.layers.gitlab`; `agency-steward-layers` stays green.

Item 2.

- After a run in any non-steward role, `roles/<role>/timeline.md` in `kit-memory` gains exactly one
  entry for that commit.
- A repeated finish cycle for the same role and commit adds nothing.
- A failed wiki push logs and does not fail the run.
- The steward is skipped until `!12` item 5 merges.

## Also noted, no change proposed

- `publish-agents` failed once on 2026-10-08T15:11 (job `72219`) with
  `OSError: [Errno 28] No space left on device` while building the tester's chromium closure
  (`gtk4-4.22.4-dev`). The 02:03 run today published fine, so this looks like runner disk, not a
  code bug. Worth a human look at the runner's store size.
- 16 open `kit::docs,status::ready-for-review` MRs across five projects carry zero notes and no
  pipeline. That is the exact shape `!12` item 1 would fix. Until dispatch lands, they wait on a
  human.
- `slopkit/agency!4` is still `kit::epic,status::ready` with a human-enabled auto-merge on a red MR
  pipeline (`publish-agents`, then `test-integration`). `status::ready` maps to no role, so no lane
  can move it. Human decision, flagged since 2026-09-22.
- The guardian logged a no-op for `slopkit/agency` on 2026-10-08: there is no `.protector/` layout,
  so there is nothing to rank. Agency carries no guardian cron in its `.gitlab-ci.yml` (only the
  daily maintenance schedule), so no code change is due. If the guardian is ever enrolled here,
  adopt protector first.

## Sources

- defangdevs/agent-box issue 372, "Agent PATH has no grep, sed, find or xargs": the same class of
  bug in a Nix agent sandbox, where `agentBaseTools` shipped `gawk`, `diffutils`, `jq`, `ripgrep`
  and coreutils but not `gnused`, `gnugrep` or `findutils`.
  https://github.com/defangdevs/agent-box/issues/372
- archie-judd/agent-sandbox.nix, which keeps an explicit `commonTools` list because a Nix sandbox
  only has the tools you name. Basis for pinning the tool list in a flake check.
  https://github.com/archie-judd/agent-sandbox.nix
- Towards Data Science, "A Practical Guide to Memory for Autonomous LLM Agents". Names the failure
  found here: a memory writer that quietly stops writing while the reader keeps serving stale data.
  https://towardsdatascience.com/a-practical-guide-to-memory-for-autonomous-llm-agents/
- Hidekazu Konishi, "AI Agent Memory Design Guide", on staleness and provenance in memory.
  https://hidekazu-konishi.com/entry/ai_agent_memory_design_guide.html
