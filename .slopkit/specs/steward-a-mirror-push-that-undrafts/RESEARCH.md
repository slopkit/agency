# Research: a mirror push does not undo a draft

Steward review, 2026-12-17 (pipeline `20637`, scheduled 02:03:15Z). Collected facts and their
sources, so the spec's claims can be checked.

## GitLab draft contract

Source: GitLab Docs, "Draft merge requests" — https://docs.gitlab.com/user/project/merge_requests/drafts/

- A merge request is flagged as a draft by adding `[Draft]`, `Draft:`, or `(Draft)` at the beginning
  of its title, or by selecting Mark as draft in the UI.
- A merge request is marked ready by removing that prefix from the beginning of the title, or by
  clearing Mark as draft.
- Draft merge requests cannot merge until the Draft flag is removed, even if they meet all other
  merge criteria.
- A commit whose message starts with `draft:` or `Draft:` targeting the merge request's source
  branch also marks the merge request draft (not a toggle).

Source: GitLab Docs, "Merge requests API" — https://docs.gitlab.com/api/merge_requests/

- `PUT /projects/:id/merge_requests/:merge_request_iid` takes `title` as an attribute and updates
  the merge request; the response object includes `draft` ("If true, the merge request is marked in
  a draft state").
- The update documentation's `draft` references are the response field and the list filter, not an
  update attribute; the title prefix is the documented way to mark draft or ready.
- `lock_version` protects title and description updates and returns 409 when either changed since
  the read; without it the update is applied without that check.

## Local evidence

- `!312` ("Two mirror files for one merge request overwrite each other on every push"): opened
  `2026-12-16T02:11:35Z` with labels `kit::spec` and `status::draft`. Label events:
  `02:11:36Z` add `status::draft`/`kit::spec`, `02:14:18Z` add `human::question`; no `status::ready`
  event exists.
- `!312` note `63236` at `2026-12-16T02:16:49.596Z`, author `group_365_bot_adc854572d23727bcd9cc265ef512615`:
  "marked this merge request as **ready**"; note `63237` at `02:16:49.881Z`:
  "changed the description". `!312` currently has `draft: false` and labels
  `human::question,kit::spec,status::draft`.
- `!307` ("A red dry run that tells you to create an agent that is there"): scaffolder asked a
  human at `2026-12-14T02:14:01Z` after pushing commit `c03e0d4` at `02:13:31Z`; note at
  `2026-12-14T02:15:29.798Z` records "marked this merge request as **ready**" and description notes
  follow at `02:15:30Z` and `02:17:10Z`. At `23:44:44Z` the scaffolder moved the label to
  `status::ready`; the draft side effect at `23:45:02Z` recorded "marked this merge request as
  **draft**", confirming the status transition, not the mirror, owns the Draft marker.
- The six merged merge requests named in `!312` (`!168`, `!245`, `!248`, `!265`, `!288`, `!309`)
  continue to receive "changed the description" notes from the same sync identity on 16 December
  (waves at 02:15–02:21Z, 07:19–07:31Z and 07:53–07:55Z, the last immediately after `!313` merged
  at 07:51:28Z).
- Local code: `src/sync/apply-push.ts` writes `item.frontmatter.title` in `descriptionBody` and
  compares the full remote title in `sameText`; `src/gitlab/status-machine.ts` attaches
  `ensure_draft` to the draft→ready edge and `undraft` to the in-progress→ready-for-review and
  changes-requested→ready-for-review edges; `src/gitlab/client.ts` has `undraftTitle` that strips a
  `Draft:`/`WIP:` prefix.

## Agentic practice

Source: Anthropic, "Building effective agents" —
https://www.anthropic.com/research/building-effective-agents

- Start with the simplest solution possible and increase complexity only when needed; workflows
  offer predictability for well-defined tasks.
- Give agents ground truth from the environment rather than relying on a model's guess about
  external state.

Applied here: the sync reads the target merge request before writing and should treat its current
draft state as ground truth it must not overwrite; the smallest change preserves that state in the
existing title write.
