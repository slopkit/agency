---
title: "Operator session control: transcripts and stop"
status: "status::draft"
kind: epic
spec: operator-agent
source_mr_iid: 36
split_from_mr_iid: 36
---
**What to build:** `session_transcripts` beyond the steward, plus a `session_stop` tool that aborts a run and wipes the session through the Rig runtime API.

**Blocked by:** Epic `operator-role` (M1).

**Source:** `.slopkit/specs/operator-agent/SPEC.md`, M4 (MR !36).

## Delivery shape

- Size: small-to-medium
- Shape: epic + tasks (at most 3 when this MR merges)
- Rationale: two tools and one ACL move, testable on their own once the operator role exists.

## Approach

- `session_stop` takes a session name or `(projectId, mrIid, role)`, resolves it with `RuntimeClient.getByName`/`list`, and calls the runtime's stop/delete. It confirms the target in output (`stopped agency-<project>-<iid>-<developer>`), and it refuses to stop the operator's own session.
- `session_transcripts` moves from steward-only to shared: the operator gets it through the ACL, and the tool keeps its one DSN and its bounded window.
- Retry story: after a stop, the normal label-driven dispatch recreates the session, or the operator prompts a fresh one. The tool does not itself re-dispatch.
- Stop means **abort the run and wipe the session**, not "leave a note". The operator never writes a `status::` label on another agent's MR without saying so in a note; its authority is the token, not a state-machine edge.

## Files (starting points)

- `src/tools/session-stop.ts` (new), `src/tools/acl.ts`
- `src/runtime/*` for the client factory, tests alongside.

## Acceptance

- [ ] `session_stop` on a running session leaves it removable and the next label-driven dispatch creates it again.
- [ ] `session_stop` refuses the operator's own session.
- [ ] `session_transcripts` works in a session other than the steward's.

## Verify

- Unit: `session_stop` target resolution and self-refusal.
- Manual: one real conversation where the operator opens a draft `kit::spec` MR for the scaffolder to split, then stops a deliberately stuck agent.
