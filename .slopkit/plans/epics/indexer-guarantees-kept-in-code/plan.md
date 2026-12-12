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

**Outcome:** `memory_project_list` answers every registered project from `shared/projects/index.md` with a page path that `memory_read` resolves, and every `verify:` line on a page the indexer writes is parsed and run by the indexer's own run against the closed catalog, with a failing check handed back to the session before the page commits.

**Spec:** `.slopkit/specs/indexer-guarantees-without-a-code-home/SPEC.md` (merged on !283).
**Delivery shape:** medium · epic + two tasks · two guarantees that neither block nor touch the other, each with its own end-to-end proof.

## Problem and evidence

`shared/projects/index.md` has never existed. `memory_project_list` (`src/memory/core.ts`) reads that path and answers `{ projects: [], error: "" }` on ENOENT, while 48 project pages sit under `shared/projects/<slug>/`. The renderer and row writer (`src/indexer/registry.ts`) are imported by their own test and nothing else, so a table can be rendered and no run renders it.

No page carries a check: `grep 'verify:'` over the 49 pages finds nothing, while the indexer brief requires one from the fixed catalog on every kept fact. The parser and runner (`src/indexer/verify.ts`) are imported by their own test and nothing else.

Both rules are a sentence in a briefing, which is why neither holds. The indexer task's plan recorded check execution as out of scope and the registry race as accepted (`.slopkit/plans/tasks/indexer-knowledge-base/plan.md`).

## What the epic delivers

- A project's map run writes its registry row, so a cross-project role gets a real list instead of an empty one and can go from a project path to its page without guessing a slug.
- The pages that exist today get rows once, so the reader is right before the check work starts.
- An indexer write of a page whose `verify:` line fails is refused, and the refusal names the line and what the check observed, so the session retires or repairs the entry instead of committing a claim that stopped being true.
- A page that passes writes as it does today, and the first run on a real project reports each check's outcome without refusing, so enforcement is switched on with evidence rather than blind.
- The check grammar is described once, so the brief, the skill, and the catalog cannot disagree about what a check is.

## Out of scope

- Backfill bounds, the map's extractor tiers, the eval harness, and the page layout.
- New check operations; the catalog keeps its five names.
- A lock on the registry page. Two runs can still clobber each other's row; that is the accepted race, and a writer may narrow the window but does not build a lock.
- Rewriting existing page content beyond the one backfilled row per project.
- The other built-then-unread helpers in the subsystem (project-path parsing, notes path, map module lookup). They are direct cleanup and need no plan.
- Architecture prose or diagrams in the wiki.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | A map run registers its project | — | `memory_project_list` returns a project after its map run, with a page path `memory_read` resolves; other rows are untouched; the pages that exist today are registered once |
| 2 | An indexer write runs the page's checks before it commits | — | a failing `verify:` refuses the write and names the line and its observed detail; a passing page writes; an unknown operation is refused by the catalog's own error |

Both start from `main` and share no page: the map run writes the registry row and its meta, the session writes knowledge pages and never the table. Either task can land first.

Task 1 in behaviour terms:

- The map run is the writer. Its row carries slug, project path, page path, summary, and the run's date. The summary may come from the page it points at and may be one run behind that page.
- The model stops writing the table: the brief and the skill say the row is written by the map run, and the skill's "update your row" instruction goes.
- The table's header says the row is a discovery aid and the page is the source.
- A one-time backfill over the pages that exist now writes their rows, so the list is real before the check work lands.

Task 2 in behaviour terms:

- Every `verify:` line on the page being written is parsed by the existing catalog and run by the existing runner, in the project's checkout.
- A failing check refuses the write and returns the failing line plus what was observed. The session can retire the entry to `history.md` or repair the line and write again; the run never drops the page silently.
- Dry run first: while a project's pages do not pass, the run reports each check's outcome and still commits; after a project passes, the same step refuses a failing check. Which project is in dry run is configuration, not a guess.
- A check that cannot run at all (no pipeline client, no manifest, no checkout) is reported as unable to run, not counted as a pass or a failure.
- The five operation names have one home, the catalog. The skill stays the reader's reference; the brief stops repeating the grammar.
- The run's timeout bounds a slow `script` check, reports it, and does not end the job.

## Risks that shape the split

1. **Enforcement sits on the page-write path, which is the session's only commit.** A refusal that loses the page is worse than a stale entry. Task 2 owns the rule that a refusal returns the line and leaves the previous page intact.
2. **No page carries a check today.** Task 2's first real proof needs a page that does, so its proof writes one check into a page rather than waiting for the daily run to grow one.
3. **The registry row can be one run stale, and two runs can clobber each other's row.** Accepted: the page header says the row is a discovery aid. Task 1 narrows the window only if that is free.
4. **`script` checks run the project's own manifest scripts with the job's trust.** The closed grammar and the timeout are the bound, and that trade is the spec's decision; task 2 must not widen the grammar to make a fact testable.
5. **The map run goes before the session.** A row written at map time can point at a page the same run's session has not written yet, which is a row with a missing page for minutes, not a wrong page. A second writer is not the fix.

## Acceptance criteria

- With the registry page absent, one project's map run makes `memory_project_list` return that project, and `memory_read` of the returned page path succeeds.
- A second project's map run leaves the first project's row byte-identical.
- After the backfill, every registered page path resolves, and a second backfill run produces no commit.
- The indexer's brief and skill no longer ask the session to edit the registry table, and the table's header says the row is a discovery aid and the page is the source.
- An indexer write of a page whose `verify:` line fails is refused, the refusal names the line and the observed detail, and the page's previous content is unchanged.
- The same page with a passing check writes.
- On a project in dry run the write succeeds and every check's outcome is reported; after enforcement is on for that project a failing write is refused.
- A `verify:` line naming an operation outside the catalog is refused by the catalog's own error, so there is one parser.
- A `script` check that runs past the run's timeout is cut off, reported, and does not end the job.
- Outside the catalog, the five operation names appear only where the reader's reference lives.

## Proof

- Registry: a map run with the registry header absent, then a `memory_project_list` call; paste the returned row and a successful `memory_read` of its page. Byte identity: run for a second project and diff the first row.
- Backfill: run twice; show the first commit and the second run's empty diff or no-commit line.
- Checks: a fixture page with a failing `path-exists` is refused, with the line and detail in the refusal; the same page with a passing glob writes. An unknown operation shows the catalog's own error in the refusal. A slow `script` fixture ends with that check reported and the run still passing.
- One real project in dry run: the run's output lists each check with its outcome.
- `npm test`, `npm run check:types`, and `npm run lint` green.

## Open decisions

None blocking the split. The switch from dry run to enforcement is per project and part of task 2; switching the remaining projects on is an operational step, not new work.
