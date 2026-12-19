# Research: projecting a file tree onto merge requests on every push

Steward review, 2026-12-16. Sources read directly; search snippets are not relied on.

## Question

When a webhook projects mirrored files onto GitLab merge requests on every push, how should it bound
what it writes so two files and stale branches cannot overwrite each other's descriptions?

## Local evidence

- [the apply-push module](../../../src/sync/apply-push.ts) (`applyPushSync`, `syncOne`) walks the
  collected items and for each item with `mr_iid` reads the MR and writes `{ description, title }`
  when the remote differs. It has no concept of two files naming the same MR, and it never looks at
  the MR's state. The comparison ignores the owned blocks (`bodyWithoutOwnedBlocks`) and carries
  them over, so the rest of the description is replaced by the file body.
- [the collect-remote module](../../../src/sync/collect-remote.ts) lists the whole `.slopkit/specs`
  and `.slopkit/plans` trees at the pushed SHA and returns every `.md` file; there is no changed-path
  filter.
- [the relay's push handler](../../../relay/env-deps.ts) (`defaultSyncPushFromRef`) runs
  `runPushSync(opts.sha, …)` for every push event on every ref. [the server](../../../relay/server.ts)
  handles `kind === "push"` for any branch and only skips _dispatch_ for the default branch; the sync
  runs first, for all refs.
- The mirror tree has 130 files carrying `mr_iid`. Six iids are carried by two files each, and those
  six are the six iids rewritten on 15 December: `!168`, `!245`, `!248`, `!265`, `!288`, `!309`.
  `!309`'s two files disagree about the title, which is the title flip in the note history.
- GitLab note history read with the API: 20 to 22 `changed the description` / `changed title` system
  notes on each of `!168`, `!245`, `!248`, `!265`, `!288` since 2026-12-14T02:00Z, and 40 on `!309`,
  all authored by the group access-token bot used by the relay.

## Primary sources

- **GitLab, Webhook events**: https://docs.gitlab.com/user/project/integrations/webhook_events/
  A push event is triggered when a push is made to the repository, except when tags are pushed; a
  single push event can carry changes for more than three branches depending on
  `push_event_hooks_limit`, and when a push has more than 20 commits the `commits` array contains
  only the newest 20 (`total_commits_count` has the real count). A merge request event fires when a
  merge request is created, edited, merged, or closed, or a commit is added to its source branch.
- **GitLab, Merge requests API**: https://docs.gitlab.com/api/merge_requests/
  `PUT /projects/:id/merge_requests/:merge_request_iid` updates `title` and `description`; the
  optional `lock_version` returns `409 Conflict` when the title or description changed since the
  version passed in. Without it the update is applied without the check.
- **GitLab, Notes API**: https://docs.gitlab.com/api/notes/
  Notes include user comments and system notes about changes to an object, for example when the
  title changes; the `system` attribute marks them. The `activity_filter` parameter separates
  comments from activity.
- **GitLab, Repositories API**: https://docs.gitlab.com/api/repositories/
  `GET /projects/:id/repository/compare` takes `from` and `to` SHAs and returns the diff between
  them, which is the full changed-path list a truncated push payload does not carry.
- **Anthropic, "Building effective agents"**:
  https://www.anthropic.com/research/building-effective-agents
  Recommends the simplest solution that works and says agents need ground truth from the
  environment at each step. A webhook projection that writes the whole tree of whichever ref pushed
  last gives the reader a description that depends on push order rather than on the merge request's
  own history.

## Findings

1. The collision is structural, not intermittent: a spec merge request retyped to a task keeps its
   MR, its spec brief keeps `mr_iid`, and the task plan adds the same `mr_iid`. Every push sync pass
   writes one body and then the other to the same MR. The six iids with two mirror files are the
   six with repeated description writes.
2. The push sync's scope is the whole tree of the pushed ref. GitLab delivers a push event for
   every branch push, so an unrelated branch push (or a merge to main) rewrites every mirrored MR,
   merged ones included, from that ref's snapshot. That is how a stale title on a spec branch resets
   a merged MR's title.
3. A merged MR's description is history, not a projection target. The read already fetched the MR;
   checking `state` costs no extra request.
4. Filtering the projection to the push's changed paths needs the full range between `before` and
   `after`, because the push payload truncates `commits` at 20 on large pushes. The compare API
   returns the complete changed-path list.
5. GitLab's optimistic `lock_version` would convert a conflict into a 409, not resolve which file
   owns the description; the duplicate is a tree authoring error and belongs in the sync result and
   summary line next to the other counts.