---
title: A mirror push leaves a merge request's draft state as it found it
status: "status::draft"
kind: task
spec: steward-a-mirror-push-that-undrafts
mr_iid: 314
---
# A mirror push leaves a merge request's draft state as it found it

**Outcome:** a mirror push never changes whether a merge request is draft. A draft merge request stays draft while its author refines the mirror file, a ready merge request stays ready, and only a status transition marks a merge request draft or ready. A description-only sync sends no title at all.

**Spec:** `.slopkit/specs/steward-a-mirror-push-that-undrafts/SPEC.md`, user stories 1 to 3 and the implementation decisions.

## Problem and evidence

[The push-sync write](../../../src/sync/apply-push.ts) sends the mirror's authored title over the merge request title, and its unchanged check compares that authored title with the remote title in full. GitLab stores draft state in the title prefix (`Draft:`, `[Draft]`, or `(Draft)`), so the first write to a draft merge request strips the prefix and GitLab records "marked this merge request as ready".

`!312` shows it on 16 December: opened draft at 02:11:36Z with `kit::spec` and `status::draft`, its refinement pushed at 02:14:32Z, and at 02:16:49Z the sync identity recorded "marked this merge request as **ready**" (note 63236) and "changed the description" (note 63237). Its labels still carry `status::draft` and an open `human::question`, and the label history has no `status::ready` event. `!307` did the same on 14 December at 02:15:29Z, two minutes after a refinement push, and was re-drafted only when a later status transition ran.

The cost is a merge-request state with two readings: GitLab shows the spec as ready to merge while the label and open question say it is not. Every later mirror push repeats the rewrite, because the authored title never matches the prefixed remote title.

## In scope

- A mirror write to a draft merge request keeps it draft. When the authored title changes, the title sent is `Draft: <stripped authored title>`, after removing any leading draft prefix from the authored text so a prefix is never doubled.
- A mirror write to a non-draft merge request sends the stripped authored title with no draft prefix, so a ready merge request is never turned into a draft.
- Title comparison for merge requests ignores GitLab's draft prefix: `Draft:`, `[Draft]`, `(Draft)`, and `WIP:`, case-insensitively. A draft merge request whose authored title matches the remote title after that prefix is removed counts as unchanged.
- When the remote was read and the titles match, a description-only change writes the description with no `title` field at all, on draft and non-draft merge requests alike.
- Draft state comes from the target merge request's own `draft` value. An absent value counts as not draft; the mirror frontmatter does not author it.
- A failed or unavailable remote read keeps today's blind write, title included, because there is no draft value to preserve. The existing missing-remote path stays as it is.
- The shared undraft helper strips all four documented forms, case-insensitively, so a merge request a person marked `[Draft]`, `(Draft)`, or `WIP:` is undrafted cleanly by status and merge edges. Those edges remain the only owners of draft toggling.

## Out of scope

- The duplicate-owner, changed-path, and merged-or-closed-target rules from the open spec `!312` (`steward-two-mirrors-one-merge-request`); this task adds only the draft-preservation rule to the write that spec still permits.
- Owned description blocks, description carry-over, and the planning or execution marker blocks.
- Status transitions and label rules; the one knock-on is the widened undraft prefix stripping listed above.
- Issue titles: issues have no draft state, so their comparison and writes stay exact.
- Re-titling merged merge requests and cleaning up historical system notes.

## Risks and unknowns

- **The title comparison is shared with issues.** A prefix-blind comparison applied to both kinds would let an issue titled `Draft: notes` compare equal to `notes` and never sync. The check is an issue case whose authored title starts with a draft prefix and whose remote title differs, still writing; the issue path must stay exact.
- **The apply seam's reader type is narrower than the GitLab client's MR.** It does not declare `draft` today, so a fake returning `draft: true` could prove the rule while production reads `undefined` and undrafts anyway. The check is the reader type carrying the optional `draft` field and the relay's binding returning the client's MR object unchanged, plus a test for `draft: true` and one with the field absent.
- **A description-only write could still carry the title.** The payload builder always attaches the authored title, so a write body that is not stripped of `title` when the titles match undrafts the merge request even though the comparison skipped the title. The check is asserting the update body has no `title` key, not merely that no extra prefix was added.
- **The prefix grammar is the contract.** If a remote marks draft in a form the helper does not remove, the comparison keeps seeing drift and every push rewrites the title. The check covers each of the four documented forms, mixed case, and zero or more spaces after the marker; GitLab documents these four.
- **The blind write after a failed read still loses draft.** That is accepted: without the read there is no draft value to preserve. The check is the existing missing-remote case still writing the authored title, with a successful read behaving per the rule above.
- **Existing fakes do not carry `draft`.** An absent `draft` must mean not draft, or every existing fake merge request becomes draft and current expectations change. The check is the existing unchanged, body-rewrite, owned-block, refused-write, and missing-remote cases passing unchanged.
- **Widening the undraft helper changes existing title stripping on undraft edges.** A title a person marked `[Draft]` or `(Draft)` now has the prefix removed where before it survived and GitLab kept the draft flag. That is the intended repair; the check is helper cases for all four forms and the existing `setStatus` and `retype` expectations staying green.

