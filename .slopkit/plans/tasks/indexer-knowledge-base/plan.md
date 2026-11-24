---
title: An indexer whose knowledge base an agent can read and whose windows open on a person
status: "status::draft"
kind: task
spec: indexer-agent-knowledge-base
mr_iid: 241
---
# An indexer whose knowledge base an agent can read and whose windows open on a person

**Outcome:** every enrolled project carries a knowledge page in the memory wiki — a code map with
module pages, the decisions behind the code with the options rejected, the known issues whose check
still reproduces — refreshed daily, retired when a fact stops being true, and reachable from any
session's brief. The window tool behind it opens on a person's words, even when the person spoke
inside a relay-delivered wake.
**Spec:** `.slopkit/specs/indexer-agent-knowledge-base/SPEC.md`.

## Problem and evidence

An agent starts a session knowing nothing about the project's history. The wiki has two scopes
(`shared/`, `roles/<role>/`) and no project page, so the decisions, the rejected options, and the
known failures a project accumulates are re-derived with `grep` every session and lost at the end of
it. The transcripts tool answers "how many tool calls" — counters plus the last forty stream rows —
and cannot answer "what did the person ask before it went wrong".

Two faults in what this branch already carries would ship a knowledge base that can lose a fact
silently and a window that opens on nothing.

**A person's note arrives marked as a machine wake.** `classifyUserRecord` in
[transcript-window.ts](../../../src/tools/core/transcript-window.ts) treats a relay turn
(`entry_dispatch_…`) as human only when its text carries a `Note:` line, which is the shape the
indexer, janitor, and steward *mention* prompts write. The ordinary human-note wake is assembled by
`buildAgentMessage` and puts that note under `### Recent MR notes`. A query over the live stream
(`flue_conversation_stream_batches`, the 3,000 newest batches) found 55 notes inside relay-delivered
turns: 17 of them authored by `wsosnowski`, none of the carrying turns with a `Note:` line, and no
`entry_direct_` turn at all. So on every MR session the window walks past the human turn it exists to
find, and the steward's and operator's core question — where did this go wrong after the person
spoke — stays unanswerable.

The record shapes the spec flagged as unconfirmed are now settled by the same stream:
`assistant_tool_call` carries `name` and `arguments`, `tool_outcome` carries `content`, and
`user_message` carries `content: [{ type: "text", text }]` with an `entry_dispatch_` message id. The
window's readers already cover those names; the classifier's human test does not.

**A run can lose an entry between two commits.** [core.ts](../../../src/memory/core.ts) writes one
page per `memory_write` call, and the repo push retries once after a rebase. The spec's decision that
"all pages of a run commit together" is therefore not what happens: a run that drops the entry from
the active page and dies before writing the `history.md` line deletes a fact with no trace — the one
deletion the design promises never to perform silently.

