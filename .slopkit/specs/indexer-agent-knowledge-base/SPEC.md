---
title: An indexer that keeps each project's knowledge base true
kind: spec
---
# An indexer that keeps each project's knowledge base true

## Problem Statement

Every agent starts a session knowing nothing about the project it is about to
change. It does not know why the code is shaped this way, which choices were
already made and rejected, which failures are known and still real, or where to
look first. It re-derives all of it with `grep`, then forgets it when the
session ends.

The memory wiki does not close that gap. It has two scopes only, `shared/` and
`roles/<role>/` ([paths.ts](../../../src/memory/paths.ts)), so there is no
project-scoped page and no place for a structural artifact. Its start-of-run
digest carries an index page and the last five timeline lines. What an agent
reads is a role's own notes, not the project's facts.

The history that would answer the question does exist, and it is not where
documentation puts it. Across 190 popular repositories, 10,339 decisions were
found in 10,339 places; ADR files held about 1%, MR and PR descriptions held
2,743, and commit messages 881. A separate study found 921 public repositories
with any ADR at all, and half of those hold one to five. Meanwhile the docs that
exist rot: in the top 1,000 GitHub projects, 28.9% carry at least one reference
to a code element that no longer exists, and the average outdated reference has
been wrong for 4.7 years.

The agent that would read this history cannot walk it either. The transcripts
tool returns per-session counters and the *last* forty stream rows, truncated to
500 characters and newest first
([session-transcripts.ts](../../../src/tools/core/session-transcripts.ts)). It
answers "how many tool calls" and cannot answer "what did the person ask before
it went wrong", which is the question the steward and the operator both have.

There is also a live demonstration of the failure mode this design must avoid.
DeepWiki generates a wiki per repository; a maintainer found his own project
documented with a non-existent VS Code extension as the primary install method
and reported that "the generated diagrams make no sense". The code for that
extension existed in the tree, unpublished and broken. A confident narrative
derived from vibes is worse than no page, because readers act on it.

## Solution

Each enrolled project gets a knowledge base in the memory wiki: a code map that
routes a reader to the right module, the decisions behind the code with the
options that were rejected, the known issues that are still real with the check
that proves each one, and the facts an agent needs before it changes anything
(entry points, ownership as a suggestion, domain terms, deliberate oddities).

It is refreshed daily by one deterministic job and one agent session. Every
entry carries a date and evidence. Every link is resolved on each run; an entry
whose subject is gone is retired rather than left pointing at a 404. Every
agent's brief names its own project's page, so the knowledge is one `memory_read`
away instead of one archaeology expedition away.

## Delivery shape

- Size: large
- Shape: epic+tasks
- Rationale: one role registration, a language-server layer, two lanes, a new
  memory tool, one transcript tool consumed by three roles, and an eval harness
  that gates the map.

## User Stories

1. As a planner, I want this project's decisions with the reasons and the
   rejected alternatives, so I do not re-litigate a choice that was made
   deliberately.
2. As a developer, I want a symbol map that routes me to the module I need, so I
   stop paying for a grep sweep to find the file to change.
3. As a reviewer, I want the known issues that are still real, so I do not
   report a known failure as a new defect and do not trust one that was fixed
   last week.
4. As the steward, I want to open the session behind a bad digest number at the
   human turn that started it, so a review can name what went wrong.
5. As the operator, I want the same window on any session when I say where one
   stalled.
6. As a maintainer, I want a measured comparison of an agent with the map
   against an agent without it, so the map earns its page rather than being
   assumed useful.
7. As any agent, I want my project's knowledge page named in my brief, so I read
   it before I plan rather than after I have chosen an approach.

## Implementation Decisions

**The role has no merge lane.** The indexer is a `KitRole` like the steward: no
`status::*` edges, no `kit::*` kind, and no ability to merge, comment, or ask a
human. Its output is the wiki. It wakes on a daily cron, on a manual survey job,
and on an `@kit-indexer` mention that points at a page to correct. The mention
reaches a conversation-scoped session, the way the steward's and the operator's
do, because the work is the page and never the merge request that carried the
mention.

**Two halves, disjoint ownership.** A deterministic CI job in the project's own
pipeline builds the code map. The agent session writes the knowledge pages.
Each commits only its own files to the memory repo, so the two writers never
touch the same page and the existing rebase-and-retry push covers the race. The
job gates on "the default branch moved since the last run", so an unchanged
project costs one API comparison and no session.

