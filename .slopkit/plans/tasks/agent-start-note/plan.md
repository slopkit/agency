---
title: A wake that asks for work is announced in one line
status: "status::ready"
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

Nothing asks an agent to say what it is doing when it starts. The instruction text every role inherits asks for a summary and for a note when blocked, and stops there, so a run that spends ten minutes reading code is indistinguishable from a run that died. A person's only options are to wait, poll, or start a second session that duplicates work already running.

The rule already has one home: `agentInstructions` composes the same shared block into every role's prompt, and no role blurb restates it. That is where the line belongs, and it is the only place it belongs.

The latch is what makes this more than a sentence. `lastSuccessfulAgentNote` in `src/agent-ci/preflight.ts` takes the newest non-system note authored by the role's own `kit-<role>` identity, and `decidePreflight` skips the role when no human label change, human note, or peer status handoff came after that note. A start note therefore becomes the newest note from that role, and a run that announces and then dies leaves the anchor *after* the human request it was serving — so the retry the human expects is skipped, silently, on the one MR that needed it.

Two facts make that harder than adding a filter:

- **Nothing in a note says what kind of note it is.** Notes are posted as the model's body plus the session footer, and a real report and a start note are the same shape. "Read past the start note" only works if a start note is identifiable, and the identification cannot depend on the model remembering to type it.
- **Preflight runs before a session exists.** The relay gates the wake, so the announcement rule cannot be the thing that decides whether there is work; it can only govern a run that preflight already allowed.

## In scope

- One line in the shared instruction block: when the wake will change something — a file, a branch, an MR, a merge — post one short note naming that work, before the read that takes minutes; when the wake asks nothing of this role — the state is unchanged, it is another role's lane, the answer changes nothing — post none. No role blurb gains a second copy.
- A start note is identifiable by the path that posts it, not by the words the model writes: the marker is invisible in rendered markdown, does not collide with the session footer, and is written whenever a start note is posted.
- At most one start note per turn. A second attempt in the same turn posts nothing; a later wake on the same session announces again, because the latch is per wake and not per session.
- Preflight's anchor is the newest note from the role that is *not* a start note, and that is also the note the prompt reports as the previous one. A start note never anchors, so the request it was serving is still acted on.
- The loop guard for real notes is unchanged: a role whose newest real note has nothing human or peer after it still skips, for the same reason and in the same words.
- A start note is not read back as a request: it does not appear in the recent-notes block of a later prompt, for any role.
- The rule needs an MR to be read on: a run with no MR — a survey, a daily run, a default-branch push — posts no start note and does not fail trying to.

## Out of scope

- The 👀/✅/❌ markers, the marker helper, and the run hooks' marker work: task 3. This task adds no reaction.
- Per-role wording, per-role prompt text, or a start-note format beyond one shared sentence.
- Any change to the silent-wake detector, its window, or its retry.
- Preflight's other gates — the human-label, human-note, peer-handoff and status-replay rules — and the review/test round budget.
- The steward's `glab mr note` reply lane, the operator's conversation prompts, and any new MR-comment policy (see Dependencies).
- Editing, updating, or deleting the start note later in the run; it is posted once and left alone.

## Risks and unknowns

- **The latch swallows the retry.** This is the failure that ships silently: everything looks right on a live mention, then the one run that dies leaves its MR unserved. The check is a preflight case whose newest note is a start note with only an older human note behind it — the decision is to run. The fallback, if the marker turns out unreliable, is to narrow it to the one posting path rather than to weaken the skip rule for real notes.
- **Skipping start notes softens the loop guard.** A run that finished its work but whose report note failed to post no longer anchors, so the next event can redo work already done. Accepted: redoing beats skipping a human request, and the round budget still bounds a loop. The check is the case that must keep skipping — newest real note, nothing after it — plus a live reading of the preflight prompt on a re-wake.
- **Identity written by the model is identity you cannot trust.** If the marker depends on the model typing an HTML comment, one forgotten string restores the silent swallow and nothing fails. The check is that the posting path writes it, that a second call in the same turn posts nothing, and that a note without the marker (a steward reply through `glab`) still anchors.
- **A session-lifetime latch silences the second wake.** The counter every role already persists is per turn, and the latch must follow it: two wakes on one session announce twice; two calls inside one wake announce once. The check drives both.
- **Announcing where nothing will change.** The rule has to sit behind preflight's boundary and behind the agent's own reading of the wake. A wake that names the role but asks a question the answer settles in a line is a wake that asks nothing; a start note there makes the note meaningless. Checked by the live no-work wake and by the wording carrying the contrast.
- **A note with no MR to sit on.** A survey or daily run has no merge request, and the comment path refuses without one. If the rule does not exclude those runs, the first thing an agent does is spend a tool call on an error. The check is the survey and daily entry paths.
- **The detector goes quiet after a start note.** A tool outcome inside the 120-second window counts as activity, so a run that announces and then dies no longer produces the silent-wake note. That is not a regression — today it produces nothing at all — and task 3's ✅ turns the missing end into a visible absence. The check is one live wake read alongside the relay log.
- **A start note that is too long defeats the point.** The acceptance is one short sentence naming the work; a reviewer reads three runs on one MR to confirm, not a snapshot.

