# Documenter agent (Barbara)

Date: 2026-09-13  
Status: partly superseded by [`2026-11-15-documenter-as-an-mr-step.md`](2026-11-15-documenter-as-an-mr-step.md)

The cast, identity, and `persona-documenter` layer sections still stand. The
post-merge trigger, follow-up docs MRs, wiki push, sibling-website inventory, and
the "when unsure, open the docs MR" rule are replaced. Read the newer spec for
how the documenter runs now.

Depends on: identities + dispatch, relay-hosted agents, agency layer / role flakes

## Problem

Merged work can change public APIs, CLI output, defaults, and other front-facing behavior while README, docs sites, sibling website repos, and GitLab project wikis stay stale. No Agency role watches merge and proposes (or, for wiki, publishes) documentation. Skip and write both need an audit trail on the merged MR.

## Goals

- New runtime role `documenter` with GitLab identity **Barbara (documenter)** (`bot-documenter`).
- Reusable Rig layer `persona-documenter`: persona prompt plus pinned write-tech skills from `slopkit/skills` (skills.slopkit.dev).
- On merge to the default branch, run Barbara. She always comments on that merged MR.
- Open follow-up MRs for in-git documentation. Push GitLab project wiki immediately, then review through comments.
- Writing uses `write-tech-*` skills. Claims need a source. `unslop` still applies to notes and artifacts.

## Non-goals

- Direct pushes to the default branch with no MR (no closed PR to comment on).
- Writing `kit-memory` (agent notes, not product docs).
- Documenting `.slopkit/` plans, CI-only, lockfiles, formatting, tests-only, or generated files unless those files are themselves the published docs.
- Auto-changelog unless the repo already has a changelog that the change made false.
- Hosted docs that are not on this GitLab (Notion, GitHub, ReadTheDocs-only). Comment that those sources were not found here.
- Sherlock-style "identity only" stub. Documenter is a full runtime role.

## Cast

| Role | Display name | Username |
|------|----------------|----------|
| documenter | Barbara (documenter) | `bot-documenter` |

Barbara Gordon: Gotham librarian / Oracle. First name matches Richard, Hermione, Elliot, Donna, Sherlock. DiceBear Micah, same pipeline as the others (`scripts/fetch-agent-avatars.ts`): red hair, round glasses, collared shirt, light background. PNG at `src/identities/avatars/barbara.png`. Email `bot-documenter@users.noreply.<GITLAB_HOST>`. Group var `KIT_TOKEN_DOCUMENTER`.

## Layer `persona-documenter`

New layer next to `layers/agency` and `layers/fetched-skills`, not folded into the agency toolkit prompt.

```text
layers/persona-documenter/
  default.nix      # files.AGENTS.md + skills[] from slopkit/skills
  flake.nix
  AGENTS.md        # persona + job
```

Pinned skills (GitLab `slopkit/skills`, same pin style as GitHub fetched-skills):

| Skill | When |
|-------|------|
| `write-tech-core` | Always. Evidence, audience, no unsourced claims. |
| `write-tech-readme` | README |
| `write-tech-getting-started` | First-success / install paths |
| `write-tech-how-to` | Task guides |
| `write-tech-reference` | Commands, APIs, flags, schemas |
| `write-tech-pr-description` | Docs MR title and body |
| `write-tech-commit-message` | Docs commits and wiki commits |

`write-tech-blog-post` and `write-tech-pr-comment` stay out unless a later change needs them.

Agency role flake `agents/documenter` stacks `flue` + `git` + `unslop` + `agency` + `persona-documenter`. Flue module `src/agents/documenter.ts` mounts Agency tools and `useLayerSkill` for the write-tech set. Short identity line in `agentInstructions` can point at the layer prompt; the layer `AGENTS.md` is the source of truth for the job.

## What to document

Write (or update) when any of these is true:

