# Documenter as an MR step, and a daily docs sweep

Date: 2026-11-15
Status: approved for implementation

Supersedes the delivery model in `2026-09-13-documenter-agent-design.md`. That
document's cast, identity, and `persona-documenter` layer still stand; its
post-merge trigger, follow-up `kit::docs` MRs on every change, wiki push, and
sibling-website inventory do not.

Depends on: identities and dispatch, relay-hosted agents, the status machine,
`layers/persona-documenter`, `slopkit/skills`.

## Problem

Documentation runs after the merge, as a second merge request. That shape
produces three costs, all of them measurable in the first two months.

**One doc line costs a whole review cycle.** 99 real `kit::docs` MRs were
authored, one for every five merged MRs. They are small: median one file, +25
lines, and only 12 created any new file. Each one still needed a reviewer, a
merge gate, a status walk, and a session, for a change that belonged in the MR
that caused it.

**The prose is larger than the artifact.** MR descriptions average 1,939
characters and reach 5,127. `ui!29` is one file, one added line, and a
2,517-character description. `rig!89` is 5,127 characters of description and
note around +74 lines. Almost all of it is proof, inventory, and a paragraph per
page it decided not to touch.

**The content documents the code, not the reader.** `rig!89` adds 72 lines to an
approved design document listing seven public items, a four-step cache-directory
precedence chain, which function calls which, a file and line count, and three
grep results. That is a hand-maintained second copy of the source, and it is
wrong within a release.

The rules caused it. The layer prompt said "if you are unsure, include it in the
docs MR. A human closes junk", and 32 of 99 MRs were closed unmerged. It said
"silence is a bug", and 11 of 30 sampled merged MRs had no documenter note. It
inventoried README, in-repo docs, a sibling GitLab website, and a project wiki
on every merge, in a group whose wiki returns 404. It wrote 85 files of
per-merge inventory into the memory repository for one role.

None of this is a writing failure. The diffs are small, they edit existing
pages, they match the repository's changelog voice, and they never invent a
version or a date. The failure is deciding, justifying, and running a second
pipeline for every change.

## Goals

- Documentation becomes a step **inside** the merge request, after testing and
  before the final review approval.
- Skip is the default. A run that finds nothing to write says so in one sentence
  and advances the status.
- The documenter writes on the MR's own branch, so the reviewer sees code and
  docs together, in one diff, in one session with context.
- What counts as documentation is decided once, in a skill shared by the writer
  and the reviewer.
- A daily sweep catches merges that escaped the flow and prunes documentation
  that no longer matches the code.
- The wiki holds lessons for future runs, not documentation.

## Non-goals

- Documentation written after the merge as a follow-up MR, except by the sweep.
- Sibling-website inventory. The documenter does not leave this GitLab.
- Pushing to a project wiki. Wiki-as-documentation is removed; the lesson store
  is `kit-memory` through `memory.write`.
- Writing to `.slopkit/`, `docs/superpowers/`, or any spec. Decisions are
  recorded when they are made and are not rewritten "as built".
- Editing agent instruction files (`AGENTS.md`, `CLAUDE.md`, rule directories).
  This stays forbidden.
- Changelog automation for repositories without a changelog, except the single
  `CHANGELOG.md` the documenter creates when a user-visible change needs a line.

## The flow

Eight statuses, one per role verdict. `testing-done`, `documenting`, and
`documented` are new.

| Status | Set by | Means | Allowed next |
|---|---|---|---|
| `draft` | relay | A human filed an MR with a `kit::*` kind | `ready-for-review` |
| `ready-for-review` | developer | Code is ready for review | `approved`, `changes-requested` |
| `approved` | reviewer | The code is fine | `testing`, `changes-requested` |
| `testing` | tester | Under test | `testing-done`, `changes-requested` |
| `testing-done` | tester | Tests pass; a `kit::preview` preview is verified | `documenting` |
| `documenting` | documenter | Documentation commit pending | `documented` |
| `documented` | documenter | Docs written, or deliberately skipped | `deploy-approved`, `changes-requested` |
| `deploy-approved` | reviewer | Docs are true and are not a copy of the code | merged by the developer |

