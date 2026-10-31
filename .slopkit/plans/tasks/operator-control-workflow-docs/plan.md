---
title: Document the operator conversation-control workflow and the session_stop authority in AGENTS.md
status: "status::draft"
kind: task
parent: operator-session-control
spec: operator-agent
source_mr_iid: 40
split_from_mr_iid: 40
mr_iid: 54
---
Parent epic: `operator-session-control` (MR !40). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M4 + "Out of scope" (source MR !36).

**Outcome:** the repository's operating document says what the operator can do to a conversation — read transcripts, stop a session — and what `session_stop` is not allowed to do.

**Why this is its own task and not a footnote on the tool task.** Every behavior this epic ships is operability: a human has to know that stopping a session is safe because the next label event recreates it, and that the tool deliberately does not restart anything. Putting that in the same MR as the tool would gate the tool task on prose review; the acceptance below is checkable by reading one file.

**Blocked by:** the `session_stop` task in this epic. The sentences it writes describe behavior that must already exist. Do not write them from this plan's description alone.

## What to write

`AGENTS.md` is the repo's source of truth for how the agents work (the operator row already landed with `!43`: OpenCode is its work service, it is not label-dispatched, its tools arrive via the shared core). Add, in the operator's section, in this order:

1. **Conversation control.** `session_transcripts` reads other agents' Flue session history (Postgres, one DSN, bounded window). `session_stop` aborts a run and wipes the session by deleting it through the runtime API.
2. **The retry story, stated as the reason stop is safe.** After a stop, the normal label-driven dispatch recreates the session on the next event, or the operator prompts a fresh one. `session_stop` never re-dispatches and never writes a `status::` label: its authority is the token, not a state-machine edge.
3. **What it refuses.** The operator's own conversation session (`agency-operator-*`) is never a stop target, and a stop must name one unambiguous session — an ambiguous target stops nothing.

Keep it to the operator's section; do not restructure the agent table and do not restate the general tool list (the ACL row in `src/tools/acl.ts` is that list, and `!43` already points at it).

## Files

- Changed: `AGENTS.md` only.
- Do **not** touch: `src/**`, `layers/**`, `relay/**`, the SPEC, `docs/**` (the public docs site is `slopkit/agency-website`; this is internal operating documentation).

## Acceptance

- [ ] `AGENTS.md` names both `session_transcripts` and `session_stop` for the operator.
- [ ] It states that stop does not re-dispatch and does not write a `status::` label, and gives the label-driven recreation as the retry path.
- [ ] It states the self-refusal rule and the one-unambiguous-target rule.
- [ ] No sentence promises behavior that `session_stop` does not have (check the shipped tool description, not this plan).
- [ ] `npm test` still passes (the repo has documentation assertions in places; do not break them).

## Verify

- Read the operator's `AGENTS.md` section against the shipped adapter description for `session-stop`. If they disagree, the code wins and the sentence changes.

## Risks

- **Documenting the wish.** The runtime-env unknown in the `session_stop` task means stop may return "runtime client not configured" in a live session. Write what the tool does, not what it would do once someone forwards the runtime URL — and if the tool task surfaced that gap in the MR note, this task states the honest behavior too.
