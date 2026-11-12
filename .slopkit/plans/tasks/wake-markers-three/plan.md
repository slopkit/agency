---
title: A wake's three markers land on the surface that carries it
status: "status::draft"
kind: task
parent: agent-work-presence
spec: agent-work-presence
source_mr_iid: 202
split_from_mr_iid: 202
mr_iid: 205
---
# A wake's three markers land on the surface that carries it

**Outcome:** a comment naming `@kit-<role>` collects 👀 when that role's run for the wake starts, ✅ when it ends, and ❌ when the relay could not deliver the wake at all; a wake with no comment collects the same three on the MR; a repeated or retried wake adds nothing and never replaces a ✅ with 👀.

**Spec:** `.slopkit/specs/agent-work-presence/SPEC.md`, user stories 1, 5 and 6.
**Epic:** `.slopkit/plans/epics/agent-work-presence/plan.md` (task 3 of 3). Its task 3 boundaries are the contract; they are restated below as behaviour because this is the largest of the three.

## Problem and evidence

On the MR that produced this spec, a mention arrived, the webhook was accepted, and the dispatch threw `fetch failed`. The only trace was a failure note four seconds later: nothing on the comment, no session, and the human typed "retry" by hand. A wake that works looks identical until the agent writes its first note, minutes later.

Neither side can cast a marker today: there is no emoji call in the client or the relay. The rest is already in place.

- **Both hooks are mounted once for every role.** `src/agents/shared.ts` mounts `useAgentStart` and `useAgentFinish` for every role, and the finish hook already awaits a network write in a way that must never cost the run. One shared implementation, no per-role copy.
- **The turn carries its own wake.** The trigger payload is deep-merged into the session context and handed to the server per turn; `mrPayload` includes the note id, body, author, `wakeOrigin` and `wakeExpectsReply` (`relay/wake-delivery.ts`). So a hook knows which comment it is marking, on which MR, for which role.
- **Who owes a marker already has a predicate.** `wakeExpectsReply` excludes the split fan-out, the documenter's default-branch run, the wipe, and the conversation roles. The marker decision reuses it instead of inventing a second list.
- **An award is per user, per name, per target.** Re-awarding does not stack, which is what makes an MR-level marker a bounded state rather than a log.

## In scope

- One implementation of "cast a marker", used by both casters: the run hooks and the relay's failure path. It owns the target rule, the three emoji names, idempotency, the bound, and the never-throw rule.
- 👀 at run start and ✅ at run end, from the agent process, for wakes that expect a reply.
- ❌ from the relay, only on a dispatch failure, for the same wakes.
- Target from the wake: a wake carrying a note id marks that comment; a wake with no note id marks the MR it belongs to; a wake with neither casts nothing. A wake that expects no reply casts nothing.
- Per-role credential: the marker is cast as the role whose run it belongs to, using the token already in that session (or the one the relay forwards). A role without its own token casts nothing and logs why.
- A log line naming the target it marked, the note id it read, and the outcome, containing no part of the token.

## Out of scope

- Emoji other than `eyes`, `white_check_mark` and `x`; removal or replacement of a marker once cast.
- Markers on issue notes or issue-level wakes.
- Any new wake source, approval webhook, or event kind. Approvals arrive as status transitions and are covered by the MR-level marker.
- Changes to the silent-wake detector, its window, or its retry.
- The session index (task 1) and the announcement rule (task 2).
- A runtime token inside an agent sandbox: the prompt API stays out of reach.

## Risks and unknowns

- **Downgrade on retry.** The silence retry re-dispatches the same wake; a second 👀 after a ✅ would make a finished run read as in flight. The check is a retried wake, live and in the helper's unit cases. The rule "👀 only when no ✅ exists" is the fallback and the acceptance.
- **Identity from a deep-merged context.** Two wakes queueing on one session could borrow each other's note id. The requirement is behavioural: two mentions on one MR each mark their own comment. The helper logging the note id it read is what makes a wrong target visible instead of silent.
- **A network call in the run's critical path.** Both hooks are bounded and swallow their own failure; a slow or failing GitLab must not delay the run's start, and a marker failure must never make a run look failed. The check is a failing award inside a hook: the run completes and the note is unchanged.
- **The relay's ❌ must not become a second failure report.** A failed award on the failure path leaves the thrown error and the failure note exactly as they are today.
- **"Already awarded" is success.** GitLab answers it as an error shape; treating it as failure would log a false problem on every retry.

## Dependencies

None. It shares `src/agents/shared.ts` with task 2 but not its behaviour: one adds markers to the run hooks, the other adds a sentence and a preflight rule. If both are in flight, the second one rebases; neither blocks the other.

## Approach

One helper that takes the wake's identity plus the marker name and does the target decision, the award, the swallow, and the log. The run hooks call it at start and at end; the relay's failure path calls it once. Both casters agree about identity and target because they run the same code, which is the whole reason the helper exists rather than two implementations that happen to look alike. The alternative — a relay-only marker set, or letting the model choose a reaction — was rejected in the epic: the relay cannot observe a delivered run, and a model in the loop is not a marker.

## Acceptance criteria

- A comment naming one `@kit-<role>` shows 👀 when that role's run for the wake starts and ✅ when it ends; both are authored by that role's identity.
- A comment naming two roles collects both roles' markers on that comment.
- A comment naming no bot collects nothing, and a previous-agent or state wake marks no comment.
- A wake with no comment — a status or label transition, including an approval, or a pipeline wake — shows 👀 and ✅ on the MR itself.
- When the relay cannot deliver a wake, ❌ appears on the comment that carried it, or on the MR when it had none, and no 👀 appears for that wake.
- A wake that is delivered and then retried after silence adds no second 👀 and no second ✅, and never replaces a ✅ with 👀.
- Two mentions on one MR each collect their own markers on their own comment, in the order they ran.
- A run that ends before its finish hook leaves 👀 and no ✅ on that comment or MR.
- A failed or slow marker write changes nothing else: the run completes, the dispatch failure is reported as before, and the failure note is unchanged.
- A role without its own token casts no marker and logs why; no marker appears from a shared account.
- A wake that expects no reply — conversation roles, the split fan-out, the wipe, the documenter's push — casts nothing.
- No log line contains any part of a token.

## Proof

- Helper, unit level, with a fake GitLab: a payload with a note id marks that comment; a payload without one marks the MR; a payload with neither casts nothing; a wake that expects no reply casts nothing; no token casts nothing and logs; "already awarded" is success; a failing award returns quietly; a call for a wake whose ✅ exists issues no 👀. The helper reports the note id it targeted, so the log is asserted.
- Relay failure path, unit level: the existing dispatch-failure cases gain ❌ on the comment or on the MR, and a marker that throws changes neither the thrown error nor the failure note.
- Run hooks, unit level: the marker body is a pure function of the turn's initial data plus the environment, so the cases above are asserted there; the mount test keeps both hooks installed for every role and a throwing hook body does not propagate.
- Live MR: mention a bot and read 👀 then ✅ on that comment; mention a second role in the same comment; comment twice and read each comment carrying its own pair; then a label-only wake and read 👀/✅ on the MR, unchanged after a second such wake; then force a failing delivery (a wrong webhook token, or an unreachable runtime) and read ❌ with no 👀.

## Open decisions

None.
