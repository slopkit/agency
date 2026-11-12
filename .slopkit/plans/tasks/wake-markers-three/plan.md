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
**Epic:** `.slopkit/plans/epics/agent-work-presence/plan.md` (task 3 of 3). Its task 3 boundaries are the contract; they are restated below as behaviour, with the parts this task has to settle itself made explicit.

## Problem and evidence

On the MR that produced this spec, a mention arrived, the webhook was accepted, and the dispatch threw `fetch failed`. The only trace was a failure note four seconds later: nothing on the comment, no session, and the human typed "retry" by hand. A wake that works looks identical until the agent writes its first note, minutes later.

Neither side can cast a marker today: nothing in `src/gitlab/` or `relay/` calls an award endpoint. The rest is in place, and these are the facts the work rests on.

- **Both hooks are mounted once for every role.** `src/agents/shared.ts` mounts `useAgentStart` (round counter, session notes) and `useAgentFinish` for every role. The start hook is synchronous; the finish hook is async and already awaits a network write it must never cost the run. So 👀 has to be cast without the run waiting on it, and ✅ may be awaited where the finish hook already awaits.
- **The finish hook fires at every would-stop, not once at the end.** A run that pauses and then continues can reach it twice. One wake therefore may attempt ✅ more than once; the award is idempotent, and a second attempt must be a no-op, not a second marker.
- **The turn carries its own wake.** The trigger payload is deep-merged into the session context and handed to the server per turn; `mrPayload` (`relay/dispatch.ts`) includes the note id, body, author, `wakeOrigin` and `wakeExpectsReply` (`src/relay/wake-delivery.ts`). A note id reaches the payload only on a note event, so "has a note id" already means "a comment carried this wake" — the label, pipeline and merge wakes have none and mark the MR.
- **The project id is not the payload's to promise.** The payload carries it as a number while the base mount only accepts a string and otherwise falls back to `CI_PROJECT_ID`, which is what actually populates the sandbox today. A marker that read the payload alone would silently target nothing.
- **Who owes a marker already has a predicate.** `wakeExpectsReply` excludes the split fan-out, the documenter's default-branch run, the wipe, and the conversation roles. The marker decision reuses it rather than inventing a second list.
- **An award is per user, per name, per target.** Re-awarding does not stack, which is what makes an MR-level marker a bounded state rather than a log — and what makes the "already awarded" answer ordinary rather than an error.
- **The relay's failure reporting is already once-per-wake.** `notifyDispatchFailure` is the one function that tells the MR a wake failed, gated by `failureNoteKey` and `notedFailureKeys`. ❌ belongs beside that note, on the same call site and the same gate, or the two tell different stories about one wake.
- **That function is also reached from paths where the wake *was* delivered.** The silence detector's retry failure and the "still working at the deadline" cases post the failure note on a wake the runtime accepted. Those wakes already have, or may yet get, 👀 from their run. ❌ there would contradict the marker the reader can see.
- **The relay holds each role's own token.** `defaultPostRelayNote` resolves `KIT_TOKEN_<ROLE>` — but falls back to the documenter token and then the shared bot token when it is absent. The note may be posted by a fallback identity; a marker may not, because a marker's whole meaning is *which* role took the work.

## Behaviour in scope

**One implementation of "cast a marker", used by both casters.** Both the run hooks and the relay's failure path go through it, so the target rule, the three names, idempotency, the bound and the never-throw rule cannot drift. It is the only place that knows the emoji names or the award endpoint.

**Target comes from the wake, never from a setting.** A wake carrying a note id marks that comment. A wake with no note id marks the MR it belongs to. A wake with neither — no MR context at all — casts nothing. A wake whose `wakeExpectsReply` is false casts nothing, whatever its target.

**👀 and ✅ come from the run.** 👀 when the wake's run starts, ✅ when it finishes, both cast as the role whose session it is, with the token that session already holds. The start cast does not make the run wait. The finish cast may await inside the hook that already awaits.