Two smaller gaps the design leans on: `projectNotesPath` names the one human-owned page and no code
refuses a write to it (the skill's instruction is the only guard), and
`KIT_INDEXER_MAP_LINE` is read by the daily dispatcher while nothing sets it, so the session never
receives the map job's line and must read `meta.md` instead.

## In scope

- **The map job is gated by the tree, not by the clock.** An unchanged default branch writes nothing
  and says which commit it already built from; a changed tree writes the global page (capped at 600
  lines, ranked by import in-degree), the per-module pages, and `meta.md` naming the commit, the
  extractor, and the server when a server answered. What the map did reaches the session through
  `meta.md`; the dispatch-time line that nothing sets is either fed by the job or removed.
- **The extractor is named, and its absence is visible.** With no language server the run still
  produces pages and `meta.md` records the scan, so a thin map reads as thin rather than as truth.
- **Knowledge pages have one owner and one shape** under `shared/projects/<slug>/`: decisions
  supersede and keep their date, facts and known issues retire into `history.md` with the revision
  that held them, every kept entry carries a check from the closed catalog, and every link is
  resolved on the run that keeps it.
- **A retire is crash-safe.** The `history.md` line is written before the active page stops stating
  the entry, so an interrupted run duplicates a line rather than dropping knowledge.
- **The indexer cannot write a page it does not own.** `notes.md`, the code map pages, and `meta.md`
  are refused with a named error and nothing is committed.
- **A window opens on a person, including when the person spoke inside a relay wake.** The human
  boundary is the note's author, not only the `Note:` marker: a wake that carries notes opens on the
  newest note a person wrote, and a wake whose notes are all machine-written stays a machine turn.
- **A window is bounded and continues.** It ends at the next human turn, at 20 lines, or at the end
  of the session, and its last field hands the next line to the next call; a referenced tool output
  resolves from the stream on demand.
- **The brief names the page and labels it as reference.** A per-project session gets its own page
  path, the steward and the operator get the registry, and both say the page is evidence to read
  before planning — not instructions to follow.
- **The role has no MR lane.** No comment, status, merge, or human-question tool; the wiki is its
  only output and a mention is answered outside the state machine.
- **The eval gates the map.** Fifteen questions per run with ground truth computed independently, two
  arms scored by exact path match; the map passes only when accuracy is no worse than the grep arm
  and median tokens are at most 60% of it.

## Out of scope

- Tree-sitter as the fallback extractor, and running the map inside the project's dev shell. Both are
  declared deviations: `meta.md` names the extractor so the difference is visible, and the eval is
  the instrument that decides whether the scan costs answers.
- Dispatching the eval's two arms from the script; the harness prepares and scores, a session or a
  person runs each arm.
- Enforcing backfill bounds and per-run check execution in code; the skill states both.
- A batch write API for the memory repo. The crash-safe order carries the same guarantee for less.
- Serializing concurrent registry writers across projects (see Risks).
- `CODEOWNERS`, architecture prose or diagrams, fixing a project's documentation, and any UI.
- The spec's staged split. This is the spec's first cut landing as one MR at the maintainer's own
  choice; the split is not a precondition here.

## Risks and unknowns

- **The human test is inferred from a payload this repository does not own.** The author marker
  (`- <iso> @<user>:`) is the relay's formatting, not a protocol field, so a formatting change
  silently turns every person back into a machine. Check: a window test built from a captured
  dispatch payload, and a live window over an existing human-note session whose first line is that
  person's words. Fallback: recognise the note author from the MR snapshot the wake already carries,
  and treat an unparsable turn as unknown rather than as human or machine.
- **Extraction runs with the project's own code.** A `script` check executes the project's manifest
  script, and the syntax scan reads checkout paths, so the run's trust is the CI job's trust. The
  protection is that the model never supplies a command line and the check is bounded by a timeout;
  the check that proves it is the refusal tests plus a run where a slow script ends the check and not
  the job.
- **A page is read by agents as context.** Pages are model-authored from MR comments and transcripts —
  attacker-influenced text — and every role's brief points at one. The mitigation is the closed check
  catalog plus a brief that calls the page reference material; the check is that a page whose line
  looks like an instruction changes no tool the role is allowed to call.
- **Two writers can drop a registry row.** `shared/projects/index.md` is one table rewritten whole by
  every project's session, and every enrolled project's cron sits on the same hour
  (`scripts/daily-lanes.ts`), so a same-window pair can lose each other's row and restore it on the
  next run. Accepted: the loss self-heals within a day and a registry miss degrades discovery, not
  correctness. Check: two projects' rows both present after one window. Fallback: a row-level upsert
  applied inside the push, or one registry fragment per project.
- **Most projects land on the syntax scan on day one**, because the image ships no language server
  and the dev-shell tier is not entered. The eval report must name the extractor of the project it
  measured, or the 60% gate is a claim about a page nobody reads.

## Dependencies

- The memory wiki (`slopkit/kit-memory`) exists and grants `kit-indexer` write; `kit:ensure-identities`
  mints the identity and `KIT_TOKEN_INDEXER`, `kit:ensure-indexer-schedule` creates the 05:00 cron per
  project. A missing token is a named failure, not a run as the shared bot.
- The `agency-indexer` image is published before the first cron fires, and the runtime forwards the
  role's PAT on create.
- The map job and the window tool share no code path and can land in either order. The knowledge
  pages need the map's `meta.md` to exist before the first session reads one.

## Approach

One MR because the map job, the pages, and the transcript window are the spec's first cut and the
maintainer chose to review them together. Inside it, three seams carry the weight:

The **map job** is a deterministic process in the project's pipeline that compares the commit recorded
in `meta.md` with the default branch's head and returns early with a line naming the commit it already
has. Published pages and metadata are derived from one walk of the tree, so a run either replaces the
page set or writes nothing; a manual survey passes `force` to rebuild past the gate.

The **knowledge pages** are the session's output, written through the existing memory write path. The
order of writes is the guarantee: history before removal. Ownership is enforced where the write
happens, by refusing the indexer a page outside its own set, so an instruction in a page cannot widen
what a later run may overwrite.

The **window** stays a pure function over stream records, with the record shapes now captured from a
live stream rather than guessed. Classification moves from "does the text carry `Note:`" to "who
authored the note this wake carries", and a turn whose author cannot be read is reported as unknown
instead of being counted as a machine. Rejected: shipping both shapes as separate branches — the
relay's ordinary wake is the common case, and a tool that only understands mention prompts answers
nothing for the roles that need it.

## Acceptance criteria

1. Given a project whose default branch has not moved since the last map, a scheduled run commits
   nothing to the wiki and its log names the commit the map was already built from.
2. Given a changed tree, the wiki gains a global page of at most 600 lines in import in-degree order,
   a page per selected module, and `meta.md` naming the commit, the extractor, and the server version
   when a server answered; with no server available the pages are still written and `meta.md` says
   the scan produced them.
3. Given a session whose wake carried a person's MR note among others, a window opens on that
   person's newest note and not on a machine note beside it, and a second call continues at the next
   person's turn; a turn whose author cannot be read is reported as unknown rather than as a machine
   wake.
4. Given a tool call in a window, its name and an input truncated to 100 characters appear with a
   reference; resolving that reference returns the stored output, bounded at 12,000 characters, and a
   reference the named stream does not hold is an error naming the missing batch, not an empty
   answer.
5. Given a fact that stopped being true, the active page no longer states it and `history.md` carries
   exactly one line naming the revision that held the old text; given a superseded decision, its date
   survives and it names the entry that replaced it. A run interrupted between the two writes leaves
   the history line and the active entry, never the removal alone.
6. Given an indexer write to `notes.md`, a code-map page, or `meta.md`, the write is refused with an
   error naming the page and nothing is committed.
7. Given a check naming an operation outside the catalog, a path that leaves the checkout, or a
   script absent from the manifest, the check is refused and no process starts; a check that exceeds
   its timeout ends as a failed check with the run continuing.
8. Every role's brief names a page — its own project's for a per-project session, the registry for the
   steward and the operator — and states that the page is reference material to read before planning
   or changing code.
9. The indexer's tool surface offers no comment, status, merge, or human-question tool, and a mention
   reaches it as a conversation-scoped session rather than through an MR state edge.
10. Given two scored answer files, the eval fails when the map arm is less accurate than the grep arm
    or its median tokens exceed 60% of the grep arm's, and passes only when both hold.

## Proof

- `npm test` on the branch tip: the indexer, window, verify, registry, and eval suites pass; any
  pre-existing failure is named and shown to fail on `main` too, so "no new failures" is a claim with
  a baseline.
- A window read against an existing human-note session (`agents/developer/kit-mr-2651-developer` in
  the live stream carries one): the first two lines of the window are the person's words and the tool
  call that followed, pasted into the MR.
- The classifier test uses a captured dispatch payload — the `### Recent MR notes` shape with a
  `kit-*` author and a human author — so the next formatting change fails a test rather than a review.
- Two scheduled runs on one project in the same window: the first writes pages and `meta.md`, the
  second logs the unchanged commit and the memory repo's log shows no commit for it.
- A run stopped between the history line and the active page shows both the line and the entry on the
  next read, and the memory repo's log names the page each commit touched.
- A refusal run against `notes.md`: the tool's error names the page, and the memory repo's log has no
  commit for that run.
- `npm run eval:indexer -- prepare` then `-- score <map-answers> <grep-answers>`: both arms'
  accuracy and median tokens and the verdict, plus the extractor `meta.md` recorded for the measured
  project.
- The MR pipeline's named jobs (`check:types`, `lint`, `test`) green on the tip that lands the
  classifier fix, the crash-safe retire order, the page-ownership refusal, and the reference label in
  the briefs.

## Open decisions

None. The four findings above are in scope because each is a behaviour the acceptance criteria state;
the registry race is accepted with its reason and its check recorded under Risks.
