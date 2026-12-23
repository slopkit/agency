---
title: A registry row and a check line that the code keeps
status: "status::ready"
kind: epic
spec: indexer-guarantees-without-a-code-home
source_mr_iid: 283
split_from_mr_iid: 283
mr_iid: 300
---
# A registry row and a check line that the code keeps

**Outcome:** A flat-wiki role that reads `shared/projects/index.md` finds a row for every project, with a page path the same read tool opens, and every `verify:` line on a page an indexer session writes is parsed and run by that session against the closed catalog before the write reaches the mem service, with a failing check handed back to the session and no wiki commit made.

**Spec:** `.slopkit/specs/indexer-guarantees-without-a-code-home/SPEC.md`, merged on !283.
**Delivery shape:** medium · epic plus two tasks · two guarantees that neither block nor touch the other, each end to end with its own proof.

The spec's user story 1 names `memory_project_list` and `memory_read`. Production no longer has either: the group runs on the memory layer, where the layer rule says there is no `memory_project_list` and the wiki is read with the mem service's tools. This plan keeps the spec's decisions and carries them onto the layer; where its wording and the spec's differ, the layer reading is what ships.

## Problem and evidence

The earlier draft of this epic measured agency's built-in memory tools against `slopkit/kit-memory`. Production stopped using both, so the evidence was redone against the memory layer and `slopkit/kit-memory-flat-wiki` on 2026-12-23.

- **The slopkit group is on the layer.** The group variable `KIT_MEMORY_LAYER_GROUPS=slopkit` puts every gated session on the mem service, so Flue roles get `mcp__memory__read`, `mcp__memory__write`, `mcp__memory__search` and `mcp__memory__list` instead of agency's `memory_*` tools. `createToolsForRole` skips the built-in memory tools when `memoryLayerFromEnv` sees the layer. The layer rule in `src/agents/shared.ts` says so outright: "There is no `memory_project_list`: read `shared/projects/index.md`, the table it returned."
- **The live wiki is `slopkit/kit-memory-flat-wiki`.** It took 20 commits between 2026-12-22 and 2026-12-23, so it is being written today. `slopkit/kit-memory`, where the spec counted its 48 pages, has had no commit since 2026-12-10.
- **The flat wiki has 53 project pages and no registry.** `shared/projects/` holds 53 directories, each with an `index.md`, named by `projectSlug`, so `slopkit/agency` is `shared/projects/slopkit--agency/index.md`. Two loose files sit at the root of `shared/projects`, `slopkit-rig.md` and `slopkit-rig-ci-runners.md`, and are not `<slug>/index.md` pages. `shared/projects/index.md` answers 404.
- **Most of those pages are leftovers.** 49 of the 53 are `slopkit--dev-agency--test-*` pages; the real projects are `slopkit--agency`, `slopkit--cram`, `slopkit--rig-analytics` and `slopkit--ui`. Of two test pages sampled, one project still resolves on the forge and one answers 404.
- **No page carries a check.** A blob search over the flat wiki for `verify: path-exists`, `verify: script`, `verify: grep` and `verify: pipeline-green` returns nothing. The parser and runner in `src/indexer/verify.ts` are still imported only by their own test, as is `src/indexer/registry.ts`.
- **The rule lives in three prose places, and two of them are wrong.** The daily brief names the five operations inline and tells the session to update its row in `shared/projects/index.md`. `src/skills/indexer/SKILL.md` has a "Checks" list, a "The registry" section that tells the session to edit the table, and a line that credits the map job with running the checks, which no job does.
- **The map job already writes to the flat wiki.** `kit:indexer-map` and the map step of `kit:indexer-review` run `src/cli/indexer-map.ts` in CI, where `CI_PROJECT_PATH` and `CI_PROJECT_NAMESPACE` are set. It resolves its memory project through `memoryConfigFromEnv` and `memoryProjectFromEnv`, which on the layer is `kit-memory-flat-wiki`, so a row written there lands where the mem service serves the wiki from.

## The layer and the tiered system

