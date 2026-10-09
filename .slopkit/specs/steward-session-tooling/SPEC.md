# Steward review 2026-10-09: agent images are missing the text tools their own scripts call, and the role timeline has been dead since the cutover

Daily steward review of 2026-10-09. Window reviewed: 2026-10-02 to 2026-10-09, plus every open
`kit::*` MR in the `slopkit` group (39 open). Findings are ordered by impact.

Already filed, so not repeated here. The 2026-10-08 review wrote `.slopkit/specs/steward-lane-plumbing/SPEC.md`,
which merged and split into `slopkit/agency!12` (epic `agent-lane-plumbing`, still `status::draft`).
That spec covers relay dispatch on agent-opened MRs (item 1), the forge host
`GITLAB_HOST` / `CI_API_V4_URL` (item 2), the `session_transcripts` SQL (item 3), silent dispatch
failures (item 4) and the steward's missing wiki push rights (item 5). This run hit items 2 and 3
again: `memory_read` returned `401` and `session_transcripts` returned
`operator does not exist: bigint >= timestamp with time zone`. Both are live defects, both are in
`!12`, and neither is worth a second spec. This review therefore used the wiki through the GitLab
API, MR notes, pipelines, the relay state and the published image closures.

## Item 1: no `sed`, `awk`, `diff` or `ripgrep` in the agent sandbox, so `scripts/wait-ci.sh` cannot run

Observation. Every agent image ships coreutils, `grep`, `find`, `jq`, `git`, `glab` and `curl`,
but not `sed`, `awk`, `diff` or `rg`. `AGENTS.md` tells agents to watch CI with
`./scripts/wait-ci.sh`, and that script shells out to `sed` in six places. It dies on the first
call, resolves an empty project path, and then loops forever looking for a pipeline it can never
find.

Evidence.

- In this steward session: `echo abc | sed 's/a/z/'` prints `bash: sed: command not found` and
  exits 127; `awk` is the same; `jq` works; `command -v rg` finds nothing.
- `bash scripts/wait-ci.sh` prints `scripts/wait-ci.sh: line 16: sed: command not found` twice,
  then `Project: ` (empty), then `scripts/wait-ci.sh: line 31: sed: command not found` and sits on
  `Waiting for pipeline to be created... (1/30)`.
- The dependency is not incidental: `scripts/wait-ci.sh` calls `sed` at lines 16, 18, 23, 31, 50
  and 77, and `scripts/stop-and-archive-test-projects.sh` calls it at line 54.
- Every published role root lacks the binary, not just the steward's:
  `/nix/store/*-kit-agent-agency-{developer,tester,documenter,planner,scaffolder,reviewer,guardian}-root`
  all have no `bin/sed`.
- `AGENTS.md` lines 5 to 9 are the instruction that sends agents here.
- Second-order cost: `memory_search` spawns `rg` (`src/memory/store.ts:96`) and falls back to a
  grep walk only when it is missing (`src/memory/store.ts:125`), so wiki search runs the slow path
  in every session.

Proposed change.

1. Add the missing tools to the agency layer so the PATH matches what the repo's own scripts and
   skills assume. In `layers/agency/default.nix`:

```nix
  packages = [ pkgs.nodejs_26 agencyNpm pkgs.gnused pkgs.gawk pkgs.diffutils pkgs.ripgrep ];
```

2. Stop relying on `sed` at all in `scripts/wait-ci.sh`. The parse and the JSON cleanup are both
   plain bash plus the `jq` that is already present:

```bash
  PROJECT_PATH="${REMOTE_URL#https://*/}"
  PROJECT_PATH="${PROJECT_PATH#git@*:}"
  PROJECT_PATH="${PROJECT_PATH%.git}"
  PROJECT_ENCODED="${PROJECT_PATH//\//%2F}"
```

   The four `sed '/^A new version of glab/d'` filters can go too: `glab api` writes that notice to
   stderr, so the pipes into `jq` are already clean. Keep the filters only if a check proves
   otherwise.

3. Add a flake check next to the existing `agency-flue-env` check (`flake.nix:251`) that asserts
   `sed`, `awk`, `diff` and `rg` resolve on `PATH` inside a built agent root. One build already
   exists per role, so this is cheap and it stops the next regression at the source.

Priority: P1. A documented helper that cannot run is worse than no helper, and agents keep burning
turns rediscovering commands that are not installed.