1. **Public API** changed (exported functions, HTTP routes, config keys, flags).
2. **Front-facing behavior** changed: defaults (timeouts), public CLI output, UI copy, anything a getting-started or how-to would show.
3. **Already documented.** If the merged diff makes an existing README, docs page, website page, or wiki page false, update that page. Search documentation that names the same symbols, flags, commands, paths, and feature names as the diff. Inventory first; do not invent a docs site the repo does not have.

When none of that applies, skip the follow-up MR/wiki write. Still comment (see Comment contract).

When unsure whether it matters, **open the docs MR**. A human closes junk. Do not wait for high confidence.

New pages in a git repo are allowed when a reader would otherwise hit a dead end (new public API with no home in README/docs). Wiki may create new pages; they go live (see Wiki).

## Trigger

Relay `action === "merge"` after the existing wipe of implementation sessions:

| Merged MR labels | Documenter |
|------------------|----------|
| `kit::spec` | No (scaffolder split only) |
| `kit::epic` | No (epic-split only) |
| `kit::docs` | No (loop guard). Wipe as today. |
| Anything else targeting the **default** branch | Yes. Mode `document`. Checkout **target** branch (same as split). |

Not in v1: default-branch push with no MR.

`@bot-documenter` still dispatches from notes. On **merged or closed** MRs, **ignore kit/status** when resolving roles. Only `@bot-*` mentions and the previous kit note author. Leftover `kit::task` + `status::deploy-approved` must not wake Elliot. That rule is for merged/closed MRs only. Open MRs keep today's label mapping.

`kit::docs` merge does not start a documenter `document` run.

## Session and clone

- Session name stays `agency-{projectId}-{mergedMrIid}-documenter`.
- Mode `document` (add to `JobMode`). Clone default/target branch, not the deleted source branch.
- Conversation id: distinct suffix like split (`kit-mr-{mrId}-documenter-document`) so Flue history is the post-merge docs pass.
- Later notes on that merged MR (`revert`, `@bot-reviewer`, fixes) **prompt** that same session (`mode: agent` is fine; workdir already on default).
- Preflight: skip if Barbara already posted a non-failure note on this MR unless a human commented or changed kit/status after that note, or the note is a `@bot-documenter` mention / revert. Relay failure notes count as a note from `bot-documenter`; a human comment after a failure unlocks a real run.
- Split/epic-split still skip the refine latch. `document` uses normal preflight except the merged-MR role rule above.

Wipe order on a non-spec/epic merge: wipe existing sessions for that MR, **then** create documenter. Do not wipe the documenter session you just created.

## Comment contract

Barbara (or the relay, if she never started) **always** leaves **one** note on the **source** merged MR. Silence is a bug.

The note contains, as applicable:

- Links to every docs MR she opened (same repo, sibling website).
- Wiki page URLs, wiki git SHA, collapsible diff (below).
- If the sibling website project has no Agency webhook / kit config: still link the MR and **say that Agency is not configured there**; a human must review and merge it.
- If skip: **one to three sentences** of reason, no evidence appendix, no "because the diff shows lines 12–40". Examples: `internal change without impact on external API`, `documentation changes only`, `tests and CI only`.
- If the run failed: not a skip verdict. `Documenter run failed: <short error>.` Relay posts this as `bot-documenter` when create/prompt fails before she can comment.

Ask for wiki revert on wiki writes (see Wiki). Do not ask to revert unmerged docs MRs in that note.

## Inventory

Before writing:

1. README and linked URLs.
2. In-repo docs (`docs/`, `website/`, Docusaurus, VitePress, Astro, Starlight, `content/docs`, etc.).
3. GitLab project wiki (`GET /projects/:id/wikis` and/or `project.wiki.git`). Empty or disabled wiki: skip wiki with that reason.
4. Website URL in README → search the **same GitLab host and group/namespace** for a project (path, description, Pages URL). Do not scan the whole instance. If the URL is not a project here, skip that surface in the comment.

Match existing voice. Use the write-tech skill that matches the page type.

## Docs merge requests

### Shape