**❌ comes from the relay, and only where the wake reached no run.** The invariant is exclusivity: per wake, a reader sees ❌ or the 👀/✅ pair, never both. So ❌ is cast where the relay knows the wake was never handed to a session that could run it — a dispatch that threw, a create that never became ready, a prompt the runtime refused. It is not cast on the silent-wake path or the still-working path, which are reached after delivery and keep today's note and today's (or absent) 👀 untouched.

**The relay's ❌ does not become a second failure report.** A failed award leaves the thrown error and the failure note exactly as they are. It shares the failure note's once-per-wake gate, so one wake cannot produce two ❌ attempts and a successful note with a silent marker gap is never retried into one.

**Never duplicate, never downgrade.** Before casting 👀 the helper reads the target's current awards: a ✅ already there means this wake finished, so 👀 is skipped. ✅ is cast once per wake; a later attempt finds it and stops. A duplicate answer to the write is success, not failure. Between the read and the write a concurrent cast may still land — accepted, because both casters want the same award, and the duplicate answer is handled.

**The run is never at the marker's mercy.** Every cast is bounded and swallows its own failure. A slow or failing GitLab must not delay a run's start or end, and a marker failure must never make a run look failed or change what the relay reports.

**The role's own credential, or nothing.** A hook without the role's token casts nothing and logs why; the relay uses the token it would forward to that role, and never the documenter or shared fallback the failure note may use. No marker is ever cast by another account.

**One log line per decision.** It names the role, the target (comment with its note id, or the MR), and the outcome — cast, already present, skipped for a reason, or failed. It never carries the token, its prefix, or a request header.

## Out of scope

- Emoji other than `eyes`, `white_check_mark` and `x`; removing or replacing a marker once cast.
- Markers on issue notes, issue-level wakes, or conversation-scoped sessions.
- Any new wake source, approval webhook, or event kind. Approvals arrive as status transitions and are covered by the MR-level marker.
- Changes to the silent-wake detector, its window, its retry, or the failure note's text and timing.
- The session index (task 1) and the announcement rule (task 2).
- Stretching ❌ to mean "accepted but produced nothing". That is the silent-wake note's job and it stays that way.
- A runtime token inside an agent sandbox: the prompt API stays out of reach.

## Risks and unknowns

- **Identity from a deep-merged context.** The hooks read the current turn's merged data. If that data were the session's first turn rather than this one, two mentions on one MR would mark the first comment twice. The check is the live two-mention case plus the helper's payload-to-target table; the log's note id is what makes a wrong target visible instead of silent. This is the one unknown this task cannot settle from the tree alone, and it is observable on the first live try.
- **Downgrade on retry.** The silence retry re-dispatches one wake, so a second 👀 after a ✅ would make a finished run read as in flight. Covered by the read-before-cast rule, a unit case where a ✅ exists, and the live retry.
- **✅ before the run is truly finished.** The finish hook fires at each would-stop, so a run that pauses shows ✅ while it still has turns left. Accepted: ✅ means "this run reached its end of turn", which is what the reader needs, and the note and the question still carry the rest. A second attempt casts nothing.
- **❌ against a visible 👀.** The one failure path that must stay marker-free is the delivered-but-silent one. Its existing tests already pin the note; the marker case pins the absence.
- **Two credentials, two meanings.** The failure note can post under a fallback identity; the marker cannot. Expect one log line saying a marker was skipped for lack of the role token while the note still appears — that is correct, not a bug to paper over.
- **A network call in the run's critical path.** The start cast is fire-and-forget with a bound; the finish cast is awaited inside a hook that already awaits. A GitLab outage costs the run nothing beyond the bound.
- **Write amplification on a busy MR.** One award per role and name per target: a run of eight turns still leaves one ✅, because the award does not stack.

## Dependencies

None outside this tree. It shares `src/agents/shared.ts` with task 2 but not its behaviour: one adds markers to the run hooks, the other adds a sentence and a preflight rule. Whichever lands second rebases; neither blocks the other. It does need the shared GitLab client (the one the relay and the agents both import) to expose the award call, because that client is what keeps the two casters on one implementation.

