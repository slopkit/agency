---
mr_iid: 75
---

# Approved merges that nothing picks up, and agent work that nothing asks to finish

Three approved changes have been waiting for a merge for a week, and none of them has an actor left
who would do it. Behind that sits a narrower gap: a session that leaves a merge undone
(conflict, red pipeline) is re-woken only when a label moved or a person commented, and a check that
says "this agent already had its turn" cannot tell "it finished" from "it never started".

This spec fixes the small mechanical half and the detection half. It deliberately does not rebuild
the merge lane.

## Evidence base

Read from `main` = `7e3b0817` (2026-10-20T22:46) on 2026-10-21. Jobs are at
`https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`; quotes are copied from the traces and
from the MR note APIs. Secrets are named, never quoted.

- **`!59`** (`kit::docs`, `status::approved`, reviewer-approved 2026-10-14T20:22, 7 days):
  `has_conflicts: true`, `detailed_merge_status: conflict`. Its single change
  (`docs/superpowers/plans/2026-10-14-operator-subscriptions.md`) is now **already on `main`** with
  different content — `git diff e67d977a origin/main -- docs/superpowers/` shows `+9 −3`, all of it
  the session-tools paragraph, so the branch content is obsolete rather than pending.
- **`!53`** (`kit::docs`, `status::ready-for-review`, documenter commit 2026-10-14T06:10, 7 days):
  one file, `AGENTS.md`, now **+41 −2** behind `main` and never reviewed. No reviewer note exists.
- **`!65`** (`kit::docs`, `status::approved`, 6 days): `detailed_merge_status: checking`,
  `has_conflicts: false`; its note from `kit-documenter` lists the blocker — red `deploy_review` on
  `empty app.env values … KIT_TOKEN_OPERATOR`. The diff is one table row in `relay/README.md`
  (`FLUE_DATABASE_URL` in the Secrets table), checked against the branch tip `4b4b0f8f`.
- Nine further `kit::docs` MRs sit at `status::ready-for-review` with **no note by any kit role**
  (`!26`, `!25`, `!24`, `!16`, `!14`, `!13`, `!10`, `!9`, `!8`, `!7`, `!6`, opened 2026-10-04 →
  2026-10-09). Ten of the thirteen components of the 2026-10-20 entry's "nothing left the docs lane"
  are exactly this: an MR with nobody waiting on it.
- `src/tools/acl.ts:30-37`: the documenter's tool row is
  `["mr.comment", "mr.setStatus", "mr.openDraft", "git.pushBranch", "mr.merge", …memory]`.
  The `developer` row (`:17-24`) carries the same set, so `git.pushBranch` is enough to merge the
  target branch and resolve a conflict — the capability is present, the wake is not.
- `src/agents/documenter.ts:29` (the role prompt) has one sentence for merging, on `status::approved`
  / `status::deploy-approved`. It says nothing about a merge that is blocked.
- **`!73`** (`chore: replace ESLint/tsc with oxlint/tsrs`, branch `chore/oxlint-tsrs`, no `kit::`
  label, 2026-10-20): the `npmDepsHash` in `layers/agency/default.nix` and
  `layers/operator-kit/default.nix` goes stale whenever `package-lock.json` moves, and nothing on the
  MR pipeline notices before the image build does.
  - `76160`, `76174` (pipeline `15982`) and `76147` (pipeline `15978`), all on ref `73c2a558`:
    `nix build .#agents-agency-developer failed: … npmDepsHash is out of date`.
  - `76156` / `76127` (pipelines `15988` on `3943e290`, `15983` on `fc26d17b`): the same job, green,
    because the branch fixed the hashes one commit later.
  - The hash lives in two Nix files while the lockfile lives in a third; the only job that fails on a
    mismatch is `publish-agents`, which on an MR is a dry run (`dry-run: build agency-developer
    against latest kit (no S3)` in every MR trace above) and on `main` is 3-10 minutes of image work.
  - **Effect:** an author learns about a stale hash from a 350s image build at the end of the MR
    pipeline, not from a named check. (Checked and *not* the case: no MR trace shows a registry push —
    `76156` and `76127` both stop at `dry-run`; the last real publish in the window is `76048` on
    `main` at `c4234662`.)
