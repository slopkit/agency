# Research — asserting a declared roster against the forge

Findings behind `.slopkit/specs/steward-a-roster-nobody-asserts/SPEC.md`. Each claim is followed by
the source that owns it, read on 2026-12-10.

## What the forge can answer

**A username lookup is a conclusive existence test.** `GET /users?username=:username`, and "Username
search is case-insensitive" — so `bot-indexer` and `Bot-Indexer` are one question, not two. The same
page notes that the users list, unless `exclude_internal=true` is passed, "does not exclude bot users
for projects", so a bot identity is returned by the same call rather than hidden from it.
Source: <https://docs.gitlab.com/api/users/>

**Membership must be read with inherited members included.** `GET /groups/:id/members/all` lists
inherited membership as well as direct membership, and "only their membership with the highest
`access_level` is returned" — one row per user, so a comparison against a declared level does not
have to de-duplicate entries. Source: <https://docs.gitlab.com/api/group_members/>

**A variable's presence is a separate read with a separate privilege.** `GET
/groups/:id/variables/:key` returns one group-level variable. Reading it needs more than the
membership read needs, which is why the check classifies an unreadable answer as `unknown` instead of
`missing`. Source: <https://docs.gitlab.com/api/group_level_variables/>

**The live readings in this run.** `GET /users?username=bot-indexer` returned `[]`; `GET
/groups/slopkit/members/all` returned eighteen entries with every other declared role present
(`bot-scaffolder`, `bot-planner`, `bot-developer`, `bot-reviewer`, `bot-tester`, `bot-debugger`,
`bot-documenter`, `bot-steward`, `bot-guardian`, `bot-janitor`, `bot-operator`, plus `kit-relay` and
the access-token bot users) and no `bot-indexer`. The group variable could not be read with this
session's Reporter credential, so its state is `unknown` here and the spec does not claim otherwise.

## Why a declared-versus-observed loop, and not another hand-kept list

**Reconciliation is a control loop over desired and current state.** "In robotics and automation, a
control loop is a non-terminating loop that regulates the state of a system ... the thermostat acts to
bring the current state closer to the desired state." A control loop needs both sides to be readable
and comparable, which is exactly what the roster lacks today: the desired side is a list in code and
the current side is a member list nobody reads.
Source: <https://kubernetes.io/docs/concepts/architecture/controller/>

**An agent needs ground truth from the environment, not from its own summary.** "During execution,
it's crucial for the agents to gain 'ground truth' from the environment at each step (such as tool
call results or code execution) to assess its progress." Tonight's failure is the same shape one
level up: the nightly report assessed the fleet from what the fleet produced, and a role that produces
nothing produced no signal. Source: <https://www.anthropic.com/engineering/building-effective-agents>
(published 2024-12-19)

**Long-running work is joined by artifacts, not memory.** The pattern for work that spans sessions is
"leaving clear artifacts for the next session", with progress committed and summarised so that "an
agent ... [does not] have to guess at what had happened". A roster line is that artifact for the
fleet: it lets the next review read a fact instead of re-deriving one from a week of session history.
Source: <https://www.anthropic.com/engineering/effective-harnesses-for-long-running-agents>

## What this implies for the design

1. The declared side must come from the list the minter iterates, not from prose. The docs promised
   `bot-indexer` and its lane for weeks while no user existed, so prose is the least trustworthy
   source in the repository for this question.
2. The live side must be read with the call that includes inherited membership, or a role granted at
   group level reads as absent.
3. Three answers, three names: present, absent, unreadable. Collapsing unreadable into absent turns a
   credential problem into a phantom missing agent, and collapsing absent into present is the bug
   itself.
4. The assertion belongs on a schedule, next to the reports it joins, and it must be read-only:
   minting is a write, writes need the admin credential, and a check that needs the strongest
   credential in the group to run nightly is a bigger risk than the drift it reports.
