---
title: A map run registers its project in the registry table
status: "status::draft"
kind: task
parent: indexer-guarantees-kept-in-code
spec: indexer-guarantees-without-a-code-home
source_mr_iid: 300
split_from_mr_iid: 300
mr_iid: 394
---
# A map run registers its project in the registry table

**Outcome:** after a project's map run, a plain read of `shared/projects/index.md` through the memory layer returns a row for that project whose page path opens with the same read and whose summary comes from the page; other rows keep their exact text; one backfill registers every existing project page the forge still knows and names the rest; the brief, the skill and the table header all say the map run writes the table.
**Spec:** [SPEC.md](../../../specs/indexer-guarantees-without-a-code-home/SPEC.md), user stories 1 and 2 and the "map job writes the registry row" decision.
**Parent epic:** [plan.md](../../epics/indexer-guarantees-kept-in-code/plan.md), task 1.

## Problem and evidence

The memory layer tells every role to read `shared/projects/index.md` as the
project list, and the file answers 404 on `slopkit/kit-memory-flat-wiki` while
53 `<slug>/index.md` project pages sit one directory away. A cross-project role
that follows the rule gets an empty or missing table and has to scan the wiki
by hand.

The pieces that would keep the rule exist and nothing runs them:

- [`src/indexer/registry.ts`](../../../src/indexer/registry.ts) renders, parses
  and upserts the table and derives a row's page path from the project path;
  only its own test imports it.
- [`src/cli/indexer-map.ts`](../../../src/cli/indexer-map.ts) publishes the
  code map and `meta.md` for a project to the flat wiki on every map run, and
  never touches the table.
- The registry module's header still says the table is "written by the
  indexer" and names `memory_read` and `memory_project_list`, neither of which
  a layer session has.
- [`src/runtime/daily-briefings.ts`](../../../src/runtime/daily-briefings.ts)
  tells the indexer session to "update this project's row in
  `shared/projects/index.md`", and
  [`src/skills/indexer/SKILL.md`](../../../src/skills/indexer/SKILL.md) tells it
  the same. No run has written a row, so the instruction has never been
  followed into a file.

Left as is, every reader of the rule finds no table, and the one module that
could build it stays dead code.

## In scope

- The map run writes its own project's row into `shared/projects/index.md` on
  the wiki the memory configuration resolves, in the same run that publishes
  the code map. The row carries the derived slug, the project path, the page
  path derived from that path (never passed), a one-line summary taken from the
  project's `index.md`, and the run's UTC date.
- The row write is evaluated on every map invocation, not only when the code
  map rebuilt, so a missing or stale row is restored when the commit has not
  moved. When the row already matches the file, the run commits nothing.
- Existing rows keep their exact text through any upsert. The header states
  that the row is a discovery aid, that the page is the source, and that the
  map run writes the table, without naming a tool a layer session does not
  have.
- A one-time backfill over the flat wiki writes a row for every existing
  `<slug>/index.md` page whose project the forge still knows. The project path
  comes from the forge's project list matched on the derived slug, not from
  splitting the slug, because `--` in a slug is ambiguous. Pages whose project
  the forge no longer knows, slugs matching more than one live project, and the
  loose files at the root of `shared/projects` get no row; the backfill names
  the skipped pages. Dry run is the default, `--apply` writes, and a second
  applied run commits nothing.
- The brief and the skill stop asking the session to edit the table and say
  the map run writes it. The operator-skills mirror of the indexer skill stays
  byte-identical to the source skill.

## Out of scope

- The check grammar and any write-time check on the indexer session; that
  belongs to the epic's second task.
- A lock on the table, or any change to the accepted race between two writers.
  The writer may narrow the window by reading and writing the table once; it
  builds no lock.
- Cleaning up the leftover `slopkit--dev-agency--test-*` pages, or rewriting any
  page other than the one table.
- Pulling project lists from a GitHub-hosted memory wiki for the backfill. The
  map run's own write follows whatever forge the memory configuration already
  resolves for publishing.
- Changing any other role's memory tools or any built-in `memory_project_list`
  for groups not on the layer.

## Risks and unknowns

1. **Re-rendering the whole table can rewrite an untouched row.** Parse and
   render normalise cells, and a row edited by hand or by an earlier tool may
   not round-trip byte-identically. Check: an existing table holding another
   project's row in a different spacing survives an upsert of a third project
   byte-identical. Fallback: replace the target row in place or append a sorted
   row, creating the full header only when the table is absent.
2. **The summary source can be empty or malformed.** On a first map run the
   page does not exist yet, and a page may lead with frontmatter, a heading, a
   table or a pipe. Check: a map run with no page writes a row with an empty
   summary; a page whose lead holds a pipe, backticks and soft line breaks
   produces a one-line summary that parses back unchanged. Fallback: empty
   summary rather than invented text.
3. **The rebuild gate returns before any write.** The map job returns early
   when the last commit matches, so a registry write placed behind the gate
   never restores a missing row. Check: delete the row, rerun the map on an
   unchanged commit, and the row returns; rerun again with the row present and
   nothing is committed.
4. **A slug does not reverse to a project path, and the forge list can fail.**
   Matching 53 pages against live projects needs a paginated group listing
   including subgroups, and a 403 or 500 from the forge must not read as "every
   project is gone". Check: a listing failure exits non-zero with a named error
   and registers nothing; a slug matching two live projects is named and gets no
   row. Fallback: the operator reruns with a token that can list the group.
5. **Wiki directory names are input to the table.** A crafted directory under
   `shared/projects` must not produce a row whose page path escapes its
   directory. Check: only directory names equal to the derived slug of a live
   forge project are registered, and the row's page path is derived from the
   forge path, never copied from the directory name.
