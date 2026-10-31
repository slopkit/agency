---
title: Name approved merges nothing finishes, and the checks that hide it
status: "status::draft"
kind: task
spec: steward-stranded-merge-lanes
source_mr_iid: 75
split_from_mr_iid: 75
mr_iid: 78
---
**What to build:** Three named checks that turn a silent condition into one line. A stalled approved merge lands in one tracked issue that mentions the project members. A stale `npmDepsHash` fails `flake-checks` by name instead of a 350-second image build. The workflow test stops accepting a session that never acted as work.

**Blocked by:** None. Can start immediately.

**Source:** `.slopkit/specs/steward-stranded-merge-lanes/SPEC.md` (MR `!75`), items 1–3.

## Delivery shape

- Size: small
- Shape: single task
- Rationale: three disjoint checks, none worth its own MR round; one coherent ship.

## Why one task and not an epic

The three items touch disjoint files and share one theme: make a silent failure visible. The spec's delivery shape says one `kit::task`. The root causes behind the stranded lanes stay with the `durable-split-intents` epic and the `!69`-era work, not here. Nothing in this task merges an MR, widens an ACL, or adds a role. Item 1's job gets issue-write through the group access token `steward-review` already uses, so no new credential.

## Where the spec was written from, and what has moved

The spec reads `main` at `7e3b0817`. Three things differ from it, and all three change the work.

**Item 1 ships as an issue, not a red nightly job.** The review note on this MR asked for a daily run that opens an issue, mentions every member, and keeps repeated failures in that same issue as new comments. The report and the rules it applies are unchanged. The channel moves from a pipeline trace nobody reads to an issue people watch, and the job stays green so a stalled docs lane cannot permanently redden `main`.

**The test in item 3 never had the session branch.** `agentDidWork` (`tests/workflow.integration.ts:328-341`) returns true on a kit-`*` note or a kit-role commit. The Rig lookup is a different function: `recordRigSessionIfConfigured` (`:456-488`) runs after `waitForAgent` returns and only writes a `Rig session … exists` line into the report. So "a session satisfies the wait" is not true of the code. The real hazard is narrower. The report claims a session exists as if that were the work.

**The client cannot read or write what item 1 needs.** `GitLabMr` (`src/gitlab/client.ts:6-23`) has no approval or detail fields, no method lists open MRs, and the only issue method is `updateIssue` (`:302-318`). Creating an issue, commenting, and reopening all need new client methods. Those are named below instead of assumed.

## Scope

### 1. Stalled merges reported into one issue that mentions the members

From the review note on this MR: a daily scheduler that opens an issue, mentions every member in it, and keeps repeated failures in that same issue as new comments. That replaces the red nightly job as the delivery, and it fits better anyway. Nobody reads a maintenance trace; an issue is where a person already looks. It also means the report can be loud every night without one more permanently red pipeline.

Two parts: what the report finds, and where it goes.

**What it finds.** New `src/integration/approved-merge-latency.ts`, pure, no network, tests beside it in `approved-merge-latency.test.ts`:

```ts
export type ApprovedMr = {
  iid: number;
  labels: string[];
  detailedMergeStatus: string | null;
  hasConflicts: boolean;
  /** When the MR reached its current approval status; null when unknown. */
  approvedAt: string | null;
};

export type StalledMerge = {
  iid: number;
  statusLabel: string;
  reason: "conflict" | "checking" | "blocked" | "pipeline";
  ageHours: number;
};

export function stalledApprovedMerges(
  mrs: ApprovedMr[],
  now: Date,
  minAgeHours: number,
): StalledMerge[];

export function reportStalledMerges(
  stalled: StalledMerge[],
  out: (line: string) => void,
): number; // lines written
```

The rules, each one an assertion in the tests:

