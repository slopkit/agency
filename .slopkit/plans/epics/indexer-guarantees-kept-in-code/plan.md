---
title: A registry row and a check line that the code keeps
status: "status::draft"
kind: epic
spec: indexer-guarantees-without-a-code-home
source_mr_iid: 283
split_from_mr_iid: 283
mr_iid: 300
---
# A registry row and a check line that the code keeps

**Outcome:** `memory_project_list` answers every registered project from `shared/projects/index.md` with a page path that `memory_read` opens, and every `verify:` line on a page the indexer writes is parsed and run by the indexer's own run against the closed catalog, with a failing check handed back to the session before the page commits.

**Spec:** `.slopkit/specs/indexer-guarantees-without-a-code-home/SPEC.md`, merged on !283.
**Delivery shape:** medium · epic plus two tasks · two guarantees that neither block nor touch the other, each end to end with its own proof.

## Problem and evidence

The registry page has never existed while the pages it should index do.

- `memoryProjectListTool` reads `shared/projects/index.md` and turns ENOENT into `{ projects: [], error: "" }` (`src/memory/core.ts`). A role calling it before any map run has happened gets "no projects", not "no registry", so the failure is invisible from the caller's side.
- 48 project pages sit under `shared/projects/<slug>/`, one directory away from the file that would name them.
- The code that could write and read a row exists and is complete: `registry.ts` renders, parses, upserts, and `registryEntry` derives the page path from the project path so a row cannot point at a page that could not exist. Its only importer is `registry.test.ts`; `memory/core.ts` imports the parser alone. Nothing renders a table.
- The daily brief tells the session "update this project's row in `shared/projects/index.md`" (`src/runtime/daily-briefings.ts`) while the same paragraph names the five check operations inline. The model is asked to maintain a table that no run has ever created, and the grammar it is given has no single home.

No page carries a check, and nothing runs one.

- `grep 'verify:'` over the 49 pages finds nothing, while the brief makes a check from the fixed catalog a requirement on every kept fact.
- `verify.ts` holds the closed catalog, the parser, the runner, the unavailable verdict, the timeout and the one-line renderer. Its only importer is `verify.test.ts`. `src/skills/indexer/SKILL.md` repeats the five operation names under "Checks", so the skill is the reader's reference and the catalog is the code's, with no link between them.

Both rules are a sentence in a briefing, which is why neither holds. The indexer task's plan recorded check execution as out of scope and the registry race as accepted (`.slopkit/plans/tasks/indexer-knowledge-base/plan.md`). Reopening the first is a decision about what the system may write, not a tidy.

## What the epic delivers

- A role that asks for the project list gets a row per project, and the page path in that row opens with `memory_read`.
- The row is written by the map run, on the run that maps the project, so it appears without the model remembering an extra step.
- The table says the row is a discovery aid and the page is the source, so a summary one run behind the page is readable as such.
- An indexer write of a page whose `verify:` line fails is refused, and the refusal names the line and what the check observed, so the session retires or repairs the entry instead of committing a claim that stopped being true.
- A page whose checks pass writes exactly as it does today.
- A check that cannot run is reported as unavailable. It is never counted as a pass and never reported as verified, and it does not read as a failure.
- Enforcement arrives through a dry run per project. On a project in dry run the run reports every check's outcome and still commits; on an enforced project a failing check refuses the write. Which state a project is in is configuration, not a guess.
- The check grammar has one home in prose, the skill, and one in code, the catalog. The brief stops repeating the grammar, and a renamed operation is edited twice, not three times.

## Out of scope

- Backfill bounds, the map's extractor tiers, the eval harness, and the page layout.
- New check operations. The catalog keeps its five names, and no free-form command line enters the grammar.
- A lock on the registry page. Two runs can still clobber each other's row; that is the accepted race, and a writer may narrow the window but does not build a lock.
- Changing what any other role's memory write does. The developer, steward, operator and every MR role keep today's behaviour on their own pages.
- Rewriting existing page content beyond the one backfilled row per project.
- The other built-then-unread helpers in the subsystem (project-path parsing, notes path, map module lookup). They are direct cleanup and need no plan.
- Architecture prose or diagrams in the wiki.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | A map run registers its project | — | `memory_project_list` returns a project after its map run, with a page path `memory_read` opens; another project's row is untouched; the pages that exist today are registered once |
| 2 | An indexer write runs the page's checks before it commits | — | a failing `verify:` refuses the write and names the line and its observed detail; a passing page writes; an operation outside the catalog is refused by the catalog's own error |

Both start from `main` and share no page. The map run writes the registry row and its meta; the session writes knowledge pages and never the table. Either can land first, and neither leaves the other half broken.

Task 1 in behaviour terms.

- The map run is the writer. Its row carries the slug, the GitLab project path, the page path, a summary, and the run's date.
- The page path is derived from the project path rather than passed, so a run cannot register a row whose page could not exist.
- The summary may come from the page the row points at and may be one run behind it. That is acceptable because the header says so.
- The model stops writing the table. The brief's "update this project's row" goes, and the skill says the map run writes it.
- The table's header states that the row is a discovery aid and the page is the source.
- A one-time backfill over the pages that exist now writes their rows so the list is real before the check work lands, and a second backfill makes no commit.
- `memory_project_list` keeps reading the table rather than walking directories, because a slug cannot be reversed into a GitLab path and cross-project roles ask by path.

Task 2 in behaviour terms.