- The mem service is agency's `layers/memory-flat-wiki`, composing `slopkit/mem` at `mem-v0.4.1`, running next to Flue in the session. It pulls before every call and commits and pushes after it, under its own lock. One service and one `write` tool serve every layer role and both memory systems, which is why a check cannot be dropped into it for the indexer alone.
- A flat-wiki role reads `shared/projects/index.md` as plain markdown and opens the page path in a row with the same read tool. The table's shape therefore has to read well as markdown, and both readings of it, the built-in `memoryRead` on non-layer groups and the mem service on the layer, see one file on one wiki.
- On a tiered project, `slopkit/agency` is in `KIT_MEMORY_TIERED_PROJECTS`, every role except steward, indexer and operator runs mem's tiered system: notes through `write`, `supersede`, `forget`, `recall`, `grep` and `history`, and the layer rule says there are no wiki paths there.
- The indexer is in `FLAT_WIKI_ROLES`, so `memoryBackendCreateEnv` sends the indexer, the steward and the operator to the flat wiki even on a tiered project. That is why `shared/projects/slopkit--agency/index.md` exists on the flat wiki today, and why a tiered project still gets a page and a registry row.
- The tiered system is therefore out of scope by construction: its roles have no path reads and write no pages, so it has no registry and no check lines, and this epic changes nothing about it. Cross-project discovery from inside a tiered session is not part of this work; the roles that can use the registry are the flat-wiki roles, the steward, the indexer, the operator, and any role in a group not on the layer.

## What the epic delivers

- A flat-wiki role that reads `shared/projects/index.md` through the layer finds a row for every registered project, and the page path in a row opens with the same read tool.
- The map run writes the row on the run that maps the project, so the table appears without the model remembering a step.
- The table's header says the row is a discovery aid and the page is the source, so a summary one run behind the page reads as what it is.
- An indexer write of a page whose `verify:` line fails never reaches the mem service. The session gets the line and what the check observed as the tool result, and no commit appears on the flat wiki.
- A page whose checks pass is written through the mem service exactly as today.
- A check that cannot run is reported as unavailable. It is not a pass, it is not reported as verified, and it does not refuse the write.
- Enforcement arrives through a dry run per project. On a project in dry run the session sees every check's outcome and the page still writes; on an enforced project the same page is refused. Which state a project is in is configuration, not a guess.
- The check grammar has one prose home, the skill, one code home, the catalog, and the operator-skills mirror of the skill stays in step with it.

## Out of scope

- Any change to `slopkit/mem`, the mem service, or `slopkit/rig`. The check runs in agency.
- The tiered system, its notes, and cross-project reads from a tiered session.
- Deleting the built-in memory tools or `memory_project_list` for groups that are not on the layer. They stay as they are and no layer session sees them.
- New check operations. The catalog keeps its five names, and no free-form command line enters the grammar.
- A lock on the registry page. Two writers can still clobber each other's row; that is the accepted race, and a writer may narrow the window but does not build a lock.
- Installing project dependencies in the indexer session so a `script` check can run a build.
- Changing what any other role's memory write does.
- Cleaning up the 49 leftover test-project pages, or rewriting existing page content beyond the one backfilled row per project.
- The other built-then-unread helpers in the indexer subsystem. They are direct cleanup and need no plan.

## Tasks and order

| # | Task | Blocked by | Delivers |
| --- | --- | --- | --- |
| 1 | A map run registers its project | — | a plain read of `shared/projects/index.md` returns a row for the project after its map run, its page path opens with the same read, other rows stay untouched, and the pages that exist today are registered once |
| 2 | An indexer write runs the page's checks before it reaches the wiki | — | a failing `verify:` refuses the write in the session before the mem service is called, names the line and its observed detail, and leaves no commit; a passing page writes; an operation outside the catalog is refused by the catalog's own error |

Both start from `main`. The map run writes the registry row, the code map and `meta.md`; the session writes knowledge pages and never the table. Neither depends on the other and either can land first.

Task 1 in behaviour terms.

- The map run is the writer. It runs in CI with the project path in its environment and already writes into the flat wiki, so it writes the row into `shared/projects/index.md` in the same run that maps the project.
- The row carries the slug, the real GitLab project path, the page path derived from that path, a summary, and the run's date. The page path is derived, never passed, so a run cannot register a row whose page could not exist.
- The summary comes from the page the row points at and can be one run behind it. That is acceptable because the header says so.
- The table's header states that the row is a discovery aid and the page is the source, and says the map run writes it.
- The session stops writing the table. The brief's "update this project's row" goes, and the skill's "The registry" says the map run writes it. The skill has a generated mirror under `layers/operator-skills/local/indexer/`, and the existing test keeps the two copies in step.
- A one-time backfill writes a row per existing `shared/projects/<slug>/index.md` page. The project path comes from the forge's project list matched on the derived slug, not from splitting the slug, because `--` in a slug is ambiguous. A page whose project the forge no longer knows gets no row and is named in the backfill's output. The two loose files at the root of `shared/projects` are not project pages and get no row. A second backfill commits nothing.