- `tests/workflow.integration.ts:328-341` (`agentDidWork`) and `:343-381` (`waitForAgent`): the
  "the test did not create it" claim rests on a kit-`*` note **or a Rig session existing** — and a
  session is created before it is prompted, so existing is not acting. 2026-10-20's `test-integration-main` (`76102`, pipeline
  `15979`) and `test-integration` (`76162`, pipeline `15980`) both fail at step `[8]`
  (`scaffolder split MR` timed out after 900000ms) on the *previous* main `7e3b0817` with `!69`
  unshipped, so this run cannot separate "the test's stopgap" from "the product gap".

## Scope and non-goals

One detection change, one lint-time check and one test-helper fix. No agent role added, no ACL widened, no behaviour invented
for `mr_merge` (a merge cannot be performed on a conflicted branch, so there is nothing to invent).

Out of scope, deliberately:

- **Durable split intents and the merge-path `try/catch`.** Epic
  `.slopkit/plans/epics/durable-split-intents/plan.md` (from `!68`, merged 2026-10-20) owns the root
  cause of `!45` and of the `[8]` step. Nothing here overlaps it.
- **The oxlint migration itself.** Item 2 names a check for the lockfile/hash pair; it does not
  review `!73` or change how lint runs.
- **The nine stale `kit::docs` MRs.** Item 1 makes the *next* one detectable and gives the
  documenter a rule; closing or refreshing the existing nine is a human or `@kit-documenter` action
  on each MR.
- **`GITLAB_CLEANUP_TOKEN` and the 138 archived `dev-agency/test-*` projects.** Human action, already
  recorded in `!69`.

## 1. A blocked merge says nobody was asked to finish it

**Observation.** An approved MR whose merge step cannot run stays open with no note saying so unless
the agent that tried chose to leave one. The MR is then indistinguishable from one waiting on a
person, and no job looks for it.

**Evidence.** `!53` has no note at all and no reviewer; `!59` has a reviewer approval and then
silence for seven days; `!65` is the only one where an agent explained the block, and that note is
five days old. Across the four `kit::docs` MRs whose whole history is on record, "documenter merges
after approval, and comments when it does not" is the stated rule (`src/agents/documenter.ts:29`) but
nothing verifies the second half.

**Proposed change.** All in `slopkit/agency`, one new module plus one prompt paragraph.

1. New `src/integration/approved-merge-latency.ts`:

   ```ts
   export type ApprovedMr = {
     iid: number;
     labels: string[];
     detailedMergeStatus: string;
     hasConflicts: boolean;
     approvedAt: string | null;
   };

   export type StalledMerge = {
     iid: number;
     reason: "conflict" | "checking" | "blocked" | "pipeline";
     ageHours: number;
   };

   /** Approved, not merged, and older than `minAgeHours`. Pure; tested. */
   export function stalledApprovedMerges(
     mrs: ApprovedMr[],
     now: Date,
     minAgeHours: number,
   ): StalledMerge[];

   export function reportStalledMerges(
     stalled: StalledMerge[],
     out: (line: string) => void,
   ): number; // returns the number lines written
   ```

   `stalledApprovedMerges` counts only MRs carrying `kit::docs` or `kit::task`/`kit::epic` with
   `status::approved` or `status::deploy-approved` and a `detailed_merge_status` of `conflict`,
   `checking`, `blocked` or `pipeline`. Unit tests live beside it
   (`src/integration/approved-merge-latency.test.ts`): no labels → `[]`; approved 3h ago with
   `--min-age-hours 24` → `[]`; `conflict` at 168h → one entry with `reason: "conflict"`.

2. New CLI `scripts/report-stalled-merges.ts`, under `node --experimental-strip-types`, reading every
   open MR in the project through `src/gitlab/client.ts` and printing one line per stalled MR:
   `stalled !59 status::approved conflict 168h`. Exit code `0` when the list is empty, `1` when it is
   not, with a trailing `N approved merge request(s) with no merge step` line. A list of the MRs is
   worth a red job; the job never merges anything.

3. `.gitlab-ci.yml`, in `stage: maintenance` beside `cleanup-projects`:

   ```yaml
   stalled-merges:
     extends: .test_node
     stage: maintenance
     script:
       - node --experimental-strip-types scripts/report-stalled-merges.ts --min-age-hours 24
     rules:
       - if: $CI_PIPELINE_SOURCE == "schedule"
         when: always
   ```

   It is red by design when something slips. If the red nightly is not wanted, the same script can
   run with `allow_failure: true` and the report read on the dashboard — the point is that the count
   exists, not that it blocks.

