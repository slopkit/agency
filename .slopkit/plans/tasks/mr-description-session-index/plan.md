---
title: The MR description indexes its agent sessions
status: "status::ready"
kind: task
parent: agent-work-presence
spec: agent-work-presence
source_mr_iid: 202
split_from_mr_iid: 202
mr_iid: 203
---
# The MR description indexes its agent sessions

**Outcome:** the description of an MR that agents worked lists one line per session that worked it — role, session name, and a runtime link that opens — and that line survives a repeated dispatch, another role's dispatch, an agent's plan or execution write, and a plan-file push.

**Spec:** `.slopkit/specs/agent-work-presence/SPEC.md`, user story 4 and "the session index is a third description block, owned by the relay".
**Epic:** `.slopkit/plans/epics/agent-work-presence/plan.md` (task 1 of 3). Read its task 1 boundaries first: this is one deliverable, not three.

## Problem and evidence

Sessions exist only in the Rig runtime, under a name this repository builds and can parse again (`src/runtime/session.ts`: `agency-<projectId>-<iid|push>-<role>`). The one index of them is the relay's dashboard, built per request from the live session list (`relay/web.ts` builds `runtime + "/sessions/" + name` links) and kept nowhere, so it is empty after a pod restart. Tracing what worked on an MR therefore means knowing the naming scheme and searching the runtime by hand. That is the third silence the spec records.

The description is the right home and already has the machinery: `src/tools/core/description.ts` keeps a two-entry marker table and replaces only its own block, which is why a plan write and an execution write do not erase each other. A third block reuses that instead of inventing a store. Two facts in the tree make a naive third block unsafe:

- **Push sync compares whole descriptions and writes whole descriptions.** `src/sync/apply-push.ts` (`sameText`, `descriptionBody`) decides a plan MR is unchanged only when the entire current description equals the mirrored file body, and otherwise writes that body as the description. Any block the relay wrote makes the comparison unequal, so the next plan-file push rewrites the description and takes the session lines — and today's plan block too — with it.
- **The block is the only durable record.** The runtime wipes a session on merge, so a writer that rebuilt the block from the relay's live sessions would delete exactly the line the spec asks to keep.

The relay writes notes and labels today (`defaultPostRelayNote`, `defaultWriteMrLabels` in `relay/server.ts`) but no description, so the writer is new. Every dispatch is one webhook request, so the write is on a latency-sensitive path and needs the same "bounded, never fails the wake" treatment the failure note already has.

## In scope

- A third marker block in the description, beside planning and execution: one line per session, naming its role and session name, with a link to that session's runtime page (`RIG_RUNTIME_URL/sessions/<name>`, the shape the operator start API and the dashboard already use). The block is appended when absent and left byte-identical when the write changes nothing.
- Every write merges into the lines the block already holds, keyed by session name: a session dispatched three times occupies one line, a line is updated rather than duplicated, and a line the write did not produce is kept. Lines keep first-seen order while the set is stable.
- The line is written by the relay on every wake where it resolved an MR-named session — created, prompted, or triggered. A skipped wake records nothing. A wipe removes nothing: the line outlives the session.
- An agent's description write leaves the block alone: the plan block, the execution block, and the whole-document body write a `kit::docs` MR gets.
- Push sync stops treating the block as a body change, and stops removing it: the mirrored body is written over the description with the owned blocks carried through untouched, and the "unchanged" comparison ignores them.
- With no runtime URL configured, the line records role and session name and invents no link.
- The write is bounded and swallows its own failure: a failed read or write is logged, a delivered wake still reports as delivered, and a failed dispatch gains no line. No token material reaches the log.

## Out of scope

- The three wake markers and the start note: tasks 3 and 2.
- Transcript text, excerpts, per-session status, or a link to anything but the session page.
- Any new datastore, dashboard, or console view.
- A lock, or an ordering guarantee between two dispatches that interleave read-modify-write.
- Backfilling lines for sessions dispatched before this lands, and any way for a human to edit the block through a tool.
- Indexing sessions that are not MR-named — the operator's conversation session, the steward's daily session, the push documenter's — as the spec settles.
- Retention or cleanup of the block after a merge.

## Risks and unknowns