6. **Two map runs can still clobber each other's row.** Accepted by the epic.
   The row write reuses the memory repo's rebase-and-retry push; the check is
   that no lock is introduced and a run with an unchanged row commits nothing.
7. **The map run goes before the session.** The row can point at a page the
   same run's session writes minutes later; a second writer is not the fix. The
   header calls the row a discovery aid so a missing page reads as not written
   yet.

## Dependencies

None. Task 2 touches the indexer session's write path and this task touches the
CI map job and its prose; either lands first. The backfill is a one-time run
against the live wiki after this MR merges, not a dependency on another MR.

## Approach

The registry module is the single home for the table's shape, header and row
derivation; both the map run and the backfill go through it, so the row a map
run writes and the row a backfill writes cannot differ. The header text lives
there too, so the tests and the reader see one copy.

The map run already resolves the memory wiki, reads `meta.md`, writes its pages
and pushes once. The row write joins that path: it reads the current table (a
missing table is a new one), upserts the row for this project with the run's
UTC date and the page's lead paragraph as summary, and commits it with the
map's pages so a project is still never half-published. The rebuild gate
stays around the map build only; the registry step runs on every invocation
and the push layer's clean-tree check keeps an unchanged row from committing.
A first-run project has no page yet, so its row has an empty summary until the
next map run reads one.

The backfill is a one-shot script in the repo's existing backfill shape: dry
run by default, `--apply` to write, a closing count line, non-zero exit when
something could not be resolved. It reads the wiki page directories, gets the
group's live projects from the forge in one paginated listing, matches by
derived slug, and applies all new rows in one commit. A page's `updated` cell is
the page's last change date in the wiki clone, falling back to the backfill's
UTC date. Rejected: splitting each slug into a path, which guesses wrong at
every `--`.

The prose change is the same sentence in the brief and the skill: the map run
writes the table, the page is the source. The skill keeps the reader's
reference; the mirror is regenerated from it rather than edited by hand.

## Acceptance criteria

- Given a flat wiki with no `shared/projects/index.md` and a project whose
  `index.md` page exists, when its map run completes, then a plain read of
  `shared/projects/index.md` returns a header and one row with the derived
  slug, the project path, the derived page path equal to the existing page,
  the page's lead as summary, and the run's UTC date; reading the page path
  returns the page.
- Given a table with another project's row, when a second project's map run
  completes, then the first row's text is unchanged byte for byte and both page
  paths open.
- Given a project whose code map is already built for the current commit and
  no row in the table, when the map run executes, then the row is written; a
  third run with the row present commits nothing.
- Given a project with no `index.md` page yet, when its map run completes, then
  its row exists with an empty summary and the updated date; once the page
  exists and the map runs again, the summary becomes the page's lead.
- Given a page whose lead contains a pipe, backticks and line breaks, the row's
  summary is one line and parses back to the same text; the row never breaks
  the table.
- The header says the row is a discovery aid, the page is the source, and the
  map run writes the table; it names no tool that a layer session lacks.
- The brief and the skill no longer ask the session to edit the table, say the
  map run writes it, and the operator-skills mirror matches the skill byte for
  byte.
- Given the wiki with existing `<slug>/index.md` pages, two loose root files,
  and pages for projects the forge no longer knows, when the backfill runs
  without `--apply`, then it writes nothing and reports the rows it would write
  and names the pages it would skip. With `--apply`, every page whose project
  the forge resolves gets a row whose page path opens, loose files and dead
  projects get no row and are named, a slug matching two live projects gets no
  row and is named with both candidates, and a second `--apply` commits
  nothing.
- Given a forge listing that answers 403 or 500, the backfill exits non-zero
  with a named error, writes nothing, and does not report live pages as
  unknown projects.
- Every registered row's page path is derived from its project path, never
  taken from the wiki directory name; a directory name that does not match a
  live project's derived slug is skipped and named.

## Proof

- Unit tests around the registry module: header text, upsert keeps an
  untouched row byte-identical, summary with a pipe, backticks and line breaks
  round-trips, page path derived rather than accepted.
- Map step tests against the fake memory repo the memory tests already use: a
  first run creates the page set and the table in one commit on the configured
  wiki; a second project leaves the first row byte-identical; an unchanged
  commit with a missing row restores the row and leaves a clean tree otherwise;
  a project with no page gets an empty summary and a later run with a page
  picks up its lead.
- Backfill tests with a fake forge listing (two pages, subgroups, pagination)
  and the fake memory repo: dry-run output, apply rows, skipped loose files and
  dead projects, ambiguous slug named, second apply reports no change and makes
  no commit, listing 403 exits non-zero.
- Real proof on the live flat wiki: the backfill dry-run output over
  `slopkit/kit-memory-flat-wiki` listing written and skipped counts (the four
  real projects plus whichever test projects still resolve, and the dead pages
  by slug), the applied commit in that wiki, a second run reporting no commit,
  then a layer read of `shared/projects/index.md` (`mcp__memory__read`) and a
  read of one returned page path. One real project through the manual
  `kit:indexer-map` job shows its row updated in a map commit.
- Prose: the brief and skill assertions in the existing test files, the
  operator-skills mirror check, and a tree search for "update this project's
  row" finding nothing.
- `npm test`, `npm run check:types` and `npm run lint` green, plus the repo's
  flake checks.

## Open decisions

None. The page's last wiki change date is the backfill's `updated` value, with
the backfill's UTC date as fallback; ambiguous slugs are named and skipped; the
backfill is a one-shot dry-run-by-default script run by a person after merge.