4. `src/agents/documenter.ts:29`, append one sentence to the existing merge rule:

   > If you approved or refined a `kit::docs` MR but cannot merge it (conflicts, red pipeline, merge
   > blocked), leave one `mr_comment` naming the blocker and either resolve it by pushing the target
   > branch into the MR branch, or ask the human. Do not leave an approved MR with no note.

**Acceptance.** `stalledApprovedMerges` unit tests green; a local run of
`scripts/report-stalled-merges.ts` on `slopkit/agency` today prints at least `!53`, `!59` and `!65`
and exits `1`; the scheduled job exists on `main` and its trace names the same MRs; `npm run lint`,
`npm run check:types`, `npm test` green.

## 2. A stale `npmDepsHash` is named by a check, not by a 350-second image build

**Observation.** `layers/agency/default.nix:24` and `layers/operator-kit/default.nix:29` hardcode an
`npmDepsHash` that tracks `package-lock.json`. When the lockfile moves and the hash does not, the only
job that fails is the image build — the most expensive one in the pipeline.

**Evidence.**

- `76160`, `76174` (pipeline `15982`, ref `73c2a558`) and `76147` (pipeline `15978`, same ref):
  `error: nix build .#agents-agency-developer failed: … npmDepsHash is out of date`. `76147` took
  353s to reach the error; `76160`/ `76174` reached it in ~19s only because the derivation was cached
  from the first failure.
- `76156` / `76127` (pipelines `15988` on `3943e290`, `15983` on `fc26d17b`) are the same job green,
  because the branch repaired the hashes in a later commit (`fix(nix): refresh npmDepsHash for the
  new lockfile`).
- `flake-checks` (`.gitlab-ci.yml`, job body listing `agency-session-tools`,
  `agency-steward-layers`, `agency-operator-opencode`) runs three checks and none of them realizes a
  role image, so none of them can see a stale hash.
- The MR traces show `dry-run: build agency-developer against latest kit (no S3)` — the MR half of
  `publish-agents` is already the right idea; it is only unnamed and undifferentiated from `main`.

**Proposed change.**

1. `flake.nix`, one check beside `agency-operator-opencode` (`:292`), realizing the derivation that
   carries the hash:

   ```nix
   agency-layer-npm = pkgs.runCommand "check-agency-layer-npm"
     {
       # Realizing the role image is what evaluates layers/agency's buildNpmPackage
       # with its npmDepsHash; a stale hash fails the build here, by name.
       agency = self.packages.${system}.agents-agency-developer;
       operatorRoot = self.packages.${system}.agents-agency-operator-root;
     }
     ''
       set -euo pipefail
       test -d "$agency"
       test -d "$operatorRoot"
       touch "$out"
     '';
   ```

   Add it as the fourth entry in the `flake-checks` script's `'.#checks.x86_64-linux.…'` list.

2. `scripts/ci-publish-agents.sh`: keep the dry run, and make the line say which mode it is in and
   which commit produced it, so a trace is readable without the pipeline API:

   ```bash
   echo "publish-agents ref=${CI_COMMIT_REF_NAME:-?} sha=${CI_COMMIT_SHA:-?} mode=${DRY:+dry-run}${DRY:-publish}"
   ```

   placed just after the `DRY=` assignment. No new behaviour, no new variable, nothing to configure.

**Acceptance.** On a branch that bumps `package-lock.json` without updating either `npmDepsHash`,
`flake-checks` fails naming `agency-layer-npm`; on `main` today it is green; `publish-agents` traces
begin with a line containing `publish-agents ref=` and then `mode=dry-run` or `mode=publish`.

## 3. A "this agent already had its turn" check must not accept a session that never ran

**Observation.** Step `[8]` of the live workflow test accepts a Rig session as proof that the
scaffolder acted. A session created and never prompted, or one whose first prompt was lost, satisfies
it.

**Evidence.** `tests/workflow.integration.ts:328-341` (`agentDidWork`) returns true on a kit-`*` note
**or** a session existing; `waitForAgent` (`:343-381`) only re-kicks the label dispatch, never checks
whether the session produced anything. The previous main's `76102` and `76162` both end at `[8]`
after 900s, on a product gap that `!69` has not shipped yet — so this item is filed as prevention, not
as the explanation for those two reds.

