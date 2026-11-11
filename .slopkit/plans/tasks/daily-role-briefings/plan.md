---
title: One home for each daily role's job text
status: "status::draft"
kind: task
spec: janitor-role-briefings
source_mr_iid: 182
split_from_mr_iid: 182
mr_iid: 184
---
# A daily role's job text lives in one place

**Outcome:** the guardian, janitor, and steward daily job text is defined once as a briefing the agent module and the dispatcher both return, so an instruction change is one edit and a wake cannot contradict the brief it was sent with.
**Spec:** `.slopkit/specs/janitor-role-briefings/SPEC.md`, items 1-4.

## Problem and evidence

Three daily roles carry their job twice, and the copies have already diverged on `main`.

- The guardian's system brief says to rank suppressed violations by guessed consequence (security-relevant first), to write the spec with `write-tech-spec` and fill the new MR's planning block before merging, and never to silence a violation. Its dispatch prompt says none of the three, so the first thing a guardian session is told undercuts the rest of its brief.
- The janitor's survey prompt restates its brief nearly sentence for sentence, but names the skills differently: the prompt says "the refactoring and janitor skills", the brief says "the `refactoring` skill for the smell catalog and safety protocol".
- The steward's two texts overlap instead of complementing: both name the research and the one-spec limit, the planning-block rule is brief-only, and the evidence window is wake-only.

The cost is a two-file edit for every instruction change and a silent divergence when one side is missed. The guardian case is already live: what a person reads in the run log no longer states the rules the agent is told to follow.

## In scope

- One briefing per daily role, being a pure function of only the facts that change the job: the janitor's optional manual focus. The guardian's and steward's briefings take nothing.
- The agent's system brief composed from its persona sentence plus the briefing; the dispatcher's prompt composed from its wake framing plus the same briefing.
- The guardian's wake now carrying the three rules its brief already had. This changes the wake's content, so it is an intended behaviour change, not a pure refactor.
- The janitor's briefing using the brief's skill phrasing, with the survey prompt no longer naming the `janitor` skill.
- The steward's briefing carrying its whole review job, including the evidence window, the evidence-backed one-spec limit, the `write-tech-spec` plus planning-block rule, the never-change-status/never-merge rule, and the closing daily wiki entry.
- The steward's wake keeping only the date and, when the caller knows it, the pipeline sentence pointing at that run's `stalled-merges` and cleanup jobs.
- One assertion per existing dispatcher prompt test that the built prompt contains the briefing text as the briefing returns it, plus tests for the briefings themselves.
- The briefing living with the shared daily-dispatch runtime code that both consumers already read, imported by relative path inside the package. No export-map change, no new dependency.

## Out of scope

- The content of the `janitor`, `refactoring`, `guardian`, and `steward` skills.
- The shared rules block every MR role receives.
- The planner, developer, reviewer, tester, documenter, and operator briefs.
- The guardian's merge-mode brief, the janitor's mention and state-lane briefs, and the steward's mention brief. Only the daily job text moves.
- Prompt tone or structure beyond reconciling the drifted sentences.
- Cron schedules, session naming, and image publication.
- A new test seam for the agent modules, which import the Flue runtime at load.

## Risks and unknowns

- The agent module has no unit seam, so a regression in how the brief is composed would show only where the briefing text changed. The dispatcher-side assertion covers the shared string; the check is that the briefing functions are covered directly.
- Moving the guardian's wake text changes what a run's first message reads. Someone comparing logs from before and after sees a different prompt for the same job; the task MR names that.
- The janitor's focus sentence sits inside the job text while the persona sentence stays with the agent. If the briefing is written to expect the persona, a run with no focus can still read cleanly; the check is the two janitor cases (focus present, focus absent).
- The steward's "ONE spec MR" and "at most one, if evidence-backed" must reconcile to the stricter rule; a briefing that keeps both readings unqualified reintroduces the ambiguity.

## Dependencies

None. The three roles move together because they share one briefing home and the same test shape.

## Approach

Put the briefings beside the daily-dispatch runtime code the dispatchers already import, so a CLI never reaches into the agent modules and the Flue runtime stays out of the dispatcher's import graph. Each agent module composes persona plus briefing; each dispatcher composes its wake framing (date, project path, focus, pipeline) plus the same briefing. Only the janitor's briefing takes a fact.

Rejected: letting the system brief carry everything and dropping the dispatch prompt. A wake has to say which run it is and what a manual invocation was pointed at, and the workflow requires each wake to arrive as a visible user turn.

The names and the exact split of "wake framing" from "briefing" inside each string are the developer's call, as long as the same briefing text appears in both consumers.

## Acceptance criteria

- A maintainer changes one sentence of a daily role's job text and both the wake a dispatcher builds and the system brief the agent composes carry the new sentence, with no second copy to edit.
- A person reading a guardian daily run log sees the consequence ranking, the planning-block instruction, and the no-silencing rule in the first message.
- The guardian and steward briefings return identical text for runs with different dates, project paths, and pipelines.
- A janitor survey run pointed at a path names that focus in its wake; a run with no focus carries no pointer sentence.
- The janitor's wake names "the `refactoring` skill for the smell catalog and safety protocol" and does not name the `janitor` skill.
- The steward's briefing states the evidence window, the evidence-backed one-spec limit, the `write-tech-spec` and planning-block rule, the never-change-status and never-merge rule, and the closing daily wiki entry.
- A steward wake for a run whose caller knows the pipeline names that pipeline and the pointer at its `stalled-merges` and cleanup jobs; a wake with no pipeline id omits the sentence instead of printing an empty value.
- The guardian's merge-mode text, the janitor's mention and state-lane text, and the steward's mention text read as they do today.
- A dispatcher's prompt can be built without the package's agent modules being loaded.

## Proof

- The three existing dispatcher prompt tests pass, each with the added assertion that the built prompt contains the briefing string.
- New briefing tests pass for: the janitor with and without a focus, the guardian's three rules by name, the steward's evidence window and planning-block rule, and the guardian and steward returning the same text when handed differing run facts (or taking none).
- `npm test` and `npm run check:types` are green.
- The diff of a built guardian wake on the branch against `main` shows the three rules added and nothing else changed in the job text.

## Open decisions

- None blocking. If the human would rather leave the steward untouched, this task narrows to the guardian and the janitor and the steward's existing pair stays as it is.
