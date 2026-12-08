# Research: a branch with no common ancestor

Read on 2026-12-08 against the primary sources that own each claim. Quotes are copied from the
page, not paraphrased, and the command output beside them was produced in this checkout.

## 1. GitLab names the merge base, and says null when there is none

[GitLab Merge requests API](https://docs.gitlab.com/api/merge_requests/), `diff_refs`:

> `diff_refs[]` object — Object with references of the base, head, and start SHAs for this merge
> request. Corresponds to the latest diff version of the merge request. Empty when the merge request
> is created, and populates asynchronously.
>
> `diff_refs.base_sha` string — SHA of the merge base commit where the source and target branches
> diverged.
>
> `diff_refs.start_sha` string — SHA of the target branch commit. The starting point for the diff.
> Usually the same as `base_sha`.

and for the field the fleet already reads:

> `has_conflicts` boolean — If true, the merge request has conflicts and cannot merge. Dependent on
> the merge_status property. Returns false unless merge_status is cannot_be_merged.

Two consequences for the design:

- `has_conflicts` cannot separate a two-line clash from a branch that has no history in common with
  its target; both answer `true`. `diff_refs.base_sha` is the only field that separates them.
- A freshly created merge request also has an empty `diff_refs`, so a null `base_sha` alone does not
  mean "no common ancestor". The shape that does is populated `head_sha` and `start_sha` with a null
  `base_sha` — `!272` answers exactly that, on a merge request open for six days:

```json
{ "base_sha": null,
  "head_sha": "f057840353feed77904260bc658c37b32deefb2c",
  "start_sha": "01e1ccff8283bb0bec54e3f3d823758411955d70" }
```

`changes_count` for that merge request is `"333+"`, the whole repository, which is what GitLab shows
when the diff is taken against the empty tree rather than against a base.

The API also documents `with_merge_status_recheck`, which the client already sends on the listing:
"If true, this projection requests (but does not guarantee) an asynchronous recalculation of the
merge_status field." It is a request, not a guarantee — the client's own comment says the same, which
is why the field is read once per merge request at merge time and is not re-derived from a listing.

## 2. Git refuses the merge the fleet was trying to describe

[git-merge](https://git-scm.com/docs/git-merge), `--allow-unrelated-histories`:

> By default, git merge command refuses to merge histories that do not share a common ancestor. This
> option can be used to override this safety when merging histories of two projects that started
> their lives independently. As that is a very rare occasion, no configuration variable to enable
> this by default exists or will be added.

This is the state behind `!272`: `git merge-base origin/main <branch>` finds no base, and a plain
`git merge` would refuse rather than produce conflict markers. A "resolve the conflict" instruction
is therefore not even executable; only a replay of the branch's own commits can move it forward.

## 3. Replay is a documented, bounded operation

[git-rebase](https://git-scm.com/docs/git-rebase), `TRANSPLANTING A TOPIC BRANCH WITH --ONTO`:

> Here is how you would transplant a topic branch based on one branch to another, to pretend that you
> forked the topic branch from the latter branch, using rebase --onto. … We can get this using the
> following command: `git rebase --onto master next topic`

and its failure mode, which is what the escalation has to report:

> If there is a merge conflict during this process, git rebase will stop at the first problematic
> commit and leave conflict markers. … Stop the git rebase and return your branch to its original
> state with `git rebase --abort`.

## 4. Which commits are the branch's own, when there is no base to ask

[git-cherry](https://git-scm.com/docs/git-cherry):

> Determine whether there are commits in `<head> .. <upstream>` that are equivalent to those in the
> range `<limit> .. <head>`. The equivalence test is based on the diff, after removing whitespace and
> line numbers. `git-cherry` therefore detects when commits have been "copied" by means of
> `git-cherry-pick`, `git-am` or `git-rebase`. Outputs the SHA1 of every commit in `<limit> .. <head>`,
> prefixed with `-` for commits that have an equivalent in `<upstream>`, and `+` for commits that do
> not.

Run against `!272` in this checkout, after `git fetch --unshallow`:

```text
$ git cherry origin/main mr272 | grep -c '^+'
4
$ git cherry origin/main mr272 | grep -c '^-'
1234
```

Four commits are the branch's own; 1234 already have an equivalent on `main` by patch id. That
number is the size of the repair, and it is available without a merge base.

## 5. A rewrite of a published branch needs a lease

[git-push](https://git-scm.com/docs/git-push), `--force-with-lease`:

> Usually, git push refuses to update a remote ref that is not an ancestor of the local ref used to
> overwrite it. This option overrides this restriction if the current value of the remote ref is the
> expected value. git push fails otherwise. Imagine that you have to rebase what you have already
> published. You will have to bypass the "must fast-forward" rule in order to replace the history you
> originally published with the rebased history.

The repair replays history, so it is a forced update of a published ref, and the lease is what keeps
it from overwriting a push it did not read. The page's own remedy for a stale lease is to re-read the
remote and rebuild the base, which is the behaviour the design asks for: re-read, then either replay
again or escalate.

## 6. What was measured today, for the record

```text
$ git merge-base origin/main mr272 ; echo $?     # 1, no output: no common ancestor
$ git rev-list --max-parents=0 --all
59eff8518b58f2f1a81c9101ddf7a25c14c3ab91  2026-03-15 14:10:34 +0100
e4d903bd32314a9303c278d70412dc53d6b9f9b4  2026-03-15 14:10:34 +0100
$ git diff --stat 59eff85 e4d903b                # empty: same tree 72291b1
```

One root is signed, one is not; the trees are identical. `main` descends from `e4d903b` since
`2026-12-06T13:33Z` (`01e1ccf chore: license under EUPL-1.2`). A trial replay of the four `+`
commits onto `origin/main` in a scratch worktree:

```text
ok ff5501b4   plan: steward-dispatch-watches-its-run
ok 165038c6   plan: link steward-dispatch-watches-its-run to !272
ok 1d3af936   plan: deepen steward-dispatch-watches-its-run
CONFLICT f0578403   steward: Follow the dispatched run and prompt it once when it stops
UU scripts/assert-steward-page.ts
UU src/cli/steward-daily.ts
```

Three of four commits apply clean; the fourth stops on two paths, both of which `main` rewrote in the
meantime. That is the shape the escalation must name: not "needs a person", but which two files.

## Sources

- <https://docs.gitlab.com/api/merge_requests/>
- <https://git-scm.com/docs/git-merge>
- <https://git-scm.com/docs/git-rebase>
- <https://git-scm.com/docs/git-cherry>
- <https://git-scm.com/docs/git-push>