- Labels: `kit::docs` + `status::ready-for-review` (undraft).
- If the MR needs a preview (in-repo docs site or sibling website with a known preview URL: README, GitLab Pages, existing Agency preview), also set `kit::preview`. That label is required for Donna. Do not infer preview only from file paths at dispatch time.
- Title: `docs: follow-up for !{sourceIid}` (or equivalent, via `write-tech-pr-description`).
- Body links the source MR. List pages touched.

**One docs MR per target git repository per source merge.** README and in-repo static site in the same repo share that MR.

Sibling website is another repository: another MR.

Wiki is not an MR.

### Reuse vs new

Default: new docs MR for this source merge.

**Amend** an already-open `kit::docs` MR on that repository when the new merge is the same feature or area (method rename after the MR that introduced it, partial revert of that work). Same branch, extra commits, update the description to list both source IIDs. Each source MR's comment points at that standing follow-up.

**Full revert** of the source change: **close** the open docs MRs that existed only to document it. Do not open a new docs MR for a full revert. If the docs MR already merged, treat the revert like any other merge (update now-false docs, or wiki revert).

### Review and merge

| Kind | After Gilfoyle approves | Merge |
|------|-------------------------|-------|
| Markdown-only (`kit::docs`, no `kit::preview`) | No tester | Barbara `mr_merge` from `status::approved` |
| `kit::preview` | Donna as today (`approved` / `testing` → `deploy-approved`) | Barbara `mr_merge` from `status::deploy-approved` |
| Sibling project **without** kit-relay | No Agency loop | Human merges. Source comment flagged. |

Gilfoyle requests changes: **Barbara** owns the docs MR (`kit::docs` + `status::changes-requested` → documenter), not Elliot. Round cap stays **5** since last `status::blocked`. Tester still uses 5 when Donna runs.

Barbara does not merge her own docs until those statuses. She never merges the original feature MR.

Sibling website **with** relay: same `kit::docs` machine on that project.

## `roleFromLabels` additions

Existing mappings stay for non-`kit::docs`. For `kit::docs`:

| Labels | Role |
|--------|------|
| `status::ready-for-review` | reviewer |
| `status::changes-requested` | documenter |
| `status::approved` without `kit::preview` | documenter |
| `status::approved` or `status::testing` with `kit::preview` | tester |
| `status::deploy-approved` | documenter (not developer) |

`deploy-approved` on a **task** MR remains developer. The `kit::docs` check must win for docs MRs.

`mr_merge` today requires `status::deploy-approved`. Extend the guard: documenter may merge `kit::docs` when status is `approved` (no preview) or `deploy-approved` (preview). ACL: documenter gets `mr.comment`, `mr.setStatus`, `mr.openDraft`, `git.pushBranch`, `mr.merge`, memory tools. Status transitions: documenter may `changes-requested` → `ready-for-review`, and merge as above. Blocked remains every role.

## Wiki

GitLab project wiki has no MR UI. Writes go live.

### Publish

1. Clone `https://<host>/<path>.wiki.git` with Barbara's token. Commit, push the wiki default branch.
2. New pages are allowed.
3. If git push fails, Wiki API create/update. Fetch the previous page body first so revert still has an old version.

### Source-MR comment (wiki section)

GitLab has no useful wiki-commit web UI. Always include:

- Page links (`/-/wikis/<slug>`)
- Git SHA when git push worked
- A collapsible unified diff (`git show` or old→new). Cap 200 lines or 8KiB, then `truncated`
- `Reply @bot-documenter revert to undo this wiki commit.`

### Revert

