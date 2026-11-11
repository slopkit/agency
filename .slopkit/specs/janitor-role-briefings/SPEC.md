---
mr_iid: 182
---
# One home for each daily role's job text

## Problem Statement

A daily role's job is written twice. The Flue agent module carries a brief as
the session's system instructions, and the CLI that dispatches the run carries
a prompt that becomes the session's user turn. Both describe the same work, and
they have already diverged.

Read from `main` at `c03e33a`:

- The guardian's brief ([guardian.ts](../../../src/agents/guardian.ts)) ranks
  suppressed protector violations "by guessed consequence (security-relevant
  first)", says to write the spec with `write-tech-spec` and fill the new MR's
  planning block before merging, and ends "Never silence a violation: the fix
  must delete the expect entry". The dispatch prompt
  ([guardian-daily.ts](../../../src/cli/guardian-daily.ts)) says none of those
  three things. A guardian session receives both texts, so the wake message
  undercuts the brief it was dispatched with.
- The janitor's survey prompt ([janitor-survey.ts](../../../src/cli/janitor-survey.ts))
  restates its brief ([janitor.ts](../../../src/agents/janitor.ts)) almost
  sentence for sentence, including the MR limits, but the two already differ in
  how they name the skills: the prompt says "the refactoring and janitor
  skills", the brief says "the `refactoring` skill for the smell catalog and
  safety protocol".
- The steward's pair ([steward.ts](../../../src/agents/steward.ts),
  [steward-daily.ts](../../../src/cli/steward-daily.ts)) is mostly
  complementary: the wake names the pipeline and the wiki follow-up, the brief
  names the spec and planning-block rules. It shows the boundary rather than
  the defect.

The cost is a two-file edit for every instruction change, and a silent
divergence when one side is missed. The guardian case is not hypothetical: the
wake message a person sees in the run log no longer matches the rules the agent
is told to follow.

## Solution

Each daily role's job text has one definition, which both the agent brief and
the dispatch prompt read. The wake message keeps only what belongs to the wake:
which run this is, which project, and what was pointed at. A change to how the
guardian, janitor, or steward does its daily work becomes one edit, and a
session cannot be told two different versions of its job.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one Flue-free briefing per daily role, plus two consumers per role;
  no interface outside the agency package depends on it.

## User Stories

1. As an agency maintainer, I want a daily role's job text in one place, so an
   instruction change is one edit rather than one edit per consumer.
2. As a person reading a run log, I want the wake message and the system brief
   to agree, so I can trust that what I see is what the agent was told.
3. As the guardian, I want the wake message to carry the ranking order, the
   planning-block rule, and the no-silencing rule my brief has, so the first
   thing I read does not contradict the second.

## Implementation Decisions

- A briefing is a pure function of the run's own facts: the project path, the
  date, and (for the janitor) an optional focus. It is Flue-free so the CLI and
  the Flue agent module can both import it; today the CLI deliberately does not
  import anything that touches `@flue/runtime`.
- The agent's system brief composes its persona sentence with the briefing; the
  dispatcher's prompt composes the wake framing with the same briefing. The
  wake framing stays with the dispatcher because it is about who is waking the
  session, not about the job.
- The guardian's wake message regains the three rules it lost. This is the one
  intended behaviour change in the work and the task MR must name it as such,
  not present the change as a pure refactor.
- The steward keeps its current split. Its wake and brief are complementary,
  and the decision to leave it is recorded rather than implied.
- No new dependency. The agent image and the CLI ship from the same build, so
  one release carries both halves.

## Testing Decisions

Observe the behaviour at the existing CLI seam. The tests that already build a
daily prompt for the guardian, janitor, and steward are the prior art; each
gains an assertion that its prompt contains the role's briefing, so the two
cannot drift again without a failing test. The briefing itself needs no network
or runtime: a test asserts the facts it interpolates and that the guardian
briefing carries the three rules above. No new seam.

## Out of Scope

- The content of the skills the briefs point at (`janitor`, `refactoring`,
  `guardian`, `steward`).
- The shared rules block every MR role receives.
- The planner, developer, reviewer, tester, documenter, and operator briefs,
  which have no daily-dispatch twin.
- Rewriting prompt tone or structure beyond reconciling the drifted sentences.
- The merge-mode guardian brief and the janitor's mention and state-lane
  briefs; only the daily job text moves.
- Cron schedules, session naming, and image publication.

## Further Notes

Rejected alternative: drop the dispatcher prompt and let the system brief carry
everything. A wake has to say which run it is and what a manual invocation was
pointed at, and the workflow requires each wake to arrive as a visible user
turn, so the dispatcher must keep a message. The boundary above keeps that
message factual and puts the job text in one place.

Open question for the plan: whether the briefing belongs beside the agent
modules or beside the daily dispatch helper. Both are Flue-free today; the
choice is about which direction the package's import graph should run.
