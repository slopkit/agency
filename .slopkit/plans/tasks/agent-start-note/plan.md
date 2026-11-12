---
title: A wake that asks for work is announced in one line
status: "status::draft"
kind: task
parent: agent-work-presence
spec: agent-work-presence
source_mr_iid: 202
split_from_mr_iid: 202
mr_iid: 204
---
# A wake that asks for work is announced in one line

**Outcome:** an agent that begins work which will change something posts one short note naming that work before its long read; a wake that asks nothing of that role posts none; and a run that posted a start note and then died does not cause the next wake for that role to be skipped.

**Spec:** `.slopkit/specs/agent-work-presence/SPEC.md`, user stories 2 and 3.
**Epic:** `.slopkit/plans/epics/agent-work-presence/plan.md` (task 2 of 3).

## Problem and evidence

Today's instructions ask for a summary and for a note when blocked. Nothing asks an agent to say what it is doing when it starts, so a run that spends ten minutes reading code is indistinguishable from a run that died — the spec's second silence. A person's only options are to wait, poll, or start a second session that duplicates work already running.

The rule has one home already: every role mounts the same instruction block (`src/agents/shared.ts`) and the spec requires the announcement to be stated once there, with no role prompt restating it.

The latch is what makes this more than a sentence in a prompt. Preflight skips a role whose latest `kit-<role>` note has no human label change, human note, or peer handoff after it (`src/agent-ci/preflight.ts:148`, and the skip message at `:265`). A start note becomes that latest note — so a run that announces, then dies, leaves the anchor *after* the human request it was serving, and the retry the human expects gets skipped. The announcement cannot be added without answering that.

## In scope

- One rule in the shared instruction block: when the wake asks for a change, post one short note naming what you are starting, before the long read; when it asks nothing of this role, post none.
- At most one start note per run, even when the run is re-prompted.
- The preflight skip rule reads past a start note, so the request that note was serving is still acted on.
- The rule lines up with preflight's existing no-work boundary: an agent that would be skipped does not announce first.

## Out of scope

- The 👀/✅/❌ markers: task 3. This task adds no reaction.
- Per-role wording, per-role prompts, or a start note format beyond one shared sentence.
- Any change to the silent-wake detector, its window, or its retry.
- Preflight's other gates.

## Risks and unknowns

- **The latch swallows the retry.** This is the failure that ships silently: everything looks right on a live mention, then the one run that dies leaves its MR unserved. The check: a preflight case whose latest note is a start note and whose only event is an older human note still runs. The fallback is to mark the note as a start note so the anchor skips it, rather than to weaken the skip rule for real notes.
- **Announcing where preflight already said no.** The rule must sit behind the boundary that suppresses the no-work case, or an agent announces and then finds nothing to do. Checked by the same preflight cases.
- **A start note that is too long defeats the point.** The acceptance is short and naming the work; a reviewer reads three runs on one MR to confirm.

## Dependencies

None for the wording. The latch half touches preflight, which task 1 and task 3 do not modify.

## Approach

One sentence in the shared block every role inherits, plus a preflight rule that recognises a start note and does not let it become the anchor. The alternative — relying on preflight's gate alone to prevent a double announce — was rejected because the gate answers a different question (was there new work) and would still let an interrupted run swallow its request.

## Acceptance criteria

- A mention wake that changes something produces exactly one short note naming the work, posted before the agent's long read rather than after it.
- A wake that asks nothing of that role produces no start note.
- A run posts at most one start note, however many times it is prompted.
- A run that posted only a start note and then stopped leaves the next wake for that role running: the older human note it was serving is still acted on.
- The rule appears once, in the shared instruction block; no role prompt carries a second copy.

## Proof

- An assertion that the rule appears exactly once in the shared block and in no role blurb.
- A preflight case where the role's latest note is a start note with only an older human note behind it: the decision is to run, with the reason.
- A preflight case where the latest note is a real `kit-<role>` note and nothing followed: the decision still skips, so the loop guard is intact.
- Live MR: mention a bot, read one short start note before the first work note; then read a wake that asks nothing (a status transition that role does not own) and confirm no note.

## Open decisions

None.