A human note on the merged source MR with `@bot-documenter revert` (or a reply under Barbara's wiki note that asks to revert) undoes **wiki** commits from that documenter run: `git revert <sha>` + push, or API restore of the previous body. Then comment that it was undone.

Revert does not close or revert git docs MRs. Full source revert of the **feature** closes **open** docs MRs (see above).

### Review of wiki

No extra reviewer session and no fake wiki MR.

- If she also opened a repo docs MR, Gilfoyle reviews that MR. The docs MR body should mention live wiki pages so he can ask wiki fixes there. Barbara fixes wiki + docs MR.
- **Wiki-only** (no repo docs MR): the source-MR comment includes `@bot-reviewer` and the wiki URLs/diff. Mention dispatch starts Gilfoyle on the merged MR. He comments what to change. Barbara (mention or previous-author) edits the wiki. Cap 5, then `status::blocked` is awkward on a merged MR with leftover task labels; **do not** flip the merged feature MR to `status::blocked`. After 5 wiki review notes without agreement, Barbara comments that she is stopping and a human should revert or edit the wiki. Do not mutate kit/status on the merged feature MR.

## Tools (new or extended)

- Optional `project` / `projectId` on `mr_open_draft` and commit/push so a sibling website repo works with the same PAT (group membership).
- Wiki: either git in the sandbox (`*.wiki.git`) or thin `wiki_read` / `wiki_write` tools. Prefer git so a SHA exists. Network allowlist already includes the GitLab host.
- `mr_comment` on the **source** iid. The Rig session stays keyed to the merged source MR. Tools that act on a docs MR take an explicit `mrIid` (open, push, set status, merge). `git_push_branch` without `branch` is wrong in `document` mode (default branch checkout is not the docs branch). Open with `mr_open_draft`, then commit onto that new branch, then `mr_set_status` / `mr_merge` with the docs iid.

## Layer prompt (required behavior)

`layers/persona-documenter/AGENTS.md` must state, in this order:

1. Inventory docs. Read the merge diff, MR description, commits, discussions, linked issues.
2. Decide skip vs write using "What to document".
3. Write with the matching `write-tech-*` skill. `write-tech-core` first.
4. Open/amend/close docs MRs as in this spec. Wiki push as in this spec.
5. One source-MR comment, always.
6. Do not merge the feature MR. Merge docs MRs only at the statuses above.
7. `@bot-documenter revert` undoes wiki from this run.

## Files (implementation sketch)

Not a plan; the expected touch list:

- `src/gitlab/labels.ts`: `documenter` on `AgentRole`; `KIT.docs` (`kit::docs`); `KIT.preview` (`kit::preview`).
- `src/agents/identities.ts`, avatar PNG, `agents/avatars.nix`
- `src/agents/documenter.ts`, `src/index.ts`, package exports
- `src/tools/acl.ts`, status machine, `mr_merge` guard
- `src/dispatch/*`, `relay/server.ts` merge + merged-MR note role resolution
- `src/relay/types.ts` `document` mode; clone target branch
- `agents/documenter/*`, `scripts/ci-publish-agents.sh` `ROLES`
- `layers/persona-documenter/*`, root `flake.nix` kitLayers
- Overlay / AGENTS.md tables if they list roles
- Tests: labels, dispatch on merge, merged-MR notes ignore leftover developer, comment-always, wiki revert prompt, `kit::docs` roleFromLabels

## Decisions (locked)

| Topic | Choice |
|--------|--------|
| Name | Barbara (documenter) |
| Trigger | Every default-branch merge except spec, epic, docs |
| Direct push | v1 skip |
| Comment | Always one note on the source MR |
| Skip tone | Short reason, no proof dump |
| Unsure | Open the docs MR |
| Surfaces | README, in-repo site, sibling GitLab website, project wiki |
| Same-repo README + site | One MR |
| Docs MR reuse | New per source merge; amend if same area and still open; full revert closes open docs MRs |
| Wiki | Live git/API push; new pages allowed; diff + SHA in comment; `@bot-documenter revert` |
| Wiki review | No extra session. Repo docs MR if any; else `@bot-reviewer` on the source MR |
| Tester | Only `kit::preview`. Markdown-only: Barbara merges from `approved` |
| Docs merge actor | Barbara, not Elliot |
| Round cap | 5 (not 3) |
| Merged MR notes | Mentions + previous kit author only |
| Sibling without Agency | Open MR, flag missing config, human merges |
| Failure comment | Relay as `bot-documenter` |
| Layer | `persona-documenter` + slopkit write-tech skills |