## Dependencies

None for the wording or the latch. No other MR blocks this, and nothing here blocks tasks 1 or 3: they touch different surfaces, and the only shared file is the instruction block, which this task adds one line to.

Two boundaries are recorded so a reader does not mistake them for omissions. The steward posts MR replies through `glab` and holds no mounted comment tool, and the relay skips preflight for it — so for the steward the line is wording, with no marker and no latch to protect; giving it the mounted tool is a policy change outside this task. The operator is an OpenCode conversation session that never inherits the shared block; its starts are already visible in the conversation. Neither gets a private copy of the rule.

The change holds itself to the package's bar: `npm run check:types`, `npm run lint`, `npm test`.

## Approach

One line in the shared block every role inherits, plus a start-note identity the posting path writes and preflight reads past. The line names the contrast in the human's own terms, because the failure mode is an agent announcing a read instead of a change.

The identity belongs to the posting path for the same reason the markers belong to code: a claim the model makes about its own note is not one preflight can rely on to guard a loop. It is the developer's call whether that is a dedicated posting tool or a flagged path through the existing one; either way the marker is written by the code, the second call in a turn is answered with "already announced", and preflight's anchor candidate excludes it. Preflight keeps one decision function, so the relay's gate and the prompt's view of "the previous note" can never disagree.

Announcement order: the wake's own context — labels, description, notes, this MR — is already in the prompt, so the agent names the work from it and posts before the read that takes minutes. A run that has to open files to know what it is about to do can still take one look; the thing being prevented is the ten-minute silence, not the first tool call.

Rejected: a run hook posting a generic "working on it" line — deterministic, but it cannot name the work and would fire on the wakes the agent then finds nothing to do for, which is exactly the note-storm user story 3 rules out. Rejected: leaning on preflight's gate to prevent a double announce — the gate answers "was there new work", not "did this run already announce". Rejected: weakening the skip rule for all notes — that turns the loop guard off and is not what this task is buying.

## Acceptance criteria

- An agent woken to change something posts exactly one short note naming the work, before its first push and before the report note that ends the run.
- An agent woken by a wake that asks nothing of it — the state it would change is already set, another role owns the lane, the answer changes nothing — posts no start note.
- A second attempt to announce in the same turn posts nothing and does not fail; a later wake on the same session announces again.
- An agent that posted only a start note and then stopped leaves the next wake for that role running: the human request the note was serving is still acted on.
- A role whose newest note is a real report still skips on the same condition and with the same reason as today.
- The previous note a re-wake is told about is the newest real note, never a start note.
- A start note appears in no later prompt's recent-notes block, while real notes still do.
- A run with no merge request posts no start note and does not error.
- The rule appears once, in the shared instruction block; no role blurb carries a second copy.

## Proof

- Preflight, decision level: newest note is a start note with only an older human note behind it — run, and the decision reports the older note as the prior success; newest note is a real note with nothing after it — skip, reason unchanged; newest note is a real note with a human note after it — run. These are the three cases that settle the swallow and the loop guard.
- Posting path, unit level: a start note carries the invisible marker and one sentence of visible text; a second call in the same turn returns "already announced" and posts nothing; two turns on one persistent session each post. A note posted outside that path (a `glab` reply, a real report) carries no marker and still counts as an anchor.
- Prompt, unit level: a start note is absent from the recent-notes block while a real note from the same role is present, and the "previous note" line points at the real one.
- Instruction text: one assertion over the composed instructions for every role — the announcement line appears exactly once, and no role blurb contains its wording.
- Live MR: mention a bot and read one short note naming the work, with a `createdAt` within a minute of the wake, before the run's first commit's authored date and before its report note. Read the session transcript and see the announce call is the run's first write.
- Live MR, the half that matters most: after that run, trigger a second wake for the same role by a human note and read the relay's preflight prompt — the anchor it names is the report note, and the run is allowed, not skipped. Then trigger a wake that asks nothing of that role (a status transition into a state it does not own) and confirm no start note is posted.
- CI: `npm run check:types`, `npm run lint`, `npm test` on the MR pipeline, green.

## Open decisions

None. The MR-only boundary, the per-turn latch, and the steward and operator carve-outs are settled above; the shape of the posting path is the developer's to choose.