- **The push-sync comparison is the likely way this ships broken.** It looks correct in a live MR test and loses the block on the next plan-file push. Check: dispatch, then push an edit to the plan file, and read the description before and after. Fallback: decide "what this file authored" by splitting the description at the owned markers instead of comparing prefix or suffix.
- **Two writes can interleave and drop a line.** Accepted by the epic: the merge preserves what it read, so a lost line reappears on that role's next dispatch. Check: two roles dispatched back to back, each line present. Fallback: a retry, not a lock.
- **The line format must be re-readable.** A line whose session name cannot be recovered from the text duplicates on every dispatch, or worse, rewrites a neighbour's line. Check: three dispatches leave one line, and a hand-written line the write cannot parse is kept untouched. Fallback: a machine-readable key that is still readable in rendered markdown.
- **A whole-document write would delete the block.** A `kit::docs` MR's description is written as the documenter's body, not as a marker block; if the block-survives-a-write rule stops at the marked sections, the documenter erases the index on its first run. Check: a docs MR whose body is written keeps its line. This is the same rule, not a second one.
- **The write sits inside the webhook's request.** A slow or failing GitLab must cost the dispatch nothing but its bound. Check: a description read that rejects still yields `create`/`prompt`, and the MR still gets its note as before.
- **Who writes it.** The relay holds `KIT_TOKEN_<ROLE>` per role but treats each as optional; a line whose presence depended on that would be missing for some roles. Settled in Approach: the relay writes as its own bot identity.
- **A human who deletes the block gets it back** on the next dispatch. Acceptable, and worth one sentence in the MR body rather than a suppression rule.

## Dependencies

None. The block machinery and the relay's session naming both exist; nothing here waits on tasks 2 or 3.

## Approach

One notion of "a block this document does not author" shared by the two writers. The description module grows a third marker and a merge function beside `replaceBlock`: read the block, match a line by session name, replace or append it, leave everything outside the block byte-identical. Push sync uses the same marker table to strip the owned blocks before comparing and to carry them over when writing the body, so the comparison and the write cannot disagree — a block is either invisible to both or to neither.

The relay writes the line once the session name is resolved, as the shared bot identity (`GITLAB_TOKEN`), not a role token: the line already names the role in its text, and a per-role token would make the index depend on which `KIT_TOKEN_<ROLE>` variables the pod happens to carry. The write is bounded and its failure is logged and dropped, the way the failure note is.

Rejected: rebuilding the block from the runtime's live session list, which erases a wiped session and costs a runtime read on every dispatch. Rejected: agents writing their own line, which puts the write behind a model and makes the record depend on the agent having run last.

## Acceptance criteria

- After a role is dispatched on an MR, the description carries one more line than before, naming that role and its session name, and the line's link opens that session's page on the runtime.
- Three dispatches of one session, including a prompt after a create, leave exactly one line for it.
- Two roles working one MR each have their own line, and a later dispatch of the second leaves the first line as it was.
- A line for a session the runtime later wipes is still present after another role's dispatch on that MR, and no dispatch removes it.
- A push that rewrites the mirrored plan body leaves the block as it was, and the push reports the file unchanged when nothing but the block differs.
- A plan write, an execution write, and a docs MR's body write each leave the block as it was.
- With no runtime URL configured, the line names the role and session and contains no link.
- A role whose session the relay only prompted, never created, appears.
- A dispatch the relay skipped, or a wipe, adds no line.
- A failed description read or write does not change the dispatch's reported outcome, does not stop the MR's note, and does not appear in the log with token material.
- A line the merge cannot parse as one of its own is kept.

## Proof

- Unit, around the pure merge with a fake GitLab: a missing block, a block the write did not author, a repeated write of one session, a merge that keeps a line this write did not produce, three dispatches leaving one line, an unparseable line kept, and no URL producing no link. The existing block-replace cases extend rather than get replaced.
- Block-preserving push sync: a description carrying the block and a mirrored body without it ends with both, and the unchanged comparison reports the file unchanged. A second case with the plan and execution blocks present proves the same for every owned block.
- Description tool: the plan, execution and docs-body write paths each return a description whose session block is untouched.
- Relay dispatch, unit level: the create and prompt paths write exactly one line each; a read failure or a rejected update leaves the dispatch result intact; the line's text carries no token.
- Live MR: dispatch a role, read its line, dispatch a second role, re-prompt the first, push an edit to its plan file and re-read the description, then open the link — and after a merge, reopen the description and confirm the wiped role's line is still there.

## Open decisions

None.