- The checks are read from the content being written, before the file lands, so a refusal leaves the page on the branch exactly as it was and a later push cannot carry the refused text.
- Every `verify:` line on that page is parsed by the catalog and run by the runner, in the indexer session's checkout of the project's default branch, and the run says which commit that tree is.
- A failing check refuses the write and returns the failing line plus what was observed. The session can retire the entry to `history.md` or repair the line and write again. The run never drops the page silently.
- In dry run the run reports each check's outcome and commits anyway. Once a project is enforced, the same step refuses a failing check. The dry run is a step of this task, not separate work.
- A check that cannot run, whether from a missing pipeline client, a missing manifest or a missing checkout, is reported as unavailable, never as a pass.
- The run reports how many checks it ran, so zero is visible as zero rather than as a pass.
- The five operation names have one code home, the catalog. The skill stays the reader's reference and the brief stops repeating the grammar.
- The run's timeout bounds a slow `script` check, reports it with that check, and does not end the job.
- Pages the map run owns, the registry table and `meta.md`, are not checked. Only the pages an indexer session writes are.

## Risks that shape the split

1. **Enforcement sits on the page-write path, which is the session's only commit.** A refusal that loses the page is worse than a stale entry. Task 2 owns the rule that a refusal returns the line and leaves the previous page intact, and the check runs on the incoming content so nothing reaches the tree first.
2. **The write path is shared.** `memory_write` is the same tool for the developer, steward, operator and indexer; only the ACL row and the page path differ. Scoping is task 2's, and its proof includes a write by another role that still commits. A check that fires on a steward page or a developer's role page is a regression, not extra safety.
3. **A project can pass vacuously.** No page carries a check today, so "every check passed" is also true of a project with zero checks. Task 2's switch to enforcement must not read that as passing, and the run must report the number of checks it ran. Task 2's proof writes one check into a page rather than waiting for the daily run to grow one.
4. **`pipeline-green` has no client in the indexer session.** The indexer's allowed tools are the memory and transcript tools, so unless the run supplies a pipeline client that check is unavailable on the very path that enforces it. That is why unavailable must be visible and must not refuse.
5. **The checks run against the clone the session made, not the pipeline checkout.** The indexer session clones the project's default branch at depth 1 when it starts. A fact true only on an unmerged branch fails, which is correct, but a reader must be able to tell which commit was read, so the run names its tree.
6. **`script` checks run the project's own manifest scripts with the job's trust.** The closed grammar and the timeout are the bound, and that trade is the spec's decision. Task 2 must not widen the grammar to make a fact testable. The denial path is the thing to prove: a page carrying a free-form command is refused by the catalog's own error.
7. **The registry row can be one run stale, and two runs can clobber each other's row.** Accepted: the header says the row is a discovery aid. Task 1 narrows the window only if that is free.
8. **The map run goes before the session.** A row written at map time can point at a page the same run's session has not written yet. That is a row with a missing page for minutes, not a wrong page, and a second writer is not the fix.
9. **The prose drifts back to three copies.** The brief, the skill and the catalog only stay in step while something checks them. The one-home rule needs a replay over the tree, in the shape this repo already uses for its other one-home rules, or the fourth copy arrives unobserved.

## Acceptance criteria

- With no registry page, one project's map run makes `memory_project_list` return a row for that project whose page path `memory_read` opens.
- A second project's map run leaves the first project's row byte-identical, and the first project's answer still opens.
- After the backfill, every project page that exists has a row whose page path opens, and a second backfill commits nothing.
- A reader of the brief is told the map run writes the table and is never asked to edit it; the table's header says the row is a discovery aid and the page is the source.
- An indexer write of a page whose `verify:` line fails is refused, the refusal names the line and the observed detail, and the page on the branch is unchanged.
- The same page with a passing check writes, and the write reports each check's outcome.
- On a project in dry run a failing check is reported and the write still commits; once that project is enforced, the same page is refused.
- A `verify:` line naming an operation outside the catalog is refused with the catalog's own error, so there is one parser and no shell form reaches a page.
- A page whose only check cannot run is reported as unavailable, is not counted as a pass, and is not refused as a failure.
- A `script` check that outlasts the run's timeout is cut off and reported with that check, and the run still completes.
- A memory write by a role other than the indexer commits as it does today.
- The five operation names appear outside the catalog only where the reader's reference lives, so a renamed operation is edited twice and the brief needs no edit.

## Proof

Evidence is recorded in the task MRs, not here, but the epic fixes what counts.

- Registry: a map run against the fake memory repo, started with no registry page, then a `memory_project_list` call. Paste the committed table, the returned row, and a successful `memory_read` of its page. For byte identity, run the second project and diff the first row. One real project through the manual map job closes the loop.
- Backfill: the first run's commit and the second run's unchanged line or empty diff, plus the row count against the number of project pages.
- Checks: a fixture page with a failing `path-exists` is refused, with the line and detail in the refusal; the same page with a passing glob writes. A fixture line with an unknown operation shows the catalog's error text in the refusal, and a free-form command line is refused the same way. A slow `script` fixture ends with that check reported and the run still passing. An unavailable `pipeline-green` is reported as unavailable and the write is not refused. A developer's role-page write is asserted unchanged.
- Dry run on one real project: the run's output listing each check with its outcome and the number of checks run.
- One home: a replay over the tree finds the five operation names outside the catalog only in the skill.
- `npm test`, `npm run check:types` and `npm run lint` green on both task branches.

## Open decisions

None blocking the split. Which configuration carries the per-project dry-run switch, and where the run reads it, belongs to task 2 and does not change the boundary between the tasks. Switching the remaining projects from dry run to enforcement is an operational step after this epic, not work inside it.
