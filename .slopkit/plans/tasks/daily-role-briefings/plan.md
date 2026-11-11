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

Three daily roles carry their job twice on `main`, and the copies have already diverged.

- The guardian's system brief (`src/agents/guardian.ts`) ranks suppressed violations "by guessed consequence (security-relevant first)", says to write the spec with `write-tech-spec` and fill the new MR's planning block before merging, and ends "Never silence a violation: the fix must delete the expect entry". Its dispatch prompt (`src/cli/guardian-daily.ts`) says none of the three; it says only "rank its suppressed violations, open ONE draft kit::spec MR … (refactor-only), then merge it". The wake is the session's first user turn, so the last thing the session reads contradicts the brief it was created with.
- The janitor's survey prompt restates its brief sentence for sentence but names its skills differently ("the refactoring and janitor skills" against "the `refactoring` skill for the smell catalog and safety protocol"), and only the brief carries the size cap ("at most three moves or roughly 300 changed lines"), "prefer direct work", and "never open an empty MR".
- The steward's pair overlaps instead of complementing: both name the research and the one-spec limit, the planning-block rule is brief-only, the evidence window is wake-only.

The cost is a two-file edit for every instruction change and a silent divergence when one side is missed. The guardian case is already live in the run log: a person reading it sees a job statement the agent was not given.

The two texts are not interchangeable either. The brief persists for the whole session; the wake is one turn. A rule the wake omits is still in force, but a wake that states a weaker job is the instruction the session acts on first.

## In scope

- One briefing per daily role, a pure function of only the facts that change the job: the janitor's optional manual focus. The guardian's and steward's briefings take nothing.
- The daily system brief composed as persona sentence plus briefing; the daily wake composed as run framing plus the same briefing string, not a paraphrase of it.
- The guardian's wake gaining the three rules its brief already has: the consequence ranking order, the `write-tech-spec` plus planning-block step, and the no-silencing rule. This is an intended change to what a guardian session reads first, not a pure refactor, and the MR says so.
- The janitor's briefing adopting the brief's skill phrasing and keeping the size cap and the no-empty-MR rule, so the survey wake stops naming the `janitor` skill while still stating both MR limits.
- The steward's daily briefing carrying the whole review job: yesterday's wiki entry, the evidence window, the evidence-backed one-spec limit, the `write-tech-spec` plus planning-block rule, never change status / never merge / never edit secrets values, and the closing daily wiki entry.
- The steward's wake keeping the run facts: the date and, when the caller knows it, the pipeline sentence pointing at that run's `stalled-merges` and cleanup jobs.
- One assertion per existing dispatcher prompt test that its built prompt carries the briefing's own returned string, plus tests of the briefings themselves.
- The briefing living with the shared daily-dispatch runtime code both consumers already read, importable by relative path inside the package, with no dependencies of its own: no Flue runtime, no clock, no network, no export-map change.

## Out of scope

- The content of the `janitor`, `refactoring`, `guardian`, and `steward` skills.
- The shared rules block every MR role receives, and the per-role swaps inside it.
- The planner, developer, reviewer, tester, documenter, and operator briefs.
- Every other mode of the three roles: the guardian's merge-mode brief, the janitor's mention and state-lane briefs, the steward's mention brief. Only the daily job text moves, so those texts read as they do today.
- Prompt tone or structure beyond reconciling the drifted sentences.
- Cron schedules, session naming, image publication, and child-project pinning of the agency package.
- A new test seam for the agent modules, which import the Flue runtime at load.
- Documentation prose that quotes these prompts; the documenter lane owns it after merge.

## Risks and unknowns

- **The steward's mention mode shares today's base text with the daily job.** If the new daily briefing is composed into mention mode, a mention session is told to gather a seven-day evidence window and finish with a daily wiki entry. The check is that a mention-mode brief contains no daily-only line and reads as it does today. Fallback: mention mode keeps its own mode text; the overlap between that text and the daily job then remains and is named as accepted, not grown.
- **The two halves ship on different clocks.** The dispatcher runs from the agency package the child project pins, while the agent image is `agency-<role>:latest`. For one rollout window a child can run a new wake against an old brief, or the reverse. The check is that each text reads completely on its own: a reviewer reading the wake without the brief, and the brief without the wake, finds a whole job. Fallback: none needed — a skewed pair is exactly today's state and no worse.
- **The agent module has no unit seam**, so how persona and briefing are joined is visible only in the diff. The check is that the persona sentence and the briefing stay two named values joined once, so a reviewer reads the join; the plan does not add a seam.
- **Reconciling the wording can drop a rule silently.** The check is that each briefing's tests name every rule it must carry per role, so a missing rule is a red test rather than a lost sentence.
- **The janitor's focus is operator text entering a persistent system brief.** `KIT_JANITOR_FOCUS` reaches both texts; the risk is a multi-line or imperative value turning into a second instruction. The check is a briefing test whose focus contains a newline and an imperative and still lands inside the one pointer clause. A whitespace-only focus reads as no focus at all.
- **A same-date re-run cannot change the brief's focus.** Sessions are named per project and date, so a second manual run prompts the existing session: its system brief still states the first focus while the wake states the current one. Pre-existing, not made worse, and named here so it is not read as a regression. Fallback if it matters: a separate task on session identity, not this one.

