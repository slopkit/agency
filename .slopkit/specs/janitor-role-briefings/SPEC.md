---
mr_iid: 182
---
# One home for each daily role's job text

## Problem Statement

A daily role's job is written twice. The Flue agent module carries it as the
session's system instructions, and the CLI that dispatches the run carries a
prompt that becomes the session's first user turn. Both claim to describe the
same day's work, and they have drifted.

Read on the default branch:

- The guardian's brief ([guardian.ts](../../../src/agents/guardian.ts)) ranks
  suppressed protector violations "by guessed consequence (security-relevant
  first)", says to write the spec with `write-tech-spec` and fill the new MR's
  planning block before merging, and ends "Never silence a violation: the fix
  must delete the expect entry". Its dispatch prompt
  ([guardian-daily.ts](../../../src/cli/guardian-daily.ts)) says none of those
  three things. A guardian session reads both texts, so the first thing it is
  told can undercut its brief.
- The janitor's survey prompt ([janitor-survey.ts](../../../src/cli/janitor-survey.ts))
  restates its brief ([janitor.ts](../../../src/agents/janitor.ts)) almost
  sentence for sentence, including the MR limits, but the two already differ on
  which skills to use: the prompt says "the refactoring and janitor skills", the
  brief says "the `refactoring` skill for the smell catalog and safety
  protocol".
- The steward's pair ([steward.ts](../../../src/agents/steward.ts),
  [steward-daily.ts](../../../src/cli/steward-daily.ts)) overlaps instead of
  complementing: both say research best practices and open at most one draft
  `kit::spec` MR, while the planning-block rule and the evidence window each
  appear on one side only. The brief leaves out which evidence to gather, the
  wake leaves out how the spec must be written, and either side can be edited
  alone.

The cost is a two-file edit for every instruction change, and a silent
divergence when one side is missed. The guardian case is already real: the
message a person reads in the run log no longer states the rules the agent is
told to follow.

## Solution

Each daily role's job text has one definition. The agent's system brief and the
dispatcher's wake both read it, so an instruction change is one edit and a wake
cannot contradict the brief it was sent with. The wake keeps only what belongs
to the wake: which run this is, which project, what a manual invocation was
pointed at, and which pipeline dispatched it.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: three briefings and two consumers each, with no interface outside
  the agency package depending on it.

## User Stories

1. As an agency maintainer, I want a daily role's job text in one place, so an
   instruction change is one edit rather than one per consumer.
2. As a person reading a run log, I want the wake message and the system brief
   to agree, so what I see is what the agent was told.
3. As the guardian, I want the wake to carry the ranking order, the
   planning-block rule, and the no-silencing rule my brief already has, so my
   first instruction does not contradict the rest.
4. As the steward, I want the evidence window and the planning-block rule in
   one text, so a review is told how to gather and write evidence whichever
   side I read first.

## Implementation Decisions

- A briefing is a pure function of the facts that change the job, nothing else.
  Only the janitor has one: the optional focus of a manual run. The guardian and
  steward briefings are constant. The date, project path, and pipeline belong
  to the wake and stay with the dispatcher. A briefing never reads the
  environment, a clock, or an MR.
- The agent's system brief is its persona sentence plus its briefing. The
  dispatcher's prompt is its wake framing plus the same briefing. The persona
  sentence stays with the agent module because the wake does not speak as the
  agent.
- The guardian's wake gains the three rules its brief has, because it now
  carries the brief's daily job text. Nothing is added to the session's rule
  set: the rules were already in the system brief. The wake's content does
  change, so the task MR names it as an intended change to the wake rather than
  presenting the work as a pure refactor.
- The janitor's briefing uses the brief's phrasing for its skills, "the
  `refactoring` skill for the smell catalog and safety protocol". The survey
  prompt stops naming the `janitor` skill; the agent module mounts it either
  way.
- The steward is included. Its briefing carries the whole review job: read
  yesterday's wiki entry, gather evidence for the last 7 days plus open
  `kit::*` MRs, research current practice, open at most one draft `kit::spec`
  MR when the evidence supports it, write that spec with `write-tech-spec` and
  fill the new MR's planning block before leaving the run, never change MR
  status and never merge, and finish with a daily wiki entry. Its wake keeps the
  date and the pipeline sentence, including the pointer at that run's
  `stalled-merges` and cleanup jobs. Reconciling "propose improvements as ONE
  spec MR" with "at most one, if evidence-backed" keeps the stricter rule, so
  no run opens a spec MR on a hunch.
- The briefing module sits with the shared daily-dispatch runtime code that both
  consumers already read, not beside the agent modules. The CLI must not import
  a module that carries the Flue agent runtime, and the dispatcher has no reason
  to reach into the agent directory. Both import the briefing by relative path
  inside the package, so the package's export map does not change.
- No new dependency. The agent image and the CLI ship from the same build, so
  one release carries both halves.

## Testing Decisions

Observe the behaviour at the seams that already exist.

The prior art is the prompt tests beside each dispatcher
([guardian-daily.test.ts](../../../src/cli/guardian-daily.test.ts),
[janitor-survey.test.ts](../../../src/cli/janitor-survey.test.ts),
[steward-daily.test.ts](../../../src/cli/steward-daily.test.ts)). Each gains
one assertion that its built prompt contains the role's briefing text as the
briefing returns it, not a paraphrase, so the wake and the brief cannot drift
again without a red test.

The briefing functions get their own tests, with no runtime or network. They
assert the facts a briefing interpolates (the janitor's focus, and its absence
when a run has none), the guardian's three rules by name, the steward's evidence
window and planning-block rule, and that the guardian and steward briefings
ignore run facts they are not given.

The agent module has no unit seam today because it imports the Flue runtime at
load. That is fine: both consumers read the same returned string, so the
dispatcher-side assertion covers the path that can regress. Do not add a new
seam for the agent module.

## Out of Scope

- The content of the skills the briefs point at (`janitor`, `refactoring`,
  `guardian`, `steward`).
- The shared rules block every MR role receives.
- The planner, developer, reviewer, tester, documenter, and operator briefs,
  which have no daily-dispatch twin.
- The guardian's merge-mode brief, the janitor's mention and state-lane briefs,
  and the steward's mention brief; only the daily job text moves.
- Rewriting prompt tone or structure beyond reconciling the drifted sentences.
- Cron schedules, session naming, and image publication.

## Further Notes

Rejected alternative: drop the dispatcher prompt and let the system brief carry
everything. A wake has to say which run it is and what a manual invocation was
pointed at, and the workflow requires each wake to arrive as a visible user
turn, so the dispatcher keeps a message. The boundary above keeps that message
factual and puts the job text in one place.

Change from the draft: it left the steward's split as it is and called the two
texts complementary. They are not. Both name the research and the one-spec
limit, and only one side carries the planning-block rule or the evidence
window. Leaving the steward out would keep the defect this spec exists to
remove, so it is in. If the human would rather leave the steward untouched, the
outcome narrows to the guardian and the janitor and the spec says so at review.

The draft also left open where the briefing lives and had every briefing take
the project path and the date. Neither briefing uses those facts; they are wake
framing. The decision above closes both points.
