---
title: The knowledge base's registry and check lines have no code home
kind: spec
mr_iid: 283
---
# The knowledge base's registry and check lines have no code home

## Problem Statement

The wiki holds 49 project pages, and the two rules that make them findable and
trustworthy are prose no code keeps.

- **The registry page has never existed.** [`memory_project_list`](../../../src/memory/core.ts)
  reads the table at `shared/projects/index.md`; a read of that path answers ENOENT
  and the wiki's history has no commit for it, so every cross-project session gets an
  empty list while 48 pages sit one directory away. The indexer's brief tells the
  session to update the row, and the code that could build one
  ([`registry.ts`](../../../src/indexer/registry.ts)) is imported only by its own test.
- **No page carries a check.** Across the 49 pages, `grep 'verify:'` finds nothing,
  while the brief requires a check from the closed catalog on every kept fact. The
  parser and runner that would execute one ([`verify.ts`](../../../src/indexer/verify.ts))
  are imported only by their own test.

So the rule that makes a page reachable and the rule that makes it testable are both a
sentence in a briefing. A maintainer reading the modules sees a designed catalog and a
designed row whose promises nothing observes; a maintainer reading the pages sees
neither. The indexer task's plan recorded per-run check execution as out of scope and
the registry race as accepted
([`plan.md`](../../plans/tasks/indexer-knowledge-base/plan.md)). Reopening the first is
a decision about what the system may write, not a tidy.

## Solution

Each guarantee gets one home. The map job writes a project's registry row as part of
the run, so `memory_project_list` returns real pages and a cross-project role stops
scanning the wiki by hand. Every kept fact's `verify:` line is parsed and run by the
indexer against the one closed catalog; a failing check comes back to the session,
which retires or repairs the entry before the page commits. The brief, the skill, and
the code describe the grammar once. If the owner would rather drop a guarantee than
keep it, the module and its prose are deleted together, not left half-true.

## Delivery shape

- Size: medium
- Shape: epic+tasks
- Rationale: two independent guarantees, each an end-to-end behaviour with its own
  proof; either collapses to one task if the owner takes the deletion path (see Further
  Notes).

## User Stories

1. As a role starting work on a project, I want `memory_project_list` to name every
   project's page, so I can find the knowledge base without guessing a path.
2. As the operator or another cross-project role, I want a project's page and its
   one-line summary returned from the project's path, so I can open the right page
   quickly.
3. As a maintainer, I want a page's `verify:` line executed on the indexer's run, so a
   fact that stopped being true is caught instead of read and trusted.
4. As an indexer session, I want a failing check returned to me before the page
   commits, so I can retire the stale entry instead of losing the run.
5. As a reader of the brief or the skill, I want one description of the check grammar,
   so the copies cannot disagree about what a check is.

## Implementation Decisions

Proposed here; the owner confirms or corrects in review (Further Notes).

- **The map job writes the registry row.** It already holds the project path, the
  commit, and the date, so no model step and no new tool is needed. The row's summary
  may be one run behind the page it points at; the page header says the row is a
  discovery aid and the page is the source.
- **One writer for the table.** Only the map step writes it; the model never edits it,
  and the brief stops asking the session to. `memory_project_list` keeps reading the
  table rather than walking directories, because a slug cannot be reversed into a GitLab
  path and cross-project roles ask by path.
- **The indexer runs the checks it writes.** Before a run commits its pages, every
  `verify:` line is parsed by the one catalog and run by the one runner. A failing check
  refuses the commit and returns the line and its observed detail to the session.
- **A failed check is a retire signal, not a lost run.** The session retires the entry
  to `history.md` or repairs it and writes again; the job never silently drops a page
  the model cannot inspect.
- **The catalog stays closed.** The five operations are unchanged; no new operation and
  no free-form command line.
- **The grammar has one home.** The skill points at the catalog's operations; the brief
  does not repeat them, so a reworded operation is edited once.
- **A one-time backfill registers the existing pages.** The first run over the 48
  existing pages writes their rows, so the reader answers with real data before the
  check work starts.

## Testing Decisions

Observe at the seam the production path uses, and prefer the fake memory repo and the
catalog's table tests that already exist.

- The registry writer is tested through the map step's output against the fake memory
  repo: a row appears for the project, and a second project's run leaves the first row
  byte-identical.
- The check executor is tested with a fixture page whose `path-exists` fails: the write
  is refused with a line naming the check, and the same page with a passing check
  writes. A test proves the job calls the catalog parser rather than a second copy by
  asserting the catalog's own error for an unknown operation reaches the refusal.
- The catalog's existing refusal table (unknown operation, path escaping the checkout,
  unknown script name) stays green; a deliberately slow script proves the run's timeout
  bounds the check without ending the job.
- The one-home rule is checked the way this repo checks its others: a replay over the
  tree finds the five operation names outside the catalog only in the skill.
- Backfill proof: one run over the existing pages yields rows whose page paths resolve;
  a second run is byte-identical.

## Out of Scope

- Backfill bounds, the map's extractor tiers, the eval harness, and the page layout.
- New check operations; the catalog keeps its five names.
- The registry race between two runs. If the chosen writer narrows the window, say so in
  the task plan; do not build a lock.
- Rewriting existing page content beyond the one backfilled row per project.
- The other built-then-unread helpers in the subsystem (project-path parsing, notes
  path, map module lookup); they are direct cleanup and need no plan.
- Architecture prose or diagrams in the wiki.

## Further Notes

### The two decisions the owner must settle

1. **Who writes the registry row?**
   - *Recommended: the map job*, because it holds the project path and needs no model
     cooperation. Cost: a summary one run stale.
   - *Rejected: a memory tool the session calls.* It keeps the summary current but makes
     the row depend on the model remembering one more call, which is the failure this
     spec exists to remove.
   - *Rejected: delete the writer and walk the directory in the reader.* Cheapest, but a
     slug cannot be reversed into a GitLab path, so a cross-project role asking by path
     loses the mapping, and the one-line summary disappears from discovery.

2. **Who runs a page's check?**
   - *Recommended: the indexer job*, because the brief already requires the check, the
     catalog is built and tested, and a check printed but never run is worse than none.
     Migrate through a dry run that prints outcomes, then enforce.
   - *Rejected: delete the catalog and say the model runs its own command.* This retracts
     the injection protection the module documents and leaves page text driving a
     free-form shell, which is the unsafe version of the same behaviour.

If the owner takes both deletion paths, the delivery shape becomes one task; retype this
MR rather than splitting.

### Constraints

- The registry row must respect the recorded race decision: two runs can still clobber
  each other's row, accepted because it self-heals and a miss degrades discovery, not
  correctness. A code writer may narrow the window; a lock is out of scope.
- `script` checks run the project's own manifest scripts with the job's trust. The
  catalog's closed grammar and the timeout are the bound; the page's trust becomes the
  job's trust, and that is the trade this decision accepts.