## Dependencies

None. The open spec `!312` would also change this write once implemented, but it is not a prerequisite and this task can land on its own.

## Approach

Keep the rule inside the existing push-sync write and its title comparison. The mirror still owns the authored title; the target merge request's current `draft` value decides only whether the title that goes out carries a marker. The title prefix is GitLab's documented draft contract, so use it rather than an update-time `draft` boolean, which the update API documents only as a response field and which the existing status edges already keep for their own path.

One prefix helper, widened from the existing `undraftTitle` to the four documented forms, serves the comparison, the title sent for a changed title, and the undraft edges. The authored title is stripped of a leading marker before a new one is applied, so a mirror that copies a draft title into frontmatter cannot double the prefix.

Decide the title and the write together for a merge request: no remote read sends the authored title as today; a read whose titles match after prefix removal sends no `title` field; a read whose titles differ sends the authored title with a marker added only when the remote is draft. Issues keep the exact comparison.

Rejected: dropping title writes from push sync (a drifting title would have no repair), an update-time `draft` boolean (not the documented update attribute, and the prefix works on every host), and a frontmatter `draft` field (draft state belongs to the merge request and the status machine).

## Acceptance criteria

- A mirror push whose file changes the title of a merge request that is currently draft leaves it draft, with the remote title reading `Draft: <new authored title>` and the new description; a draft prefix in the authored title is removed rather than doubled.
- A mirror push whose file changes the title of a merge request that is not draft sends the plain new title with no draft marker, even when the authored text itself begins with a draft prefix.
- A draft merge request whose authored title matches the remote title after removing `Draft:`, `[Draft]`, `(Draft)`, or `WIP:` in any case is reported unchanged when the description also matches.
- A description-only change on a draft or non-draft merge request writes the description with no `title` field in the update, so the merge request's draft state is unchanged.
- A merge request whose remote reports no `draft` value is treated as not draft.
- A failed or unavailable remote read still writes the authored title and description, and one refused write is recorded as failed without stopping the remaining files.
- Issue upserts still compare and write issue titles exactly; a `Draft:`-prefixed issue title is ordinary text.
- A status edge that undrafts a merge request removes any of the four documented draft prefixes, in any case, from its title and leaves the rest of the title intact; `ensure_draft` and the status machine are otherwise unchanged.

## Proof

- The push-sync suite at the existing apply seam with a fake merge request carrying `draft`: new cases for a draft title change, the same authored title behind each of the four prefixes, a non-draft title change, a description-only change on draft and non-draft asserting the update body has no `title` key, an authored title that starts with a prefix on both draft states, an absent `draft` value, and an issue title beginning with `Draft:`; the existing unchanged, refused-write, missing-remote, and owned-block cases pass unchanged. Run `npm run check:types`, `npm run lint`, `npm test` in `devenv shell`.
- The undraft cases: all four prefixes are stripped, including mixed case and optional following space, and the existing `ensure_draft` and `undraft` expectations stay green.
- The merge request's `test-node` pipeline is green.
- After this merges, the first mirror push onto a draft merge request leaves its title prefixed and adds no "marked this merge request as ready" system note, and a push onto a ready merge request still updates its title. Check the merge request's system notes and the relay's `push sync` log line.

## Open decisions

None. Settled in the spec: the title prefix over an update-time `draft` field, no frontmatter draft field, the blind write when the remote read fails, and widening the shared undraft helper for the status edges.