`deploy-approved` changes meaning. It was the tester's preview verdict; it is now
the reviewer's final verdict and the only merge gate. The tester's preview check
moves into `testing-done`, so a `kit::preview` MR still waits for the tester
before documentation starts.

`status::blocked` remains a human's stop, with no agent edge in or out. The three
new statuses are not review-verdict events: the round budget counts
`changes-requested`, `approved`, and `deploy-approved` only, so one normal flow
spends two of the ten.

`mr_set_status` stays the only mutation. Each row above is a permission in the
status machine, not a convention.

## What the documenter does at `testing-done`

It wakes on the transition, in the MR's own session
(`agency-{projectId}-{mrIid}-documenter`), with a real MR to preflight against.
It sets `documenting`, works, then sets `documented`.

**It writes on the MR branch.** The doc commit is pushed to the MR's source
branch with a `Documented-by: bot-documenter` trailer, so history carries the
same fact the label carries.

**Skip is the default.** It writes only against a named trigger:

1. A page in the repository now states something false.
2. User-visible behaviour changed and the repository has (or should have) a
   changelog line.

Unsure is a skip. A skip commits nothing, posts one note, and sets `documented`
so the flow advances. No inventory, no page-by-page account of what it checked.

**Surfaces it may touch:**

- pages that already exist in the repository: `README.md`, `docs/*.md`;
- `CHANGELOG.md`, in the file's existing style, never a second changelog, never
  an invented version or date;
- `docs/architecture.md`, which it owns (below).

**What it may not write.** Anything derivable from the code:

- public item, export, or option tables;
- environment and cache precedence chains;
- call graphs and "who calls what";
- file, function, or line counts;
- test descriptions and grep results.

High-level architecture is the exception and must be documented well: components,
their responsibilities, the data flow between them, and the constraints that
explain the shape. If a reader can learn it from the source in one read, it does
not belong in a page.

**Size budget.** Documentation added in one MR is at most
`max(5, added + removed lines of the code change)`. Above 200 lines of
documentation it stops and calls `mr_ask_human` with the page list and the
reason, instead of writing it. A large MR earns a large budget; a one-line fix
does not earn a page.

**Architecture page.** One per repository: the existing architecture page if
there is one, otherwise `docs/architecture.md` created on the first structural
change. It is updated when structure changes, never on a prose-only change, and
it is the only page that describes how the parts fit.

**It never merges the MR it documents**, and it never touches the changelog of a
repository that keeps release notes elsewhere.

## The reviewer's documentation pass

The reviewer wakes at `documented` **in the same session** it used at
`ready-for-review`. Nothing is wiped between the two passes, so it already knows
the diff, the discussion, and what it asked for.

The wake prompt is documentation-specific: compare the added documentation with
the behaviour the MR delivers, confirm the changelog line when one is needed,
and reject anything derivable from the code. It suggests documentation; the
documenter decides. A suggestion the documenter rejects is answered in a note,
not escalated.

Pass sets `deploy-approved`. Fail sets `changes-requested`, which wakes the
documenter for a fix round.

### The skill

A new skill, `review-documentation`: what documentation is worth writing, what
must not be written because the code says it, how to judge a changelog entry, and
how to judge an architecture page.

It ships in `src/skills/review-documentation/`, not in `slopkit/skills`, because
this implementation lands in one repository and the pinned external skill set
would need a matching rev and hash in every layer. Its text is
agency-independent, so a later move to `slopkit/skills` changes the pin and not
the rules. The byte-for-byte mirror in `layers/operator-skills/local/` keeps it
available to the operator, as for every other Agency-owned skill.

It is the single source of the criteria. The documenter mounts it as the rules it
writes against, and the reviewer mounts it and invokes it from the docs-review
prompt. One file, two mounts, one test that copies cannot drift.

## Merge gate

`mr_merge` keeps its shape and gains one rule:

- mergeable when the newest non-skipped pipeline is `success`;
- mergeable when every pipeline is `skipped`, `manual`, or there is no pipeline
  at all;
- not mergeable on `failed` or `canceled`.

A documentation commit is markdown-only, so its pipeline is skipped. Reading the
newest non-skipped pipeline accepts the pre-docs build, which is the intent.

Lanes are unchanged: the developer merges the feature MR at `deploy-approved`;
the documenter merges `kit::docs` MRs.

## `kit::docs` MRs