## Dependencies

None. The three roles move in one change because they share one briefing home and one test shape; a half-migration would leave two homes for the role that moved and is not shippable on its own.

## Approach

Put the briefing with the daily-dispatch runtime code the dispatchers already import, so a CLI never reaches into the agent modules and the Flue runtime stays out of the dispatcher's import graph. That code is the natural home because the job text belongs to the daily dispatch, not to any one consumer: the dispatcher builds a wake from it, the agent module builds a brief from it. Keep the module dependency-free so it is importable from both sides without dragging a runtime along.

Each agent module composes its persona sentence and the briefing. The persona line stays with the agent because the wake does not speak as the agent. Each dispatcher composes its run framing — date, project path, and the steward's pipeline when the caller knows it — and the same briefing. Only the janitor's briefing takes a fact, and it takes the focus rather than the date or project path, because the focus is part of the job while the date and project are the framing of one run.

Modes are handled per mode: the guardian's merge brief, the janitor's mention and state-lane briefs, and the steward's mention brief keep their own text and never compose the daily briefing. The rejected alternative — one mode string with placeholders for every mode — would put the daily-only rules ("finish with a daily wiki entry") in front of sessions that must not follow them.

Rejected: dropping the dispatch prompt and letting the system brief carry everything. A wake has to say which run it is and what a manual invocation was pointed at, and the workflow requires each wake to arrive as a visible user turn.

The module and function names, the exact split of framing from job text in each string, and the join are the developer's call, as long as the same returned string is what both consumers carry.

## Acceptance criteria

- A maintainer changes one sentence of a daily role's job text and both the wake that role's dispatcher sends and the system brief that role's agent composes carry the new sentence, with no second place to edit.
- A guardian daily run's first message states the consequence ranking order (security-relevant first), the `write-tech-spec` plus planning-block step before merging, and the never-silence rule that requires deleting the expect entry.
- A guardian or steward daily run on two different dates, projects, and pipelines carries job text identical to the other run's; only the run framing differs.
- A steward daily run whose dispatcher knows the pipeline names that pipeline and points at that run's `stalled-merges` and cleanup jobs; a run with no pipeline id carries no such sentence rather than an empty value.
- A janitor survey run pointed at a path names that path in both its system brief and its wake; a run with no focus, or a whitespace-only focus, carries no pointer sentence in either.
- A janitor survey wake names "the `refactoring` skill for the smell catalog and safety protocol", does not name the `janitor` skill, and still states the direct-refactor limit, the planned-spec limit, the size cap, and the no-empty-MR rule.
- The steward's daily briefing states the evidence window, the evidence-backed at-most-one limit (zero allowed), the `write-tech-spec` plus planning-block rule, the never-change-status and never-merge and never-edit-secrets rule, and the closing daily wiki entry.
- A person mentioned in a steward session, a guardian session on a `kit::protector` MR, and a janitor session in mention or state-lane mode read the same text they read today, with no daily-only instruction among it.
- A dispatch of any of the three daily roles runs with no Flue agent module loaded: the dispatcher's import graph holds the briefings and not the agent modules.
- Every wake still names the run facts a person in the log needs: the date and the project path and, for the steward, the pipeline.

## Proof

- `npm test` and `npm run check:types` are green.
- The three dispatcher prompt suites pass, each with one added assertion that the built prompt carries the briefing's own returned string (compared to that value, not to a hand-typed sentence), so paraphrasing the text in a dispatcher turns the test red.
- New briefing tests pass without a runtime or a network, asserting per role: the guardian's three rules by their content, the steward's six items, the janitor's limits and its focus present, absent, and whitespace-only, and a focus containing a newline and an imperative staying inside the one pointer clause.
- The guardian and steward briefings are called with differing run facts and return the same string — or take no argument at all, which the type shows.
- An import-graph walk from each dispatcher, using the pattern the tools surface guard already uses, finds no agent module and no `@flue/runtime` in the graph.
- A diff of a guardian wake built on the branch against `main` shows the three rules added and the layout and spec-MR sentences unchanged, which is what the MR's "intended wake change" claim rests on.
- The diff leaves the guardian merge brief, the janitor mention and state-lane briefs, and the steward mention text on unchanged lines, which is how a reviewer confirms those modes still read as they do.
- One manual `kit:janitor-review` run on a project after merge shows the wake and the system brief agreeing; named as the after-merge observation, not a gate.

## Open decisions

- None blocking. If the human wants the steward's mention text to carry the daily review job as well, that is a separate task: it changes what a mention session is asked to do, which this task deliberately leaves alone.