**Memory layout is project-scoped.** Pages live under
`shared/projects/<slug>/`, where the slug is the project path with `/` replaced
by `--`. `shared/projects/index.md` is the registry: slug, project path, page
path, one-line summary, last run. `shared/index.md` gains exactly one line
pointing at the registry, because that file is injected into every digest under
a 2,000-character cap and a line per project would crowd out the shared facts.
`memory_project_list` reads the registry; `memory_read` reads a page.

**The map is LSP-derived, with a syntax pass for edges.** Symbols, kinds,
nesting, and signatures come from `textDocument/documentSymbol` over a language
server; import edges come from a syntax pass, because the protocol has no
"list imports" capability and deriving edges from per-symbol references costs one
round trip per symbol. Servers resolve in this order: the project's own dev
shell, then an agency-side set (`typescript-language-server`, `rust-analyzer`),
then a syntax scan. The set carries only the languages an enrolled project
actually uses; Go, Python, and C/C++ join it with the project that needs one,
because an image that ships a server nothing runs is a cost with no reader. `_meta.md`
records which extractor and which server version produced the page, because a
map from an unnamed server is not reproducible.

**The map is an index, not an archive.** A global page is capped at 600 lines,
ranked by import in-degree, and links to per-module pages. A module is a
directory with at least five source files; the top fifteen by symbol count get a
page, and nested directories fold into their nearest selected ancestor. There is
no full-repository map: `grep` already answers "find this text", and a 20,000-line
page answers nothing.

**Knowledge pages have one owner and one shape.** `decisions.md` carries one
entry per decision with a date, the claim, a status (`active`, `superseded` plus
the entry that replaced it, or `unconfirmed`), the reason, the rejected
alternatives, the paths it governs, evidence, and a check. `known-issues.md`
carries typed entries (flaky, bug, stale, broken, environment, dependency) with
symptom, cause, fix, check, source, and last-verified date. `invariants.md`
records code that looks wrong and is deliberate. `runbook.md` records entry
points and the commands that build, test, and deploy, each with the exit code
observed. `ownership.md` reports who touched and who reviewed, as a suggestion.
`glossary.md` maps domain terms to where they are defined. `history.md` keeps one
line per retired entry, naming the memory-repo revision that held the old text.
`notes.md` belongs to humans and the indexer never writes it.

**Checks are a closed catalog, not shell.** A page is model-authored text and
another job executes its checks, which is a prompt-injection-to-shell path when
the model has been reading MR comments. So a check names one of a fixed set of
operations and its arguments: path-exists, path-gone, grep, a named script from
the project's package manifest, or pipeline-green. The model never supplies a
command line.

**Staleness is decided by kind.** Decisions supersede: the entry keeps its date
and gains the entry that replaced it, because "we knew the TS rules, then dropped
them" is knowledge. Facts and known issues retire: the active page stops stating
them and `history.md` keeps the line. An LLM is not trusted to delete the right
thing — on a changed-fact benchmark the leading memory systems score 18% and 2%
for single- and multi-step contradiction handling — so deletion is mechanical,
driven by a failed check or a dead link, never by a model's judgement.

**Links distinguish current state from a claim.** Index and map pages point at
default-branch paths, because they describe what is true now. A knowledge-fact
entry points at a commit-pinned permalink, because the claim is about that
moment and a branch link would silently come to mean something else. Every run
resolves every link.

**Trust is one bit per entry.** An entry mined from one source is `unconfirmed`;
corroboration by two or more sources together with a passing check promotes it.
An `unconfirmed` entry is retired after a bounded number of runs instead of
being promoted by default.

**Sources are ranked, and agent chatter is not evidence.** MR description
planning and execution blocks first, then human MR comments, then human turns
in session transcripts, then commit messages. Agent comments and agent turns
corroborate only. The plan block ranks first because it is written before the
code and reviewed, which makes it the highest-signal record of intent this
workflow produces.

**Transcripts get a deterministic window.** A new tool returns a slice of one
session: it starts at a human turn with that turn's text, continues through the
log up to the first assistant response, compresses a tool call to its name and
its input truncated to 100 characters with a reference to the stored output,
ends at the next human turn, the end of the session, or 20 lines, and ends with
a pointer to the next line. A second call resolves a reference by re-reading the
record from the Postgres stream; no separate output store exists. Classification
of a turn as human needs the payload shape, not only the Flue entry name: a
relay-delivered turn is marked as a wake, but a human's MR comment arrives
*inside* one, and a scheduled run arrives through the same channel. The tool
mounts on the indexer, the steward, and the operator; the first two are Flue
agents, the operator runs on OpenCode and needs its own adapters.