- **Labels.** The MR needs a work label (`kit::docs`, `kit::task`, `kit::epic`, `kit::spec`, `kit::protector`) and an approval status (`status::approved` or `status::deploy-approved`). An MR with a status label and no work label is skipped.
- **Reason.** `detailedMergeStatus` must be `conflict`, `checking`, `blocked` or `pipeline`. Everything else is skipped, including `mergeable`, `not_approved`, `draft`, a green `ci_must_pass`, and null.
- **Conflicts win.** `hasConflicts: true` forces `reason: "conflict"` whatever `detailedMergeStatus` reports. A conflict is why the merge cannot run, and the status string is not always where that shows up.
- **Age.** `ageHours` is `(now - approvedAt) / 3600`, rounded down. A null `approvedAt` is counted with `ageHours: 0`, because a status label with no recorded transition is the stranded case rather than an exempt one. Say that in the doc comment. If review disagrees, the fix is one early return.
- **Output.** One line per stall, ``stalled !${iid} ${statusLabel} ${reason} ${ageHours}h``, then a trailing `${n} approved merge request(s) with no merge step`. `reportStalledMerges` returns the line count and does not exit.
- Oldest first, so a month-old `!59` is the first line of the issue body.

**Where it goes.** New `src/integration/stalled-merge-issue.ts`, also pure and tested. It decides, from the tracked issue's current state and tonight's list, which of five things happens. Nothing in it talks to GitLab.

```ts
export type TrackedIssue = {
  iid: number;
  state: "opened" | "closed";
  /** MR iids named in the tracked issue's newest nightly comment or body. */
  tracked: number[];
};

export type IssueAction =
  | { kind: "create"; body: string }
  | { kind: "comment"; iid: number; body: string }
  | { kind: "reopen"; iid: number; body: string }
  | { kind: "close"; iid: number; body: string }
  | { kind: "none" };

export function planStalledMergeIssue(input: {
  issue: TrackedIssue | null;
  stalled: StalledMerge[];
  now: Date;
}): IssueAction;
```

- **No tracked issue and nothing stalled:** `none`. Do not open an empty issue.
- **No tracked issue, something stalled:** `create`, body built by `formatStalledMergeIssue` (title `Stalled approved merges`, one line per MR with link, reason and age, then the mention line, then a fixed line saying this issue is reused for every nightly run).
- **Tracked issue open with stalls:** `comment` naming only the MRs whose iid, reason or status label changed since `tracked`. An unchanged night writes nothing, so a stuck week is one comment per change instead of seven identical ones.
- **Tracked issue open, nothing stalled:** `close` with a one-line comment.
- **Tracked issue closed, something stalled:** `reopen` with the same body a `create` would write, so there is never a second issue.

**Reading `tracked`.** The body and comments this job writes carry a machine-readable last line, `<!-- tracked: 53,59,65 -->`. `parseTrackedIids` reads the newest such line from the issue's body or notes; no line means an empty set, which makes the next run comment. Keep that HTML comment in `formatStalledMergeIssue` so the parser and the formatter cannot drift, and test them as a pair.

**Mentions.** Resolve from live membership, not a hardcoded list: `GET /projects/:id/members/all` for the project, usernames joined as `@a @b @c`. Filter the `kit-*` agent identities out with the existing `isKitAgentUsername` (`src/agents/identities.ts:264`), because mentioning agents on an issue wakes nothing and clutters the thread. A test asserts the filter. If the member call fails, post without mentions and log a warning rather than losing the report.

`issues_events` is on for every project webhook (`src/gitlab/client.ts:55`), so check one thing before shipping: the relay maps issue events and issue notes to `kit:sync-webhook` only (`relay/server.ts:192-229`) and never to an agent session. That holds today, so the comment loop cannot wake an agent. If it ever changes, this job must comment as a bot username (`isBotUsername`) or it will feed itself.