The label survives. Agents no longer open docs MRs from the merge flow, but two
sources still produce them: the daily sweep, and a person filing docs-only work.

A `kit::docs` MR skips the documenter step: `ready-for-review` → `approved`, then
merged by the documenter (or `approved` → `testing` → `deploy-approved` when it
carries `kit::preview`). `mr_set_status` refuses `testing-done → documenting` on
a `kit::docs` MR.

## Tracking: did this MR get documented?

The documenter applies `kit::documented` when it sets `documented`. The merge
strip clears `status::*` only, so the marker survives the merge.

This is the source of truth because it is independent of how the merge happened.
GitLab cannot put a label in a merge commit: `merge_commit_template` accepts
`title`, `description`, `issues`, `reference`, `approved_by`, `reviewed_by`,
`merged_by`, `co_authored_by`, `all_commits`, and branch names, but not labels.
A marker applied before the merge is the one signal a UI merge cannot skip.

Fallback: when the marker is absent, read `resource_label_events` for
`status::documented`. That catches a merge where the strip ran before the marker
was applied. No relay-side storage, no commit parsing.

The `Documented-by:` trailer on the doc commit gives a human the same answer from
`git log`, and a squash merge loses it without consequence.

## Daily sweep

Per enrolled project, a cron job `kit:documenter-sweep`, gated by
`KIT_RUN_DOCS_SWEEP=1` and bootstrapped once by `kit:ensure-documenter-sweep`,
in the pattern of `kit:ensure-janitor-schedule`.

1. **Detect.** List MRs merged in the last 24 hours. A gap is a merged MR with no
   `kit::documented` marker and no `status::documented` in its label events. A
   commit pushed straight to the default branch inside the window is a gap too.
2. **Stop if empty.** No gaps means no session, no comment, no work. This is what
   keeps the documenter out of every merge.
3. **One session, one MR.** With gaps, one documenter session for the project
   reads the gap commits and opens a single `kit::docs` MR holding both the
   gap-fill and the pruning.
4. **Budget.** `max(5, lines changed across the gap commits)`, capped at 200.
   There is no code change of its own to size against, so the sweep uses the
   changes it is documenting.
5. **Prune.** Only in a run that is already awake. Delete a page whose subject no
   longer exists in the code, shorten prose that grew past its subject, and
   prefer removing a paragraph to rewriting it. The bar is the minimal
   documentation that answers the question.
6. **Review.** The sweep MR goes `ready-for-review` → `approved` →
   `deploy-approved` → merged by the documenter.

## Lessons

`memory.write` stays, with one purpose: a lesson that would change a future run.
One file per lesson under `roles/documenter/lessons/`, at most 10 lines, for
example "this repository keeps lint rules as a table in `docs/checks.md`, so add
a row rather than a page".

Removed: per-MR `docs-inventory/`, `doc-drift/` run logs, direct-push reports,
and run notes. They are a log, not knowledge.

## Removed behaviour

- The post-merge documenter wake, its `document` mode, its prompt builder, and
  the merge-time wipe that kept the documenter session alive.
- The direct-push documenter slot (`agency-{projectId}-push-documenter`).
- `wakeExpectsReply: false` for document runs; a documenter wake now owes a reply
  on its own MR, so wake markers apply like every other role.
- Follow-up docs MRs opened from a feature merge, the sibling-website inventory,
  the project-wiki push, and the `docs/*` branch flow.
- Per-MR memory inventories.

## Proof

- Status machine: each row above allowed for its role only; `testing-done →
  documenting` refused on `kit::docs`; the three new statuses absent from the
  round count; merge clears them with the rest of `status::*`.
- Merge gate: a markdown-only commit with a skipped pipeline merges; a failed or
  canceled newest pipeline refuses.
- Documenter: a skipped run commits nothing, posts one note, and sets
  `documented`; a run over budget asks a human; a doc commit lands on the MR
  branch with the trailer.
- Tracking: a merged MR with the marker is not a gap; one without it, merged
  from the UI, is.
- Sweep: an empty window dispatches nothing; a window with a gap opens exactly
  one MR.
- One end-to-end run on a real MR in this repository: code review, testing, the
  documentation step, the docs review, and the merge, with the marker on the
  merged MR and the trailer in `git log`.
