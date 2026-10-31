---
title: Ship the text tools agent scripts call, and restart the role timeline
status: "status::draft"
kind: task
spec: steward-session-tooling
source_mr_iid: 17
split_from_mr_iid: 17
mr_iid: 23
---
# Ship the text tools agent scripts call, and restart the role timeline

**What to build:** Every published role root carries `sed`, `awk`, `diff`, `rg` and `glab`, so the
helpers the agents are told to run actually run. A finished agent run appends exactly one entry to
`roles/<role>/timeline.md` in `slopkit/kit-memory`, so the start-of-run digest stops printing
five-week-old history.

**Blocked by:** Nothing for item 1. Item 2 ships for every role except the steward, whose wiki push
rights are still with `slopkit/agency!12` item 5; skip the steward until that lands.

**Do not redo:** Anything in `!12` (relay dispatch, forge host, `session_transcripts`, silent
dispatch failures). `!12` item 5 is the only dependency, and only for the steward's timeline.

**Source:** `.slopkit/specs/steward-session-tooling/SPEC.md`, steward review 2026-10-09, items 1
and 2. Two decisions were left open in the SPEC; take the leaning there, both are cheap to flip in
review:

- Item 1: add `pkgs.glab` to the agency layer. Do not add a compose/`kit.layers.gitlab` dependency,
  which is what leaks the gitlab.com default from `!12` item 2 into session env.
- Item 2: option A, wire the existing `appendRoleTimeline`. Option B (delete the stale digest
  section and the prompt claim) is the fallback if per-run wiki commits turn out to be unwanted.

## Deliverables

1. `layers/agency/default.nix:100` — extend the package list so every role root has the tools:
   `packages = [ pkgs.nodejs_26 agencyNpm pkgs.gnused pkgs.gawk pkgs.diffutils pkgs.ripgrep pkgs.glab ];`
   Then the `glab ci list` / `glab ci status` commands in `AGENTS.md` work as written, and
   `memory_search` takes its `rg` path (`src/memory/store.ts:96`) instead of the grep fallback.
2. `scripts/wait-ci.sh` — stop needing `sed`. Parse the project path in plain bash
   (`${REMOTE_URL#https://*/}`, strip `git@host:`, strip `.git`, slash-encode for the API) and
   replace the two `sed '/^A new version of glab/d'` filters with
   `grep -v -e '^A new version of glab' -e '^https://gitlab.com/gitlab-org/cli'`.
3. `scripts/stop-and-archive-test-projects.sh:54` — same `sed` removal, so no shipped script calls
   a binary the image does not carry.
4. `flake.nix` — one check beside `agency-flue-env` (`flake.nix:251`) that each of `sed`, `awk`,
   `diff`, `rg` and `glab` resolves in a built role root. Use the existing
   `agents-agency-<role>-root` packages (`flake.nix:97`) and test both `developer` and `steward`, so
   dropping a tool from the agency layer fails CI instead of a session.
5. `src/agents/shared.ts` — call `appendRoleTimeline` (`src/memory/append-timeline.ts:49`) from
   `useAgentFinish` in `mountAgentBase`, next to the existing `useAgentStart` at line 161. The hook
   fires at every would-stop, so guard with a module-level set keyed by `` `${role}:${commitSha}` ``
   and append once per run. Best effort: catch and log a failed wiki push, never fail the run. Skip
   the steward.
6. Tests: a second finish for the same `role:sha` writes nothing, and a failed push is logged and
   swallowed.

## Out of scope

- Runner disk exhaustion in `publish-agents` (ops, not code).
- The 16 stalled `kit::docs` MRs; that is `!12` item 1.
- `slopkit/agency!4`; no lane maps to `status::ready`, so it stays a human call.

## Acceptance criteria

Copied from the SPEC; the tester verifies these, not a restatement of the diff.

- `command -v sed awk diff rg glab` succeeds in every published role root, including `developer`
  and `steward`.
- The new flake check fails if any of the five is dropped from the agency layer.
- `bash scripts/wait-ci.sh` on a repo with a pipeline runs to completion with no
  `command not found` output.
- `memory_search` takes the `rg` path, with no fallback warning.
- `agency-steward-layers` stays green.
- After a run in any non-steward role, `roles/<role>/timeline.md` in `kit-memory` gains exactly one
  entry for that commit; a repeated finish for the same role and commit adds nothing; a failed wiki
  push logs and does not fail the run; the steward is skipped.