**Proposed change.** In `tests/workflow.integration.ts`, extend `agentDidWork` so the session branch
requires evidence of a turn:

```ts
// Existing: kit-* note → true.
// Session branch: require a non-zero transcript count for this session
// (the same reader the relay's silent-wake detector uses, via the
// RIG_RUNTIME_* env the job already has), otherwise return false and let
// waitForAgent re-kick.
const worked = await sessionHasTurns(name);
```

`sessionHasTurns` uses `GET /v1/sessions/by-name/<name>` plus the durable Flue stream when
`FLUE_DATABASE_URL` is set, and returns `true` with a logged warning when neither is available — a
test must not go red because the evidence source is missing. Unit-test the decision function in
`src/integration/agent-work.test.ts` (session present + zero turns → `false`; note present → `true`;
no evidence source → `true` with a warning).

**Acceptance.** A session created for the split role with no transcript no longer stops the `[8]`
wait; the log shows `re-kicking label dispatch` at least once before the timeout when the session is
idle; the whole test still passes on the next green `main`.

## Research

- An orchestrator that only sees "the request was accepted" cannot tell a completed step from a
  dropped one; keep the work item's own state, not the actor's liveness
  ([Multi-Agent Orchestration Patterns](https://www.glukhov.org/ai-systems/architecture/multi-agent-orchestration-patterns/)).
- Agent PRs move the conflict problem to merge time; the standard remedy is to detect the conflicting
  branch early and rebase/merge deliberately, not to retry the merge
  ([Worktrees for parallel agents](https://www.augmentcode.com/guides/git-worktrees-parallel-ai-agent-execution),
  [What 33,596 PRs say about agent merge conflicts](https://codex.danielvaughan.com/2026/07/28/agent-pr-merge-conflicts-concurrent-coding-agents-codex-cli-worktree-isolation-coordination-defence/)).
- Automation that gates on pipeline and conflict state must distinguish "waiting" from "blocked" and
  surface the reason — GitLab's own `detailed_merge_status` exists for that distinction
  ([Why can't I merge my GitLab merge request?](https://mergebell.app/blog/why-cant-i-merge-gitlab-merge-request/),
  [Auto-merge explained](https://mergebell.app/blog/gitlab-auto-merge-merge-when-pipeline-succeeds/)).
- Agent evaluation needs deterministic assertions on *effects*, and an assertion that a supply-chain
  action happened is only usable when the trace names its source
  ([Agentic AI testing guide 2026](https://qaskills.sh/blog/agentic-ai-testing-guide-2026),
  [Agentic coding practices](https://agentic-coding.github.io/)).
- Sub-agents and CI stages should be given ids and asynchronous follow-up rather than a bare
  acceptance check; a hop budget belongs in the orchestrator
  ([Multi-Agent Orchestration Patterns](https://www.glukhov.org/ai-systems/architecture/multi-agent-orchestration-patterns/)).

## Delivery shape

- **Size:** small — one module plus one script plus a CI job, one `flake.nix` check, one test helper.
  No relay change, no ACL change, no role added, no secret value.
- **Shape:** one `kit::task` when this MR merges. The items touch disjoint files
  (`src/integration/approved-merge-latency.ts` + `scripts/report-stalled-merges.ts` +
  `.gitlab-ci.yml` maintenance job, `flake.nix` + `scripts/ci-publish-agents.sh`,
  `tests/workflow.integration.ts`) and none is worth its own MR round.
- **Rationale:** each item is a check that turns an existing silent condition into a named line. The
  product work stays with `!68`/the `durable-split-intents` epic and with `!69`. Item 3 is the
  weakest and can be dropped without affecting 1 and 2.

## Open questions for the human

- Should the stalled-merge job be red, or informational? A red nightly on a docs lane that has been
  neglected for a week will be red today and every day until the nine stale MRs are dealt with.
- `!59`'s content is already on `main` from another commit. Should that MR be closed as obsolete, or
  is there a reason to keep its exact wording?
- `!73` is a lint-toolchain migration in flight with no `kit::` label and a red `publish-agents`, so no
  agent lane owns it. Should it be labelled and given to a reviewer, or is it human work?
- Built on the 2026-10-20 findings, which `!69` owns: does its item 1 (a presence guard before
  deploy) cover `deploy_review` as well as `deploy`? `!65` has been stuck on `deploy_review` for six
  days, which makes that the difference between one stuck MR and none.