Task 2 in behaviour terms.

- The check runs in the indexer session, in the write tool agency mounts for that session, before any call reaches the mem service. It is a seam agency owns: the indexer agent mounts the mem tools itself and can mount its own tool instead of mem's `write`.
- It is not in mem or in rig. `slopkit/mem` is another repo, its `write` is shared by every conversation role, and it holds the wiki clone, not the project tree a check has to read. It is not a post-session step either: mem commits on every write call, so a later step could only report a page that is already committed, and the spec's decision is a refusal before commit. This is not a cross-repo task.
- The indexer session keeps no unguarded write. If mem's raw `write` stays mounted beside the checked one, the check is advisory and a model that calls the raw tool commits anything. The brief and the skill name the tool the indexer actually has.
- The check reads the incoming content and path before the write is forwarded, so a refusal leaves nothing in the flat wiki and nothing in the session's own clone. It applies to the project pages an indexer session writes, the pages under `shared/projects/<slug>/`. The registry table, the code map, `meta.md` and the indexer's role pages are not checked.
- The checks run in the session's checkout: the indexer session clones the project's default branch at depth 1 at create, and the session image carries `rg`, `node`, `npm` and `glab`. The run names the commit it read. The project path and namespace come from the session context, because the agent-server process sees them empty in its own environment.
- A failing check returns the failing line and what was observed as the tool result, and the session can retire the entry to `history.md` or repair the line and write again. The run never drops the page silently.
- A passing page is written through the mem service as it is today, and the result reports each check's outcome and how many checks ran.
- Dry run per project: a failing check is reported and the page still writes. Enforced: the same page is refused. The switch is read in the indexer session and is configuration per project.
- A check that cannot run is reported as unavailable, never a pass, and it does not refuse the write.
- The run's timeout bounds a slow `script` check, reports it with that check, and does not end the run.
- The five operation names have one code home, the catalog. The brief stops repeating the grammar, and the skill keeps the reader's reference. The skill's sentence that credits the map job with running checks now names the indexer run.
- A write by any other role is untouched: the steward and every other layer role still mount mem's `write` directly, the operator's adapters are unchanged, and the automatic run timeline is agency's own writer rather than the model's write tool.

## Risks that shape the split

1. **Enforcement sits on the session's write tool, and a second write tool defeats it.** A refusal that loses the page is worse than a stale entry, and a check standing beside an open raw write is a suggestion. Task 2 owns both: the refusal happens before the mem call, and the indexer has one write path. The proof names the indexer's mounted tools.
2. **A project can pass vacuously.** No page carries a check on the flat wiki today, so "no check failed" is also true of a project where zero checks ran. The run reports how many checks it ran, and task 2's proof writes one check into a page rather than waiting for the daily run to grow one.
3. **`script` checks run in a clone with no installed dependencies.** The session image has `rg`, `node`, `npm` and `glab`, but the depth-1 clone has no `node_modules` or project toolchain, so a manifest script that needs its dependencies fails for that reason and is reported as a failed check, truthfully. Dry run is where a project sees this before enforcement, and installing dependencies in the session is out of scope.
4. **The session process does not see the project in `process.env`.** Rig resolves a layer's context env once at service start, before the trigger lands, so `CI_PROJECT_PATH` and `CI_PROJECT_NAMESPACE` are present but empty in the agent-server process while `~/context.json` carries them. Anything in task 1 or task 2 that needs the project path has to take it from the context, not from the environment.
5. **The checks read the session's clone, not the pipeline checkout.** A fact true only on an unmerged branch fails, which is correct, but the run has to say which commit it read so a reader can tell a stale fact from a stale checkout.
6. **`verify:` lines are model-authored text that now drives commands in the session.** `path-exists`, `path-gone` and `grep` spawn `rg`, `script` runs `npm run <name>` from the project's manifest, and `pipeline-green` queries the forge. The closed grammar and the timeout are the bound and task 2 must not widen them. The denial proof is a page carrying a free-form `verify:` line being refused by the catalog's own error.
7. **The registry row can be one run stale, and two writers can clobber each other's row.** Accepted: the header says the row is a discovery aid. The map job and the mem service already push to the same wiki with retry, and this epic adds no third writer.
8. **The backfill faces 49 leftover test-project pages.** Most of the pages that exist today describe deleted or archived test projects, and a slug does not reverse to a project path. Task 1 asks the forge which projects still exist, registers those, and names the skipped pages, so the table opens with the four real projects plus whichever test projects are still live.
9. **The map run goes before the session.** A row written at map time can point at a page the same run's session has not written yet, a missing page for minutes rather than a wrong one, and a second writer is not the fix.
10. **The prose drifts back to three copies.** The brief, the skill and the catalog only stay in step while something checks them, and the skill has a second generated copy. The one-home rule needs a replay over the tree, in the shape this repo already uses, or the fourth copy arrives unobserved.