## Item 2: role timelines stopped at 2026-08-29, and `appendRoleTimeline` has no caller

Observation. The group wiki keeps a `roles/<role>/timeline.md` per role, and the start-of-run
digest prints its last five entries under "Recent timeline". The writer is
`appendRoleTimeline` (`src/memory/append-timeline.ts:49`). Nothing calls it. It was wired to the
old CI lanes, those lanes were deleted in the Flue cutover, and the function survived as dead code
with only its unit test. So the digest has been feeding agents five-week-old history.

Evidence.

- `grep -rn "appendRoleTimeline" .` (excluding `node_modules`) matches only
  `src/memory/append-timeline.ts` and `src/memory/append-timeline.test.ts`. No agent, CLI, relay or
  runtime module imports it.
- `roles/steward/timeline.md`, `roles/documenter/timeline.md` and `roles/guardian/timeline.md`
  still hold the bare `# Timeline` stub. The populated files
  (`developer`, `tester`, `reviewer`, `planner`, `scaffolder`) end at 2026-08-29 with the old
  `slopkit/site` runs.
- `src/memory/digest.ts:40` still emits `### Recent timeline`, sourced from
  `roles/<role>/timeline.md` at session start (`src/memory/peek.ts:25`).
- The role prompt states "Timeline entries are written automatically after each run". That is not
  true today.

Proposed change. Pick one, and I lean to A.

A. Wire it best-effort at the end of a run. `src/agents/shared.ts` already uses `useAgentStart`;
Flue also exposes `useAgentFinish`, which runs at each would-stop, so guard it with a module-level
set keyed by `` `${role}:${commitSha}` `` and append once. Skip roles that cannot push the wiki
yet (the steward, item 5 of `!12`), and log a failure instead of throwing, so a wiki hiccup never
fails a developer or reviewer run.

B. If per-run wiki commits are unwanted, delete the "Recent timeline" section from `digest.ts` and
drop the prompt claim, rather than shipping a section that is always stale.

Priority: P2. Not urgent, but the digest currently spends context on stale entries, which is the
same failure mode as a silently-failing memory write.

## Also noted, no change proposed

- `publish-agents` failed once on 2026-10-08T15:11 (job `72219`) with
  `OSError: [Errno 28] No space left on device` while building the tester's chromium closure
  (`gtk4-4.22.4-dev`). The 02:03 run today published fine, so this looks like runner disk, not a
  code bug. Worth a human look at the runner's store size.
- 16 open `kit::docs,status::ready-for-review` MRs across five projects carry zero notes and no
  pipeline. That is the exact shape item 1 of `!12` would fix; until dispatch lands, they wait on a
  human.
- `slopkit/agency!4` is still `kit::epic,status::ready` with a human-enabled auto-merge on a red MR
  pipeline (`publish-agents`, then `test-integration`). `status::ready` maps to no role, so no lane
  can move it. Human decision, flagged since 2026-09-22.
- The guardian logged a no-op for `slopkit/agency` on 2026-10-08: there is no `.protector/` layout,
  so there is nothing to rank. Agency carries no guardian cron in its `.gitlab-ci.yml` (only the
  daily maintenance schedule), so no code change is due. If the guardian is ever enrolled here,
  adopt protector first.

## Sources

- defangdevs/agent-box issue 372, "Agent PATH has no grep, sed, find or xargs", the same class of
  bug in a Nix agent sandbox, where `agentBaseTools` shipped `gawk`, `diffutils`, `jq`, `ripgrep`
  and coreutils but not `gnused`, `gnugrep` or `findutils`:
  https://github.com/defangdevs/agent-box/issues/372
- archie-judd/agent-sandbox.nix, which keeps an explicit `commonTools` list because a Nix sandbox
  only has the tools you name. Basis for pinning the tool list in a flake check:
  https://github.com/archie-judd/agent-sandbox.nix
- Towards Data Science, "A Practical Guide to Memory for Autonomous LLM Agents". Names the failure
  I found here, a memory writer that quietly stops writing while the reader keeps serving stale
  data: https://towardsdatascience.com/a-practical-guide-to-memory-for-autonomous-llm-agents/
- Hidekazu Konishi, "AI Agent Memory Design Guide", on staleness and provenance in memory:
  https://hidekazu-konishi.com/entry/ai_agent_memory_design_guide.html