**A per-project session's brief names that project's page.** The brief carries
the concrete path and one instruction to read it before planning or changing
code. A registry-only pointer is a hop an agent will skip. The steward and the
operator span projects, so their brief carries the registry plus the instruction
to open the page of whichever project is under discussion: one concrete path
that is wrong for the next project is worse than a named registry.

**The map is measured, not assumed.** An eval script runs fifteen questions per
run across five kinds (definition site, references, a config value and where it
is set, the real entry point, the owning module), with ground truth computed
independently of the map and asserted to exist before a question is used. Two
arms run in separate checkouts: one with the map and `grep`, one with `grep`
only, same model, same prompt minus the map line, same budget, identical order.
Scoring is exact path match, not a judge model. The map passes when accuracy is
no worse than the baseline and median tokens are at most 60% of it.

**Backfill is bounded.** The first run reads the last six months of MRs or 300
of them, whichever comes first, and the page says it is partially backfilled
until it catches up.

**A run that cannot verify itself writes nothing.** All pages of a run commit
together, after the link and check pass. A partial update would leave a project
half-migrated, which is the state the knowledge base exists to prevent.

## Testing Decisions

The map builder is tested against fixture repositories: a golden output for a
TypeScript tree, a fallback output for a tree with no language server, and a
determinism check that two runs over the same tree hash the same.

The language-server client is tested against recorded protocol transcripts
rather than a live server. The server is not ours, its version is the
project's, and a test that mocks it would assert our belief about it.

The transcript window is a pure function over stream records, so its tests use
synthetic records: a human turn followed by tools, two human turns in a row, a
session that ends mid-turn, and the pointer that continues a window past its
twenty-line limit.

The check catalog is table-tested per operation, including the refusal path: an
unknown operation, a path that escapes the checkout, and a script name that is
not in the manifest.

`memory_project_list` is tested over the fake memory repository the memory tests
already use, so scope rules and path resolution stay the single implementation.

Role registration, the lane row, and dispatch follow the seams the guardian and
janitor already established: the lane catalog, the briefing functions, the
identity table, the ACL table, and the dispatch tests that assert each role's
tool surface. The eval script is the acceptance instrument for the map; it is
not a unit test and never runs in a per-project pipeline. Its manual form is a
maintenance job; once the numbers hold it becomes a nightly entry on the agency
maintenance schedule beside the steward's, using the model credential the agent
jobs already carry, and it fails the night on regression.

## Out of Scope

- Vector or embedding search over code. The evidence for it is vendor-published
  and the one independent harness found identical end accuracy with and without
  an index.
- SCIP, Kythe, or Glean as the storage format. They are precise and need a
  platform around them; Glean's own maintainer names missing integrations as the
  adoption barrier.
- A full-repository map or a whole-repo dump as a durable page.
- Writing `CODEOWNERS`. Ownership is published as a suggestion, because a bot
  assigning owners changes real people's review load.
- Architecture diagrams or prose authored by a model. Only import edges, drawn
  mechanically.
- Fixing the project's documentation. The documenter owns that lane; the
  indexer records a discrepancy as a known issue.
- A human-facing UI. The memory project is browsed in GitLab.
- GitLab's incident discipline for known issues (a 24-hour fix SLA and a
  three-month quarantine). The scale here is one re-verification per run.
- Projects that are not enrolled, and the exclusions the other lanes already
  carry.

## Further Notes

Rejected: machine-owned pages with a marker block for human edits. A page whose
text a model rewrites each run cannot keep a human's correction inside it
without a merge judgement; the adjacent file is cheaper and cannot be lost.
Rejected: a full map behind a "read on demand" link, because a caller reading it
is paying the cost the map exists to avoid.
Rejected: a memory framework (mem0, Letta, Zep). A plain file tree with `grep`
scored 74.0% on the benchmark its own vendor published, above the frameworks'
reported numbers, and it stays auditable in git.

Known gap to close before the window tool is implemented: the exact field names
on Flue's `assistant_tool_call` record are not recorded anywhere in this
repository. One query against a live stream settles it. The tool reads a stream
this repository does not write, so the shape is a fact to confirm, not a detail
to assume.

Ordering: the transcript window is the piece worth shipping first. It improves
the steward's daily review and the operator's stall diagnosis on its own, with
no dependency on the map, the role, or the memory layout.

The eval numbers are the gate for the map page, not for the knowledge pages. A
knowledge page is judged by a reader, and this spec does not invent a metric for
it.
