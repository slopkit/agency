---
title: The MR description indexes its agent sessions
status: "status::draft"
kind: task
parent: agent-work-presence
spec: agent-work-presence
source_mr_iid: 202
split_from_mr_iid: 202
mr_iid: 203
---
# The MR description indexes its agent sessions

**Outcome:** the description of an MR that agents worked lists one line per session that worked it — role, session name, and a runtime link that opens — and that line survives a repeated dispatch, another role's dispatch, an agent's plan or execution write, and a plan-file push.

**Spec:** `.slopkit/specs/agent-work-presence/SPEC.md`, user story 4.
**Epic:** `.slopkit/plans/epics/agent-work-presence/plan.md` (task 1 of 3). Read its task 1 boundaries first: this is one deliverable, not three.

## Problem and evidence

Sessions are named `agency-{projectId}-{mrIid}-{role}` (`relay/dispatch.ts:198`) and exist only in the Rig runtime. The one index of them is the relay's in-memory dashboard: `GET /` on the relay builds it per request and keeps nothing, so it clears on every pod restart. Tracing what worked on an MR therefore means knowing the naming scheme and searching the runtime by hand — which the spec records as the third of three silences a reader hits on an MR.

The description is the natural home, and it already has block machinery: `src/tools/core/description.ts` replaces only the block it owns, which is why a plan write and an execution write do not erase each other. Two facts make a naive third block unsafe:

- **Push sync compares whole descriptions.** `src/sync/apply-push.ts` decides a plan MR's description is unchanged by comparing the entire current description with the whole mirrored body. Any block the relay wrote makes that comparison unequal, so the next plan-file push rewrites the description and takes the session lines with it.
- **The block is the only durable record.** The runtime wipes a session on merge. A writer that rebuilt the block from the relay's live session list would delete exactly the line the spec asks to keep.

## In scope

- A session block in the MR description: one line per session, naming its role and session name, with a link to that session's page on the runtime.
- Every write merges into the lines the block already holds, keyed by session name. A session dispatched three times occupies one line. A line this write did not produce stays.
- The block is written on dispatch, for a session the relay created and for one it only prompted.
- Push sync stops treating this block as a body change, and stops removing it.
- An agent's plan or execution block write leaves it untouched.
- With no runtime URL configured, the line records role and session name and invents no link.

## Out of scope

- The three wake markers and the start note: tasks 3 and 2.
- Transcript text, excerpts, or status per session: links only.
- Any new datastore, dashboard, or console view.
- A lock, or an ordering guarantee between two dispatches that interleave read-modify-write.
- Ordering of the lines, beyond a stable order for a stable set of sessions.

## Risks and unknowns

- **The push-sync comparison is the likely way this ships broken.** It looks correct in a live MR test and loses the block on the next plan-file push. The check: write a plan file after a dispatch and read the description before and after.
- **Read-modify-write on one description.** Two roles dispatched at once can drop a line. Accepted by the epic: the merge preserves what it read, so a lost line reappears on that role's next dispatch. The check is two roles dispatched back to back; the fallback is a retry, not a lock.
- **The runtime link shape is not settled here.** The acceptance is that it opens, not which route it uses; the developer picks it from the pinned runtime and can widen it if a per-session deep link does not exist.
- **A human who deletes the block gets it back** on the next dispatch. Acceptable, and worth one sentence in the MR body rather than a suppression rule.

## Dependencies

None. The description block machinery and the relay's session naming both exist; nothing here waits on tasks 2 or 3.

## Approach

A third owned block beside planning and execution, merged rather than rebuilt, so a write is a read of the current block plus an upsert keyed by session name. The merge belongs in one place shared by whoever writes it, and the push-sync path needs the same notion of "a block this document does not author": its comparison ignores that block and its write preserves it. Rejected: keeping the index in the relay's memory and rendering it on the dashboard, which is erased by the restart the spec wants to survive.

## Acceptance criteria

- After three dispatches of one session, the description lists that session on exactly one line, with a link that opens that session's runtime page.
- After two roles work one MR, both sessions are listed, each with its own line.
- A session's line survives another role's dispatch on the same MR.
- A session wiped on merge keeps its line, and a later dispatch of a different role on that MR does not remove it.
- A plan-file push on a branch whose MR carries the block leaves the block intact, and the description is not reported as changed on that account.
- An agent's plan or execution write leaves the block as it was.
- With no runtime URL configured, the line still names the role and session and contains no link.
- A role whose session the relay only prompted, never created, still appears.

## Proof

- Unit, with a fake GitLab: a missing block, a block the write did not author, a repeated write of one session, a merge that keeps a line this write did not produce, and three dispatches leaving one line. The existing block-replace tests extend rather than get replaced.
- Push sync: a description carrying the block and a mirrored body without it keeps the block, and the unchanged comparison does not see it as a change.
- Live MR: dispatch a role, read its line, dispatch a second role, re-prompt the first, then push an edit to its plan file and re-read the description. Then open the link.

## Open decisions

None.
