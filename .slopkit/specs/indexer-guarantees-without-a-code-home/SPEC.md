---
title: The knowledge base's registry and check lines have no code home
kind: spec
mr_iid: 283
---
# The knowledge base's registry and check lines have no code home

## Problem

The indexer shipped with two promises that no code keeps. The wiki holds 49 project
pages, and neither the page that makes them findable nor the check line that makes
them trustworthy is ever written.

- **The registry page does not exist.** `memory_project_list` reads
  `shared/projects/index.md` (`src/memory/core.ts:193`), and the file has never existed
  in the wiki. `git -C .kit-memory log --all -- shared/projects/index.md` is empty, and
  a `memory_read` of that path answers ENOENT. Every session that calls
  `memory_project_list` gets `[]` while 48 project pages sit one directory away. The
  indexer's brief tells the model to "update this project's row in
  `shared/projects/index.md`" (`src/runtime/daily-briefings.ts:63`), and nothing else
  writes it.
- **The page's writer is unread code.** `src/indexer/registry.ts` exports
  `upsertRegistryEntry` and `registryEntry` (`:89`, `:104`) to build a row and insert it
  into the table. Their only caller is `registry.test.ts`. The reader half,
  `parseProjectRegistry` and `renderProjectRegistry`, is live through
  `memory/core.ts`.
- **No page carries a check.** The brief requires "every fact, known issue, and runbook
  command you keep must have a check from the fixed catalog (`path-exists`,
  `path-gone`, `grep`, `script <name>`, `pipeline-green`)". Across the 49 pages,
  `grep -r 'verify:'` finds nothing. The catalog that would parse and run those lines is
  `src/indexer/verify.ts` (239 lines plus 150 of tests), and nothing outside its own test
  imports it. The spec's own testing decision says the catalog is table-tested per
  operation (`SPEC.md:228`); the table tests a runner no production path calls.

So the two rules that make the knowledge base worth reading live in prose, and the code
that could enforce them is dead. A maintainer reading `verify.ts` sees a closed catalog
that promises "the model never supplies a command line"; a maintainer reading the tree
finds that every check today is a command line the model runs itself. Nobody can tell
from the tree which statement is true.

## Why this is planned work, not a tidy

The indexer task's plan already records the choice as out of scope: "Enforcing backfill
bounds and per-run check execution in code; the skill states both"
(`.slopkit/plans/tasks/indexer-knowledge-base/plan.md:94`). Reversing that is a decision
about what the system may write, not a move: a page whose check fails would be refused,
a registry row would appear where today there is none, and `script <name>` runs project
code inside the job. The janitor does not make that call alone.

The registry has a second recorded decision it must respect: two sessions rewriting one
table in the same hour can drop each other's row, accepted because it self-heals
(`plan.md:118`). A writer in code can narrow that window, but the spec cannot assume it.

## What the decision is

Two questions, one per guarantee. Each answer names its owner and its check.

1. **Who writes a project's registry row?**
   - (a) The map job writes it, in the same commit as the map pages. It already holds
     the project path, the commit and the date; `registryEntry()` derives the page path
     and `upsertRegistryEntry()` inserts the row. Cost: the map runs before the session,
     so the summary it can write is the previous run's or a mechanical one, and the row
     is only as good as the page it summarised yesterday.
   - (b) A memory tool writes it when the session updates its page (`memory_project_register`,
     one row, never the whole table). Cost: one more tool in the indexer's ACL row, and
     the session must call it on every page change.
   - (c) The page stays model-written and the reader stops pretending otherwise: delete
     `registry.ts`'s writer and the brief's "update this project's row" line, and give
     `memory_project_list` a directory walk instead of a table read.

2. **Who runs a page's check?**
   - (a) A step in the indexer job loads the pages, parses every `verify:` line with
     `parseVerify`, runs `runVerify`, and refuses a commit that names a failing check.
     This is the behavior the indexer spec promises ("All pages of a run commit together,
     after the link and check pass", `SPEC.md:209`), and it makes the closed catalog the
     one grammar. Cost: a failing check now blocks a page that already contains true
     content, and `script <name>` runs the project's own code with the job's trust.
   - (b) Delete `verify.ts` and its tests, and say in the skill that the model runs the
     check with its own shell and the grammar is advisory. Cost: the injection protection
     the module documents is retracted, and the grammar's three copies (brief, skill,
     code) become two copies of prose.

Either way the vocabulary gets one home: one module the skill and brief refer to, or one
skill section the code no longer restates. A half answer, code that parses a grammar no
page uses, is what exists now and costs every reader a paragraph of doubt.

## Migration order

1. Decide (1) and (2) in the spec review. One task per guarantee; neither blocks the
   other.
2. The registry row first, because it is the cheap one and it has a reader waiting. A
   run over the 48 existing pages backfills the table once, so `memory_project_list`
   answers with real rows before the second task starts.
3. Then the check executor, if (2a) is chosen: parse and run first on a dry-run mode that
   prints the outcome, wire the refusal only after one project's pages pass, and keep the
   grammar unchanged. If (2b) is chosen, the lesson is deletion plus one skill paragraph.
4. Retire the unread leftovers with the task that loses them: `projectFromMemoryPath`,
   `projectNotesPath` and `map.moduleFor` have no caller either, and the sibling refactor
   MR already deletes `SOURCE_EXTENSIONS`, `projectHistoryPath` and `renderMeta`.

## Proof

- A run after the change: `memory_project_list` returns the 48 rows with page paths that
  resolve, `git log` shows the registry page's first commit, and a second project's run
  leaves the first row byte-identical.
- For (2a): a fixture page carrying a failing `path-exists` is refused with a line that
  names the check, and the same page with a passing check commits. `verify.test.ts`'s
  refusal cases keep passing; a new test proves the job calls the parser rather than a
  second copy of it.
- One home, checked the way this repo checks its other one-home rules: a replay over the
  tree shows the five operation names outside the chosen module only in the skill, and no
  second parser exists.
- The existing checks stay green: `npm test`, `npm run check:types` and `npm run lint` in
  `devenv shell`. On `5d4eb1b` they were 168 files / 2192 tests, 0 errors, 0 warnings.

## Out of scope

- Backfill bounds, the map's extractor tiers, the eval harness and the page layout.
- New check operations. The catalog stays the five names it has.
- The registry race itself. If the chosen writer makes it narrower, say so in the task
  plan; do not build a lock.
- Any page content that already exists. A backfilled row describes the page as it is.

## Risks

- **A registry summary is stale by construction** when the map job writes it. The row's
  third column is a discovery aid, not a claim, and the page is opened anyway; say that
  in the brief rather than let a reader trust yesterday's line.
- **A check executor turns page content into commands.** `script <name>` is bounded to a
  manifest script name and `runVerify` has a timeout, but the job's trust is now the
  page's trust. The refusal tests plus one deliberately slow script are the proof it
  cannot outlast the job.
- **A failing check blocks a true page.** An entry whose check broke because a file moved
  is a retire, not a page failure; the job must report the check and let the session
  retire it rather than discard the run. Name that in the task plan.

## Related, deliberately not in this spec

`src/indexer/verify.ts` is not the only built-then-unread piece in the subsystem: the
registry writer and the map helpers listed above share the shape. This spec takes the two
that carry a promise readers act on. The rest is direct-lane cleanup and needs no plan.