## Acceptance criteria

- A comment naming one `@kit-<role>` shows 👀 when that role's run for the wake starts and ✅ when it ends; both are authored by that role's identity.
- A comment naming two roles collects both roles' markers on that comment.
- A wake carried by a comment marks that comment, whatever woke the role — a mention, the MR's state label, or the previous note's author — because the relay hands every note wake that comment's id. Naming nobody does not move the marker: a comment that mentions no bot still wakes the state role on that comment, and the marker lands there.
- A wake with no comment — a status or label transition, including an approval, or a pipeline wake — shows 👀 and ✅ on the MR itself.
- When the relay cannot deliver a wake, ❌ appears on the comment that carried it, or on the MR when it had none, and no 👀 appears for that wake.
- A wake that was delivered and then went silent, or is still working at the deadline, shows no ❌; the existing note is unchanged.
- A wake that is delivered and retried after silence adds no second 👀 and no second ✅, and never replaces a ✅ with 👀.
- Two mentions on one MR each collect their own markers on their own comment, in the order they ran.
- A run that ends before its finish hook leaves 👀 and no ✅ on that comment or MR.
- A failed or slow marker write changes nothing else: the run completes, the dispatch failure is reported as before, and the failure note is unchanged.
- A role without its own token casts no marker, even when a fallback token is available, and logs why; no marker appears from another account.
- A wake that expects no reply — conversation roles, the split fan-out, the wipe, the documenter's push — casts nothing.
- No log line contains any part of a token.

## Proof

- **Helper, unit level, against a fake GitLab.** A payload with a note id marks that comment; without one it marks the MR; with neither it casts nothing; `wakeExpectsReply` false casts nothing whatever the target; no role token casts nothing and logs, including when a fallback token is present; a read that already shows ✅ issues no 👀; a duplicate write answer is success; a failing write returns quietly and logs once; the bound is honoured; the log line names the target and the note id it read and carries no token. These are table cases plus one assertion per branch, in the same shape as the existing pure-function suites.
- **Relay failure path, unit level, in `relay/dispatch.test.ts`.** The cases that already pin the failure note gain the marker: "notes the MR and rethrows when a dispatch cannot be delivered" now also asserts ❌ on the note's comment; the create-ready timeout case asserts **no** cast, and the suite says why — only the conversation roles reach that create path and their predicate refuses the note and the marker first, so the call site is flagged for the day a reply-expecting wake can reach it; "gives each distinct wake its own failure note" asserts each wake's ❌ lands once; "notes the MR once when the wake is silent on both attempts", "does not note the MR when the wake produced a visible reply", "does not note a wake whose session is still working at the deadline" and "keeps the real error when the failure note itself fails" each assert **no ❌**; "does not note the MR for a wake that owes it nothing" asserts no cast at all; and "does not note the MR when the note itself fails" gains the variant where the marker fails and the note still posts.
- **Run hooks, unit level, in `src/agents/shared.test.ts`.** The marker body is a pure function of the turn's data plus the environment, so the target table runs there twice: once for the start body (👀) and once for the finish body (✅). The mount test keeps both hooks installed for every role, a throwing marker body does not propagate, and a finish hook reached twice attempts one award.
- **The GitLab client, unit level.** The award call's path and method are pinned per target kind (note vs MR), the duplicate answer is mapped to success, and an error string is asserted to carry no token.
- **Live MR.** Mention a bot and read 👀 then ✅ on that comment, both from that role's identity. Mention a second role in the same comment and read both roles' markers. Comment twice and read each comment carrying its own pair — this is the check that the turn, not the session, supplies the note id. Then a label-only wake and read 👀/✅ on the MR, unchanged after a second such wake. Then force a failing delivery (a wrong webhook token, or an unreachable runtime) and read ❌ with no 👀. Then leave a wake that is delivered and produces no visible output, and confirm the silent-wake note appears with no ❌.

## Open decisions

None. The exclusivity rule (❌ xor 👀/✅ per wake) settles which relay paths may cast; everything else follows the epic's task 3 boundaries.