**GitLab client additions.** `createIssue`, `createIssueNote` and `reopenIssue` beside the existing `updateIssue` (`client.ts:302-318`); `listOpenMergeRequests()` paginated over `GET /merge_requests?state=opened&per_page=100` following `x-next-page`; and optional `detailed_merge_status` and `has_conflicts` on `GitLabMr`. `listOpenMergeRequests` mirrors `findMergedMrByCommit` (`:344-374`), which already lists MRs.

**Finding the tracked issue.** Search open and closed issues for the title `Stalled approved merges` (`GET /issues?search=…&state=all`), newest first, and use its iid. No state file, no new label.

**`approvedAt`** comes from `listLabelEvents` (`client.ts:85-116`): the latest `add` event for the approval status label, as ISO. One call per label candidate, and the script filters before asking. If the call fails, log it and treat the value as null so the run still reports the MR.

**New `scripts/report-stalled-merges.ts`**, run under `node --experimental-strip-types`, shaped like `scripts/cleanup-projects.ts`. Flags: `--min-age-hours <n>` defaulting to `24`, `--project <path>` defaulting to `GITLAB_PROJECT` or the CI project, and `--dry-run` to print the planned action and body without writing. It prints the action taken and exits `0` when GitLab accepted it, `1` on a GitLab error. A stall is not a job failure any more, because the issue is the channel.

**One sentence on the documenter.** `src/agents/documenter.ts:29`, appended to the merge rule: "If you cannot merge an approved MR (conflicts, red pipeline, merge blocked), leave one `mr_comment` naming the blocker and either resolve it by pushing the target branch into the MR branch, or ask the human. Do not leave an approved MR with no note."

### 2. Stale `npmDepsHash` named by a check

One check in `flake.nix` beside `agency-operator-opencode` (`:292`). It must realize the derivations that evaluate `buildNpmPackage` against the hash: `agents-agency-developer` composes `layers/agency`, and `agents-agency-operator-root` composes `layers/operator-kit`. One check covers both hashes, which is why the spec names it `agency-layer-npm`.

```nix
agency-layer-npm = pkgs.runCommand "check-agency-layer-npm" {
  developer = self.packages.${system}.agents-agency-developer;
  operatorRoot = self.packages.${system}.agents-agency-operator-root;
} ''
  set -euo pipefail
  test -d "$developer"
  test -d "$operatorRoot"
  echo "ok: layers/agency + layers/operator-kit npmDepsHash match package-lock.json"
  touch "$out"
'';
```

Follow the sibling check's `assert` and echo style (`:305-316`) so a failure names the check. Then add `'.#checks.x86_64-linux.agency-layer-npm'` as the fourth entry in the `flake-checks` script list (`.gitlab-ci.yml:131-135`).

The existing `changes: &flake_check_paths` rule matches `flake.nix` and `layers/**` but not `package-lock.json`, so a lockfile-only MR would skip the check that exists for it. Add `package-lock.json` to that list.

In `scripts/ci-publish-agents.sh`, one line right after `DRY=` (`:12`):

```bash
echo "publish-agents ref=${CI_COMMIT_REF_NAME:-?} sha=${CI_COMMIT_SHA:-?} mode=$([[ -n "$DRY" ]] && echo dry-run || echo publish)"
```

No new variable and no behaviour change. The existing `dry-run:` line (`:30`) stays. The new line prints in both modes so the first line of a trace says which one it is.

### 3. A session that never ran is not work

Item 3's intent holds but its described mechanism does not exist, so it is rescoped to the two places that can mislead today. The spec's promise is kept: missing evidence never turns a test red.

**The wait.** `agentDidWork` stays the pass/fail probe, because a note or a kit-role commit is real evidence and around fifteen agents of history already pass with it. The session becomes a fallback used only when neither exists. If `RIG_RUNTIME_URL` and `RIG_RUNTIME_TOKEN` are set and the session exists, it needs at least one turn, otherwise `agentDidWork` returns `false` and the existing `onTick` (`:362-373`) re-kicks the label dispatch. With no runtime configured, behaviour is unchanged.