## Acceptance criteria

- With no registry page on `slopkit/kit-memory-flat-wiki`, one project's map run makes a plain read of `shared/projects/index.md` through the layer return a row for that project, and reading the page path in that row returns the page.
- A second project's map run leaves the first project's row byte-identical, and its page path still opens.
- The map run's registry write lands on `slopkit/kit-memory-flat-wiki`, the repo the mem service serves, and not on another wiki.
- After the backfill, every `<slug>/index.md` page whose project the forge still knows has a row whose page path opens, the pages whose project is gone are named and not registered, the two loose files at the root of `shared/projects` are not registered, and a second backfill commits nothing.
- A reader of the brief is told the map run writes the table and is never asked to edit it; the skill's registry section says the same; the table's header says the row is a discovery aid and the page is the source.
- An indexer session's write of a page whose `verify:` line fails is refused before the mem service is called, the refusal names the line and what the check observed, no commit appears for that page on the flat wiki, and the page's content is unchanged.
- A page with a passing check is written and committed through the mem service as today, and the result reports each check's outcome and how many checks ran.
- The indexer session has no second, unchecked way to write a wiki page; the write tool it has is the checked one, and its brief and skill name that tool.
- On a project in dry run a failing check is reported and the page still writes; once that project is enforced the same page is refused.
- A `verify:` line naming an operation outside the catalog, including a free-form command line, is refused with the catalog's own error, so there is one parser.
- A page whose only check cannot run is reported as unavailable, is not counted as a pass, and is not refused as a failure.
- A `script` check that outlasts the run's timeout is cut off and reported with that check, and the run still completes.
- A memory write by a role other than the indexer, the steward for instance, still reaches the mem service and commits as it does today.
- The five operation names appear outside the catalog only where the reader's reference lives, and the skill's mirror under `layers/operator-skills` matches it.
- On a tiered project the indexer still writes its page and row to the flat wiki, and no tiered role's tools or behaviour change.

## Proof

Evidence is recorded in the task MRs, but the epic fixes what counts.

- Registry: run the map job against the flat wiki with no `shared/projects/index.md`, then paste the commit in `slopkit/kit-memory-flat-wiki`, a plain `mcp__memory__read` of `shared/projects/index.md` from a layer session, and a `mcp__memory__read` of a page path from the returned row. For byte identity, run the second project and diff the first row. One real project through the manual `kit:indexer-map` job closes the loop.
- Backfill: the first run's commit, the row count against the pages whose projects still exist, the named skipped pages, and the second run's unchanged line or empty diff.
- Checks: in a session clone, a fixture page with a failing `path-exists` gives a refusal naming the line and detail, and the flat wiki clone shows no commit for that path and the file byte-identical. The same page with a passing check commits. A line with an unknown operation and a free-form command line both come back with the catalog's error text. A slow `script` check ends reported with the run still completing. A `script` check whose manifest script is missing comes back unavailable and the write goes through. A dry-run page with a failing check commits and lists its outcomes; an enforced page is refused. The indexer's mounted tool list is pasted to show the raw mem write is not among it, and the steward's tool list still has it.
- Tiered: one indexer run on a tiered project such as `slopkit/agency` writes its page and row to the flat wiki; the tiered roles' tool list is unchanged.
- One home: a replay over the tree finds the five operation names outside the catalog only in the skill, and the operator-skills mirror matches.
- `npm test`, `npm run check:types` and `npm run lint` green on both task branches.

## Open decisions

None blocks the split. Three choices are settled here so the tasks do not reopen them: the check runs at the indexer session's write tool in agency and is not a cross-repo change; the backfill asks the forge which projects exist and skips pages whose project is gone; the tiered system is out of scope because its roles have no wiki paths while the indexer is a flat-wiki role on every project. The configuration key that carries the per-project dry-run switch belongs to task 2, and switching projects from dry run to enforcement is an operational step after this epic.
