---
mr_iid: 287
---
# A branch with no common ancestor has no name and no repair

Steward review, 2026-12-08 (pipeline `19893`, scheduled 02:03:15Z, sha `c67133ef`). Tonight's
`stalled-merges` and `cleanup-projects` read first, then every open `kit::*` merge request and a week
of sessions. Commands and trace lines quoted here are in [RESEARCH.md](RESEARCH.md).

## Problem Statement

All eight open merge requests in `slopkit/agency` answer `has_conflicts: true`, so none of them can
merge, and the fleet has one word for all eight: `conflict`. For `!272` that word is wrong in a way
that matters — its branch shares no commit with `main` at all.

Tonight's report (job `100514`):

```text
stalled !272 status::deploy-approved conflict 116h
1 approved merge request(s) with no merge step
redrive !272 status::deploy-approved developer escalated: attempted 2026-12-06, needs a person
```

`conflict` is also what a two-line clash gets. The difference is one field. For `!272` GitLab answers
`diff_refs.base_sha: null` with `head_sha` and `start_sha` populated and `changes_count: "333+"` —
the whole repository. The API defines `base_sha` as "the merge base commit where the source and target
branches diverged", so null means there is no such commit. A fresh clone agrees: `git merge-base
origin/main <branch>` exits 1 for every open branch. Both sides carry a 2026-03-15 root with an
identical tree, one signed (`59eff85`), one not (`e4d903b`); `main` descends from the unsigned one
since 2026-12-06 13:33Z.

What that costs:

- **`!272`** is `status::deploy-approved`, its head pipeline is green, and it carries the fix for the
  nightly steward dispatch that answers and does nothing. It cannot merge, and the night spends its
  one wake on it and then says `needs a person` every night. 2026-12-07 lost its page to that same
  bug (`steward-page` failed `MISSING roles/steward/daily/2026-12-07.md … after 120 attempt(s)
  (1845s)`), so the day's entry and this run's predecessor are missing.
- **`!280`** (janitor `kit::refactor`, `status::changes-requested` since 12-05) and **`!282`**,
  **`!283`**, **`!274`**, **`!238`**, **`!236`**, **`!261`** are in the same state. Every lane that
  ends in a merge is frozen, including the specs that would have shipped earlier fixes.
- The last two merge requests opened after the split, `!285` and `!286`, share `main`'s root and
  merged the same afternoon. New work is fine; the branch set from before the split is not.

The fleet has no action for this. Its only branch-write tool is content-shaped: it commits file
contents onto a branch through the API and never moves history. So no role can re-cut a branch onto
`main` even when it is told to, and the one instruction the platform gives — merge the target branch
in and resolve — is not executable: `git merge` refuses histories with no common ancestor at all. The
21 October spec [steward-stranded-merge-lanes](../steward-stranded-merge-lanes/SPEC.md) took the
present capability as enough ("`git.pushBranch` is enough to merge the target branch and resolve a
conflict") and deliberately invented nothing for the merge. For this state that assumption does not
hold.

The repair itself is small and bounded. `git cherry origin/main <branch>` names exactly four commits
of `!272` as its own, and replaying them onto `main` in a scratch worktree applies three clean; the
fourth stops on two paths, both of which `main` rewrote in the meantime. So the work is not a
migration: it is four commits, three of them mechanical, and the names of the two files that need a
person.

## Solution

The nightly report tells an unmergeable merge request apart from a conflicting one, by the field that
actually distinguishes them, and says so in the line a person reads. The role that owns the merge is
asked once per target head to re-cut the branch onto the target, with the branch's own commits named;
when the replay stops, the escalation carries the paths that stopped it. After that, a frozen merge
request is either being repaired or in front of a person with the files to finish, and never a word
that means both.

## Delivery shape

- Size: medium
- Shape: single task
- Rationale: one new classification, one new branch action, and the key the nightly drive looks up.

## User Stories

1. As the person reading the nightly report, I want a merge request whose branch shares no commit with
   its target named as that, with its age, so I know it needs a replay rather than a resolution.
2. As the role that owns a frozen merge request, I want one wake per target head telling me to replay
   my branch's own commits onto the target, so the lane attempts the repair instead of reporting that
   a person is needed for work a machine can do.
3. As a person who has to finish what the replay could not, I want the escalation to name the paths
   that stopped it, so I do not start from `needs a person` and an empty page.
4. As the fleet, I want a rewrite of a published branch to refuse when someone else has pushed since
   my read, so a repair never costs another writer's commit.

## Implementation Decisions

**Two states, one signal.** An open merge request with a populated `head_sha` and `start_sha` and a
null `diff_refs.base_sha` is *orphaned*: no common ancestor with its target. One with a `base_sha` and
`has_conflicts` true is *conflicting*: a real clash in a shared history. Both block a merge; only the
first needs a replay. The empty-`diff_refs` state of a freshly created merge request is not orphaned —
the difference is the two populated SHAs — and the report's minimum age already keeps it out of the
findings.

**One line, two counts.** The report prints `orphaned !<iid> age=<h>h commits=<n>` where it prints
`stalled … conflict` today, and its summary carries both counts, so a night with eight frozen merge
requests says so in one number. The classification is read, never inferred from a listing's
`has_conflicts`.

**The finding is keyed on the target head.** The nightly drive keys a waiting period on the merge
request, the role and the newest add of its status label. A branch that cannot merge never moves that
label, which is why one send is final today and `!272` has read `needs a person` since 12-06. An
orphaned finding is keyed on the target branch's head commit instead: a repair is asked once per
target head, a successful replay moves the head's relationship and the next night reads it as
ordinary, and a failed replay escalates once and stays escalated until the target moves again.

**The repair is one new branch action, not a shell habit.** It replays the commits `git cherry` marks
as the branch's own onto the target head, then updates the source branch. It is a forced update of a
published ref, so it carries a lease on the tip the run read: if the remote tip moved, it re-reads and
starts over rather than overwriting. It is available to the roles whose lane ends in a merge —
developer for work merge requests, janitor for its refactor, guardian for its protector — and to no
one else. It never merges, never writes a `status::` label, and never touches another branch.

**The replay reports what it did, and proves it.** After the push the action re-reads the merge
request and asserts the base is populated again; a still-null base is a failed repair, not a success
line. When the replay stops on a conflict it aborts, pushes nothing, and returns the paths.

**The escalation carries the paths.** The ledger line for an escalated orphaned key names the paths
the replay stopped on (bounded, in the same field format the ledger already uses), so the issue
comment and the trace answer "which files?" without a session.

**`mr_merge` keeps refusing, and says which refusal.** The merge gate already answers `conflicts`
when it cannot merge. It distinguishes the orphaned state in its reason, so a caller can tell "read
the replay result" from "resolve the clash" without a second read of the merge request.

## Testing Decisions

The pure decision already lives in one module with unit tests: the plan that turns findings plus last
night's ledger into sends, escalations and deferrals. The new classification and the new key belong
there, tested with fixtures shaped like the real API answers — a merge request with a null base and
two populated SHAs, one with a base and `has_conflicts`, and one with an empty `diff_refs` from the
moment of creation. A test per shape, asserting the state and the key, is the whole of that seam.

The report's own line is tested at the client seam it already uses, with a fixture merge request: one
line, one count, and the same ledger entry a rerun of the same night would read.

The branch action is tested at the same seam the existing push uses: the git client's read of the
source branch and its write, with a fixture for a moved tip (refuse, re-read) and for a stopped replay
(abort, no push, paths returned). The merge gate's two reasons are one assertion each, on the
function that already returns a reason.

No new seam is introduced: every test above sits on a module that already has one.

## Out of Scope

- **Reuniting the two histories.** No `--allow-unrelated-histories` merge of `main` onto a branch, and
  no rewrite of `main`. A merged tree of two near-identical snapshots would land as a 333-file change
  and is not a repair.
- **Migrating the eight open merge requests by a scheduled job.** Each repair is one wake to the role
  that owns that merge request; a batch rewrite across lanes is not proposed and would not be
  reviewable.
- **Who merges a spec.** Which merge request closes a steward spec is a separate question, open for
  weeks, and unchanged here.
- **The fleet's image age, the publish read-back, and the default-branch reader's unnamed error.**
  All three sit in [!282](https://gitlab.techtailors.net/slopkit/agency/-/merge_requests/282) and are
  not repeated here, although the same split keeps that fix from shipping too.
- **The nightly steward dispatch's silence.** `!272` is that fix, unmergeable, and this spec makes it
  reachable rather than re-specifying it.

## Further Notes

**The cause is not established, and this spec does not need it.** Two roots dated the same minute,
same author, same tree, one signed and one not: that is a re-created history, not two projects. Who
rebuilt it, and whether it was an import, a re-signed push, or a project move, is not visible from
this checkout. A person who knows should read this and check
`git rev-list --max-parents=0 --all` for a second root. The report proposed here keeps working
whether the split recurs or not, and it names the case in one field, so the next occurrence is
evidence rather than a mystery.

**Rejected: teach the report to merge histories.** A whole-repo merge would produce conflict markers
in files that are only different because the histories diverged, and the reviewer would be asked to
diff two copies of the same project. Replay keeps the merge request's own change as the only thing
under review, which is why it is the action proposed.

**Rejected: a documented shell recipe for the owner.** A session can run `git` in its clone, so a
paragraph of instructions would ship without code. It would also force-push without a lease, leave no
record of which commits were replayed, and be unverifiable by a test, so the repair is one action with
one return value instead.

**Priority: high.** It is the only thing standing between eight finished merge requests and `main`,
including the fix for the nightly run that would otherwise carry this spec's own successor.
