---
mr_iid: 314
---
# A mirror push does not undo a draft

## Problem Statement

A merge request marked as a draft loses its Draft flag the first time the push sync projects a mirror file onto it. GitLab treats a draft merge request as one that cannot merge until someone marks it ready; it encodes that state through the title prefix (`Draft:`, `[Draft]`, or `(Draft)`). The push sync writes the authored title from the mirror without carrying the prefix, so GitLab records "marked this merge request as ready" while the workflow's `status::draft` label stays in place.

The latest case is the open spec `!312`. It was opened at 02:11:36Z on 16 December with `kit::spec` and `status::draft`. The scaffolder refined it, asked a human at 02:14:18Z, and pushed its refinement at 02:14:32Z. At 02:16:49Z the sync identity recorded "marked this merge request as **ready**" and changed the description. The label history has no `status::ready` event: the merge request now carries `status::draft` and an open `human::question`, yet GitLab shows it as not draft. The same thing happened to `!307` on 14 December at 02:15:29Z, two minutes after the scaffolder pushed a refinement and asked a human; that merge request was re-drafted only when a later status transition applied `ensure_draft`.

Two consequences follow. A reader scanning the merge-request list sees an unapproved draft spec as ready to merge, and the Draft marker no longer agrees with the label that the workflow acts on. Any later mirror push repeats the rewrite, because the authored title never matches the prefixed remote title.

The behaviour lives in the push sync's title write in [the apply-push module](../../../src/sync/apply-push.ts), whose `sameText` compares the full remote title (prefix included) with the authored title and whose `descriptionBody` writes the authored title unchanged. The draft marker belongs to the status transitions in [the status machine](../../../src/gitlab/status-machine.ts) and `applyStatusChange`; a mirror write has no business changing it.

## Solution

A mirror write carries the merge request's draft state unchanged. A draft merge request stays draft whatever title the mirror holds; a ready merge request is not turned into a draft. Only a status transition changes whether a merge request is draft. Pushing a refined spec keeps the Draft marker a human expects while the question is open.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: one preservation rule in the existing mirror write and its existing title comparison, with tests at the push-sync seam; no new module or relay route, so the MR was retyped to a task rather than merged and split.

## User Stories

1. As a reviewer scanning merge requests, I want a draft spec to keep its Draft marker after its author pushes, so I do not mistake an unanswered question for ready work.
2. As the steward reading `!312`, I want its Draft flag to agree with its `status::draft` label and open `human::question`, so the merge request's state has one reading.
3. As a person who edits a draft merge request, I want a mirror push to leave its draft state alone, so the workflow stays the only thing that marks it ready.

## Implementation Decisions

- **Draft state is preserved, not authored.** When the push sync writes a merge request that is currently draft, the title it sends keeps the merge request in draft state; when the merge request is not draft, the title it sends does not add a draft marker. The draft state comes from the target merge request's own `draft` value, not from the mirror frontmatter; an absent `draft` field counts as not draft.
- **Title comparison ignores the draft marker.** Change detection compares the authored title with the remote title after removing GitLab's draft prefix, so an already-synced draft merge request whose authored title is unchanged is not rewritten on every push. GitLab documents `Draft:`, `[Draft]`, and `(Draft)` at the start of the title, plus the legacy `WIP:`; all four are case-insensitive.
- **A description-only change leaves the title alone.** When the remote was read and the titles match, the update body carries no `title` field at all, so a description-only write leaves the draft marker untouched even without a prefix rewrite.
- **A changed authored title still syncs.** When the mirror's title changes, a draft merge request receives `Draft: <new title>` (after stripping any leading prefix from the authored text, so a prefix is never doubled), and a non-draft merge request receives the plain new text.
- **A failed read keeps the blind write.** With no remote read there is no draft value to preserve; the write goes out as it does today, title included. The existing missing-remote test stays as it is.
- **The status transitions remain the sole owner of draft toggling.** `ensure_draft` and `undraft` on status edges keep their current behaviour apart from the widened prefix helper; a spec that reaches `status::ready` keeps whatever draft treatment that edge defines.

## Testing Decisions

The existing push-sync tests drive the real apply function against a fake GitLab client, which is the seam for this rule. Extend them there, with the fake merge request carrying a `draft` boolean:

- A draft merge request whose authored title differs from the remote title receives one update whose title is `Draft: <authored title>`, with the description carried through.
- A draft merge request whose authored title differs only by GitLab's draft prefix (`Draft:`, `[Draft]`, `(Draft)`, or `WIP:`) produces no update.
- A non-draft merge request whose authored title changed receives the plain new title, with no draft prefix.
- A description-only change sends no `title` field, on a draft merge request and on a non-draft one.
- Keep the existing unchanged-merge-request, unreadable-merge-request, refused-write, and missing-remote cases working as they are, following the fake-client style already in that test suite.

## Out of Scope

- The duplicate-owner, changed-path, and merged-or-closed-target rules from the open spec "Two mirror files for one merge request overwrite each other on every push" (`!312`); this spec only adds the draft-preservation rule to the write that spec still permits.
- Owned description blocks, description carry-over, and the planning/execution marker blocks.
- Status transitions, `ensure_draft` on draft-to-ready, and label rules. The undraft path changes only in that the widened prefix helper also strips `[Draft]` and `(Draft)`.
- Re-titling existing merged merge requests or cleaning up historical system notes.
- Issue title handling; the observed defect is on merge requests.

## Further Notes

- Dropping the title write from the push sync entirely was rejected: mirrors own the authored title, and a title that drifts from its mirror would then have no repair.
- Sending an explicit `draft` boolean alongside the title was considered. The documented draft contract is the title prefix, and a title that carries the prefix works on every host version and makes the comparison rule explicit.
- The existing `undraftTitle` helper strips only the `Draft:` and `WIP:` colon forms. Widen it to the four documented forms and use it for the comparison too. The only knock-on change is on the undraft path: a title a person marked `[Draft]` or `(Draft)` now gets the prefix stripped when a status or merge edge undrafts it, which is what GitLab requires anyway.

## Sources

- GitLab Docs, "Draft merge requests" — marking a merge request draft or ready is done by adding or removing `[Draft]`, `Draft:`, or `(Draft)` at the start of the title; drafts cannot merge until the flag is removed. https://docs.gitlab.com/user/project/merge_requests/drafts/
- GitLab Docs, "Merge requests API" — `PUT /projects/:id/merge_requests/:merge_request_iid` updates `title`; the response carries `draft`; `lock_version` guards title/description updates with 409. https://docs.gitlab.com/api/merge_requests/
- Anthropic, "Building effective agents" — start with the simplest solution that works and ground behaviour in the environment's real state. https://www.anthropic.com/research/building-effective-agents