**The report.** `recordRigSessionIfConfigured` (`:456-488`) passes its check whenever `by-name` answers. Rename that assertion to what it measures (`Rig session … answered by-name`) and add a second, `Rig session … has turns`, from the same turn reader. Then the report cannot be read as "the agent worked".

**`sessionHasTurns(name)`** goes in a new `src/integration/agent-work.ts` so it is unit-testable, not into the test file. It asks `GET /v1/sessions/by-name/<name>` for existence, then reads the durable Flue stream when `FLUE_DATABASE_URL` is set. The relay's silent-wake reader is `countTextDeltas` (`src/tools/core/session-transcripts.ts:180-196`) over `flue_conversation_stream_batches`, and it needs a conversation id. Reuse that module rather than writing a second SQL query. When neither source answers, return `true` and log `no evidence source for <name>; treating as worked`.

Keep the decision pure and the I/O thin: `didWork({ note, commit, session })`. Tests in `src/integration/agent-work.test.ts`: note gives `true`, commit gives `true`, session with zero turns gives `false`, session with turns gives `true`, absent session gives `false`, no evidence source gives `true`. Vitest picks the file up through `npm test`, so no CI edit. The SQL path only runs in the integration job; note that in its doc comment instead of faking Postgres in a unit test.

This item is droppable. If review or the first live run makes it look risky, ship 1 and 2 and say so in the MR.

## Execution order

1. Item 2 first. It is the smallest, needs no network, and verifies in `flake-checks` on this MR. The new check realizes two role images on the agentix runner, so expect it to run slower than the three existing checks. Report the timing in the MR rather than dropping the check.
2. Item 1 next, in this order: `approved-merge-latency.ts` and `stalled-merge-issue.ts` with tests, client methods, script, CI job, prompt sentence. Run the script with `--dry-run` against `slopkit/agency` before it ever runs on a schedule, and paste that output in the MR.
3. Item 3 last, once 1 and 2 are green.

## Questions for the user (please answer on this MR)

I took the review note as the answer for item 1: issue instead of red job. Three questions are left, none of them blocking.

1. **Where does the issue live, and do mentions include agents too?** Default in this plan: the issue is opened in the project the report runs in (`slopkit/agency`), and mentions cover human project members only, with `kit-*` identities filtered out. If you want the issue in the group or want the agent identities mentioned too, say so now; both are small changes to one function.
2. **Count MRs with no recorded approval event?** Default is yes, listed at age 0. The alternative skips them until an approval is on record, and then `!53`, which nobody approved, stays invisible. That is the case the spec is about.
3. **Keep or drop item 3?** Rescoped as described it is a small, true check. If you want the thinnest possible MR, drop it and leave the test's honesty to `durable-split-intents`.

Carried over and still unanswered, but not blocking: `package-lock.json` added to the `flake-checks` `changes:` list (defaulting to yes).

## Acceptance

- `stalledApprovedMerges`, `planStalledMergeIssue` and `formatStalledMergeIssue`/`parseTrackedIids` unit tests green, with an assertion per rule above. `didWork` unit tests green if item 3 ships.
- A `--dry-run` run of `scripts/report-stalled-merges.ts` on `slopkit/agency` lists at least `!53`, `!59`, `!65` and plans `create`; the dry-run output is pasted in the MR.
- After merge, the first scheduled run opens `Stalled approved merges` with a mention line, and a second run on an unchanged night writes no comment while a third with a newly stalled MR comments only that MR.
- On a branch that bumps `package-lock.json` without updating either `npmDepsHash`, `flake-checks` fails naming `agency-layer-npm`. On `main` at merge time it is green.
- `publish-agents` traces begin with `publish-agents ref=… sha=… mode=dry-run` on an MR and `mode=publish` on `main`.
- `npm run lint`, `npm run check:types`, `npm test` green.
- The MR note records the issue project, the mention scope, and whether item 3 shipped.
