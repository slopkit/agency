# Agency prompts and skills

A reference for what the Agency agents are told, which skills they carry, and
where the guidance has holes. It covers the runtime prompts (what an agent sees
in a session), not the prompts used to develop Agency itself.

It is about GitLab and GitHub. What the same roles are told in SlopKit Pile is in
[pile.md](pile.md).

There are eleven roles. Ten run on Flue; the operator runs on OpenCode. Most of
them get their guidance from five places; a role with a daily job adds a sixth.

## 1. Where guidance comes from

| Source | What it contributes | Loaded by |
| --- | --- | --- |
| **Layer `AGENTS.md`** | Long-form job instructions merged into the session's agent file. Four exist: `layers/agency`, `layers/devenv`, `layers/operator-kit`, `layers/persona-documenter`. | `rig` materialize (`files."AGENTS.md"`, mergeable) |
| **Role module** (`src/agents/<role>.ts`) | One role blurb, the shared rules, the persisted session block, and the memory digest. | `agentInstructions()` in `src/agents/shared.ts` |
| **Skills** | Short, triggerable procedures. Repo-local skills live in `src/skills/` and are mounted with `useSkill`; layer skills are pinned and mounted with `useLayerSkill`. | Role modules and layer definitions |
| **Relay wake prompt** | The one-off text for the event that woke the session: a human note, a label flip, a split, a merge, a green pipeline, a mention, a subscription. | `relay/prompts.ts`, `relay/agent-dispatch/merge.ts`, `src/relay/*-message.ts` |
| **Daily dispatch prompt** | The wake for a scheduled or manual daily job: the run's framing (project, date, pipeline) plus the role's job text. | `src/cli/guardian-daily.ts`, `src/cli/indexer-daily.ts`, `src/cli/janitor-survey.ts`, `src/cli/steward-daily.ts` |
| **Project files** | The child project's own `AGENTS.md`, `SECURITY.md`, `docs/`, `CODING_STANDARDS.md`, `.slopkit/` plans and specs. | The checkout; the skills tell the agent to read them |

The repository's own root `AGENTS.md` is for agents editing Agency. It is not
mounted into a role session.

### A daily role's job text has one home

The guardian's, janitor's, steward's, and indexer's daily jobs are written once
in `src/runtime/daily-briefings.ts`. Two consumers read it:

- the role module (`src/agents/guardian.ts`, `janitor.ts`, `steward.ts`,
  `indexer.ts`) joins it to the persona sentence for the session's system brief;
- the daily dispatcher (`src/cli/guardian-daily.ts`, `janitor-survey.ts`,
  `steward-daily.ts`, `indexer-daily.ts`) joins it to the run's framing for the
  wake.

Neither restates the job. Before the briefing existed, the guardian's wake said
nothing about the ranking order for a day's violations, the `write-tech-spec`
step, the planning block, or the no-silencing rule that its brief carries, so
the session's first user turn described a weaker job than the one it was
created with.

A briefing is a pure function of the facts that change the job, and only the
janitor has one: the optional focus of a manual run (`KIT_JANITOR_FOCUS`), which
is flattened to one line and quoted so operator text cannot read as a second
instruction. The date, project path, and pipeline belong to a single run, so
they stay with the dispatcher. The module imports nothing, reads no clock,
environment, or network, and is reached by relative path from both sides, so the
dispatcher never loads the Flue agent runtime.

Non-daily modes keep their own text: the guardian's merge brief, the janitor's
mention and `kit::refactor` lane briefs, the steward's mention brief, and the
indexer's mention brief. A mention session must not be told to gather a
seven-day window or finish with a daily wiki entry.

### The prompt an MR agent actually receives

1. **Layer AGENTS.md** files for every layer it composes.
2. **Role blurb**: "You are Richard (scaffolder). …" — one dense paragraph.
3. **Shared rules** — the same 16-bullet list for every MR role (the steward
   gets a carve-out for `glab`).
4. **Session block** — round number and notes persisted across CI runs.
5. **Memory digest** — the latest relevance-filtered wiki pages for the role.
6. **Wake prompt** — the event text, appended as the turn.

The operator, steward, and indexer are conversation-scoped, so later turns keep
their original create-time context and the relay prepends the MR facts to each
mention prompt instead.

## 2. The universal rules

These come from `SHARED_INSTRUCTIONS` in `src/agents/shared.ts`. Grouped by
intent:

**Environment**

- Shell commands already run in the project checkout; do not `cd` first.
- Work under `.slopkit/` for specs, plans, and notes.

**Writes**

- No unrestricted `glab` mutations. Use the mounted tools.
- Put changes on the current MR branch with `git_push_branch`
  (`commitMessage` + `paths`, omit `branch`). Pass `branch` only after
  `mr_open_draft`.
- Do not spend turns debating whether a push is allowed.

**State machine**

- One `mr_set_status` call per transition; it also applies draft/undraft and
  posts the changes-requested note.
- `mr_set_status` writes only while the MR is still at the status it read, or
  already at the target. When another role has moved it on, or sent it back
  after this call's own write landed, the call writes nothing and answers
  `movedOn` with the current status. A session cut off by a runtime rollout
  replays its last call, and the replay must not undo a newer status.
- `status::approved` is a signal to the tester, not a GitLab approval.
- Review/test rounds are capped at 10 since the last human answer or `blocked`.
- `status::blocked` is a person's stop; agents never set it. On budget
  exhaustion, ask with `mr_ask_human` and stop.
- Agents never press Approve in GitLab.

**Merge gate**

- Merging needs `status::deploy-approved`, a green latest pipeline (or none),
  and no conflicts. No human approval is involved: agents merge their own work.
- Each role keeps its lane: documenter `kit::docs`, guardian its
  `kit::spec` + `kit::protector`, janitor only `kit::refactor`.
- The guardian holds one open lane per project: while a `kit::protector` MR,
  or an epic or task split from a guardian spec, is still open, its daily run
  starts no session and `mr_open_draft` refuses its next spec
  (`src/gitlab/guardian-lane.ts`).
- Docs MRs may merge from `status::approved` when there is no `kit::preview`;
  with a preview they take the usual deploy-approval path.
- An open `human::question` refuses the merge. A red pipeline is a fix job for
  the role that owns green on the kind (developer, or the janitor/guardian on
  its own lane), in any waiting state but `draft` and `blocked`. Conflicts are
  resolved by merging the target branch into the MR.

**Questions and communication**

- `mr_ask_human` is the only way to ask for a person: it applies
  `human::question` and posts the question. A human reply (or removing the
  label) clears it and wakes the role.
- A check that fails for a reason the change did not cause is restarted with
  `mr_restart_job`, at most twice, before a person is asked.
- A note is for a person who already has the diff, description, plan, pipeline and
  status label in view, so it carries only what those do not show: a verdict and
  its findings, a check that failed or could not run, a decision and its reason.
  When there is nothing to add, one sentence is the whole note. `code-review` and
  `testing` show the shape.
- Say what you are starting, once: when this wake will change something, call
  `mr_announce` with one sentence naming the work before the read that takes
  minutes. A wake that asks nothing of the role posts no note, so a start note
  means work started. One per turn: a second call answers `already_announced`,
  and the next wake announces again. A run with no MR posts none. The steward
  carries the same rule without the tool, replying with `glab mr note` on a
  merge request it was named on and nothing for a daily run.
- Prefer one short action loop: change files → push → comment/status → stop.
- Right-size work: tiny changes become one `kit::task`, not a fan-out.
- Apply `unslop` to every human-facing artifact.

**Persistence**

- Session state (round, notes) survives CI invocations on the same MR.
- Group memory wiki via `memory_read` / `memory_write` / `memory_grep` /
  `memory_list`; a run timeline entry is written automatically after each run.

## 3. Roles

### Scaffolder — Richard

Sizes the brief, writes the SPEC, and splits merged work.

- **Skills:** `scaffolding`, `grilling`, `to-spec`, `to-tickets`;
  `write-tech-spec`, `write-tech-epic-plan`, `write-tech-task-plan`,
  `write-tech-pr-description`.
- **Prompt emphasis:** editing `SPEC.md` on an existing spec MR is allowed
  without prior approval; stay in `draft` until the human is satisfied; write
  the planning block after every `mr_open_draft`; prefer one `kit::task` for
  tiny work; retype a draft spec of one task or one epic in place with
  `mr_retype` instead of merging it; after a spec merge open epics only (or one tiny task); after an
  epic merge open tasks under it. The epic-split prompt and the mount now both
  use `write-tech-task-plan`.
- **Tools:** announce, comment, set status, open draft, update description,
  split to plans, push branch, ask human, restart job, retype, memory.

### Planner — Hermione

Deepens a task or epic plan and hands it off with `status::ready`. Records a task's blocking merge requests in the plan header's `blocked_by` list; a task with an unmerged blocker stays at `status::draft` with one comment naming them.

- **Skills:** `planning`, `domain-modeling`, `quality-bar`, `tdd`; layer
  `write-tech-task-plan`, `write-tech-epic-plan`, `write-tech-pr-description`,
  `security-and-hardening`.
- **Prompt emphasis:** behaviour, risks, dependencies, acceptance criteria, and
  proof — never a file-by-file table. Plans must respect `quality-bar`: name the
  tests and proofs that would satisfy a demanding senior engineer. When the work
  touches auth, input, secrets, sessions, uploads, storage, or third-party
  integrations, name the security risk and the check that proves it — only when
  relevant, never a boilerplate security section. Stay inside the plan. A task
  plan's header records its blocking merge requests in `blocked_by`, taken from
  the epic plan's `Blocked by` cell. The plan block and the status are the
  handoff: no confirmation is asked of a
  person, and `mr_ask_human` is only for a decision that changes the plan and
  that the plan cannot settle. Escalate to a spec with `mr_retype` when the
  task is too big.
- **Tools:** announce, comment, set status, update description, push branch,
  ask human, restart job, retype, memory.

### Developer — Elliot

Implements the task and performs the merge after deploy approval.

- **Skills:** `implement`, `quality-bar`, `domain-modeling`, `tdd`, `diagnosing-bugs`,
  `receiving-code-review`, `verification-before-completion`; layer
  `executing-plans`, `requesting-code-review`, `security-and-hardening`,
  `impeccable`, `write-tech-commit-message`, `write-tech-pr-description`. Runs
  with `agent-browser` and chromium.
- **Prompt emphasis:** `implement` is the one implementation workflow:
  in-progress → executing-plans → execution block → requesting-code-review →
  ready-for-review → merge step. Write the execution block (what was built,
  deviations with reasons, proof), leave the planning block alone. Use
  `security-and-hardening` for untrusted input, auth, secrets, sessions,
  uploads, storage, and third-party data. Use `impeccable` for UI work: run
  `$HOME/skills/impeccable/scripts/impeccable context`, follow
  `craft-floor.md`, verify with `agent-browser`. The tester is the UI design
  gate, so its changes-requested findings are mandatory. Write commit messages
  to `write-tech-commit-message`. Mark findings **mandatory** or **optional**.
  Use `devenv shell`. Merge when the pipeline is green and the MR is
  deploy-approved; ask with `mr_ask_human` when a decision is not yours.
- **Tools:** announce, comment, set status, update description, push branch,
  merge, ask human, restart job, retype, memory.

### Reviewer — Gilfoyle

Reviews implementation MRs.

- **Skills:** `reviewing`, `code-review`, `quality-bar`, `domain-modeling`, `tdd`; layer
  `security-and-hardening`, `impeccable`, `write-tech-pr-comment`,
  `write-tech-commit-message`. Runs with `agent-browser`.
- **Prompt emphasis:** review the diff against the plan and mark every finding
  **mandatory** or **optional**, never approve in GitLab, request changes or send
  the `approved` signal. Apply `quality-bar` as the shared Standards bar. Use
  `impeccable` for UI diffs (hierarchy, states, accessibility, copy). Write
  review comments to `write-tech-pr-comment` and check commits against
  `write-tech-commit-message`. The tester verifies the rendered preview and is
  the design gate, so do not re-litigate visuals it already passed. Use the
  security skill when the diff touches auth, input, secrets, sessions, uploads,
  storage, or integrations.
- **Tools:** announce, comment, set status, ask human, restart job, memory. No
  push, no merge.

### Tester — Donna

Verifies behaviour and sends the deploy signal.

- **Skills:** `testing`, `verification-before-completion`, `diagnosing-bugs`;
  layer `browser-testing-with-devtools`, `hunt`, `impeccable`. Runs with the
  `agent-browser` CLI and chromium, `hunt`, plus `devenv`.
- **Prompt emphasis:** verify every acceptance criterion on the preview; say
  which criterion could not be exercised; drive a real browser for UI work.
  Every project has a Hunt suite (its `hunt.toml` may be in a subdirectory):
  run it against the preview as the suite's README says, add on its own
  initiative the Scenario for each experience change (the first one when the
  suite is empty), and push the Feature, Steps, and read Snapshots to the MR
  branch before setting a status. Whenever a Scenario opened a browser, publish
  the run's screenshots in an MR comment, refactors included, and add a short
  `agent-browser record` recording when the MR changes a UI flow. Send the run
  to the hosted Hunt service and link it from the same comment.
  The tester is the human in the UI loop — no human is available in this
  automated flow — so the design decision is the tester's. Run
  `impeccable critique` or `audit` against the preview, compare it to
  `PRODUCT.md`/`DESIGN.md` and the plan, and set `changes-requested` with
  specific mandatory comments when the UI is not up to standard. Only a passing
  UI gets `deploy-approved`. Never approve an MR.
- **Tools:** announce, comment (with screenshots and recordings), set status, ask
  human, restart job, push branch, memory.

### Documenter — Barbara

Works inside the merge request, after the tester and before the final review.

- **Skills:** `write-tech-core`, `-how-to`, `-reference`, `-readme`,
  `-changelog`, `-commit-message`, plus `review-documentation` (the shared
  criteria it writes against and the reviewer judges by) and the
  `persona-documenter` layer prompt.
- **Prompt emphasis:** set `documenting`, document on the MR's own branch or
  skip, set `documented`. Skip is the default, and only two things earn a
  write: a page that is now false, or a user-visible change that needs a
  changelog line. Nothing derivable from the code — no export or flag tables,
  no precedence chains, no call graphs, no counts. Architecture is the one page
  allowed to describe structure, and it must stay true. The docs may not exceed
  `max(5, added + removed lines)` of the code change, and above 200 lines the
  run asks a human. Commits carry `Documented-by: bot-documenter`; the note is
  at most 400 characters. Never merges the feature MR; never edits agent
  instruction files, `.slopkit/`, or a spec under `docs/superpowers/`.
- **Tools:** announce, comment, set status, open draft (the sweep's `kit::docs`
  MR), update description, push branch, merge (`kit::docs` only), ask human,
  restart job, memory (lessons only).

### Steward — Alfred

Daily audit of the agency itself.

- **Skills:** `steward`; layer `brave-search`, `research`, `write-tech-spec`,
  `write-tech-pr-description`.
- **Prompt emphasis:** review every agent's setup and recent sessions, research
  current practice, write one draft `kit::spec` MR with a planning block. A
  scheduled run has no MR context, so the block is written with the `mrIid`
  that `mr_open_draft` returned, never with a raw description write.
  `brave-search` finds sources; `research` reads them from primary sources and
  captures the findings. Never change MR status, never merge, never read
  secrets. A mention on a merge request gets one short `glab mr note` naming the
  work before the research; a daily run names no MR, so it announces nothing.
- **Tools:** open draft, update description, ask human, restart job (refused: a
  steward session has no merge request of its own), session transcripts, web
  search, memory. May use `glab` for reads and MR replies. No start-note tool:
  the steward's announce rule is a reply, not a tool call.

### Guardian — House

Daily protector maintenance.

- **Skills:** `guardian`; layer `protector`, `write-tech-spec`,
  `write-tech-pr-description`. The `protector` layer installs the binary and its
  skill, and `guardian.ts` now mounts it.
- **Prompt emphasis:** make the protector layout current first; otherwise rank
  `.protector/expect.nix` findings, open one `kit::spec` MR for the top 1–5,
  merge it; at `deploy-approved`, verify the expect entry was removed and merge
  only then. A red pipeline on a `kit::protector` MR wakes the guardian in any
  waiting state: it reads the failing job and the `protector check` result and
  says whether it is a flake or a violation the fix still has. Its one status
  edge is `deploy-approved` → `changes-requested`, so outside that state it
  comments, and because its lane has no branch write it asks a human when the
  fix needs one. Refactors only; never silence a violation.
- **Tools:** announce, comment, set status, open draft, update description,
  merge, ask human, restart job, memory.

### Janitor — Winston

Quality pass in two lanes: direct refactors and planned structural work.

- **Skills:** `janitor`, `refactoring`, `code-review`, `quality-bar`, `domain-modeling`, `tdd`,
  `verification-before-completion`, `diagnosing-bugs`; layer
  `write-tech-spec`, `write-tech-pr-description`, `write-tech-pr-comment`,
  `write-tech-commit-message`, `security-and-hardening`. Runs in `devenv`, and
  its workdir is a full clone (depth 0) so history is part of the survey. The
  `devenv` layer ships `nix` as well as the CLI, so the dev shell works even
  when the runtime injects no nix, and its sandbox reaches the npm, crates.io,
  Go, and PyPI registries so a dependency adoption can actually install.
- **Prompt emphasis:** survey (the daily run, or a manual one) enters the
  project's own dev shell first, reads its rules and checks, ranks the smells,
  and opens at most one MR: a direct `kit::refactor`, or a planned `kit::spec`
  it does not implement. A project gets one clean-up a day and a merged refactor
  starts none, so `mr_open_draft` refuses a survey's second MR of the day. The
  project also carries at most one open `kit::refactor` MR and at most one
  planned `kit::spec` MR, and the tool refuses a second in either lane. The direct MR is either a tidy
  batch (three moves or ~300 lines) or one larger move on a seam that already
  exists: an API layer extracted into its own module/package/crate, one
  maintained dependency adopted in place of hand-written code (lockfile
  included, old code deleted), or a structural change whose only behavior
  deltas are declared in the MR.
  Contracts stay out: no public API, CLI flag, config key, persisted field, or
  user-visible result, no undeclared delta, no bug fix. A mention improves that
  MR and opens no status edges. The state lane owns a `kit::refactor` MR: ready
  → in-progress → ready-for-review, fix at changes-requested, merge at
  `deploy-approved` with a green pipeline once the diff is structure plus its
  declared deltas. A red pipeline in any waiting state is a fix job: push the
  fix and wait, and only at `deploy-approved` does a red pipeline move the MR to
  `changes-requested`. Never merge a non-refactor MR.
- **Tools:** announce, comment, set status, open draft, update description,
  push branch, merge, ask human, restart job, memory.

### Indexer — Ada

Daily knowledge-base maintenance, one project at a time.

- **Skills:** `indexer`; layer `write-tech-spec` for the decision entries.
- **Prompt emphasis:** read the project's page and the code map the map job
  wrote, then mine what changed since the last run in order — MR description
  blocks, human comments, human turns in session transcripts, commits. Record
  the decisions with the options that were rejected, and keep only what a check
  from the fixed catalog in the `indexer` skill can prove. An entry whose check
  fails moves out of the active page into one line of `history.md`; a superseded
  decision is replaced, never deleted. Never write `notes.md`, the code map, or
  `meta.md`, and never restate module structure in prose. A day with nothing
  changed and nothing stale is one line, then stop. A mention is a correction
  to one page: check the claim against the code, fix the page or defend it, and
  answer with `glab mr note`.
- **Tools:** session transcripts, memory and the checked page write. No comment,
  status, or merge, because its output is a wiki page rather than a merge request.

### Operator — Mycroft

Conversation-scoped orchestrator across projects.

- **Prompt source:** `layers/operator-kit/AGENTS.md` plus the `operator-skills`
  layer, `unslop`, and the OpenCode tool adapters. There is no Flue module and
  no label dispatch.
- **Skills:** the `operator-skills` layer mirrors every Agency-owned skill from
  `src/skills/` and pins the write-tech docs set (including
  `write-tech-changelog`). The operator also composes `impeccable`, `research`,
  `brave-search`, `security-and-hardening`, `browser-testing-with-devtools`,
  `protector`, the Superpowers pair, and the doc-writing skills.
- **Prompt emphasis:** name the project and object before acting; may set any
  status, but say so in a note; idle is normal; a subscription is a knock, not
  a task; your own writes do not come back to you, but one of them has an
  effect: a comment that names `@bot-<role>` starts that role on its MR, which
  is how you restart a stopped agent (a mention of `@bot-operator` in your own
  comment starts nothing); read a stuck agent's transcript before stopping it.
- **Tools:** MR tools (including ask human and restart job), plans, session transcripts,
  subscriptions, session stop, web search, memory.


## 4. The skill catalogue

### Agency workflow skills (repo-local, `src/skills/`)

| Skill | Used by | Contract it sets |
| --- | --- | --- |
| `scaffolding` | Scaffolder | Size the brief; retype tiny work to a task and one-epic work to an epic; split only after the spec's Delivery shape |
| `grilling` | Scaffolder | Ask the human one decision at a time via `mr_ask_human`; look up facts yourself |
| `to-spec` | Scaffolder | Turn the conversation and repo into `SPEC.md` without re-interviewing |
| `to-tickets` | Scaffolder | Cut vertical, independently reviewable tickets with blocking edges |
| `planning` | Planner | Deepen the plan; write the planning block and `blocked_by`; hand off with `status::ready` once blockers merge; retype up when too big |
| `domain-modeling` | Planner, Developer, Reviewer, Janitor | Maintain `CONTEXT.md` and ADRs while designing |
| `implement` | Developer | The one MR workflow: in-progress → executing-plans → execution block → requesting-code-review → ready-for-review → merge step |
| `quality-bar` | Planner, Developer, Reviewer, Janitor | The senior-engineer bar: legibility, deep modules, types, architecture, tidy commits, tests |
| `tdd` | Planner, Developer, Reviewer, Janitor | Red-green loop, seams, good-test rules, mocking guidance |
| `diagnosing-bugs` | Developer, Tester, Janitor | Build a tight failing signal before changing code |
| `receiving-code-review` | Developer | Verify feedback before implementing it; mandatory findings first, optional are judgement |
| `verification-before-completion` | Developer, Tester, Janitor | No completion claim without fresh evidence |
| `reviewing` | Reviewer | Two-axis review; `quality-bar` as the Standards bar; mandatory vs optional |
| `code-review` | Reviewer, Janitor | Standards axis + Spec axis against the diff |
| `testing` | Tester | Verify acceptance criteria; preview; browser procedure; Hunt Scenarios and screenshot evidence; UI design gate; deploy signal |
| `steward` | Steward | The daily audit: evidence, ranking, one draft spec |
| `guardian` | Guardian | Protector layout, expect backlog, spec, merge verification |
| `janitor` | Janitor | The survey / mention / state-lane procedure, the three change classes, and the direct-MR shapes |
| `refactoring` | Janitor | Structure vs declared deltas vs contract, the smell sweep, abstraction and extraction rules, dependency criteria |
| `indexer` | Indexer | The knowledge pass: the source order, the decision entry with rejected options, the fixed check catalog, retirement into `history.md`, and the mention reply |
| `unslop` | Every Flue role | Remove AI tells from human-facing prose |
| `brainstorming` | **Nobody** | A hard approval gate before creative work — currently unmounted |

### Writing skills (pinned from `slopkit/skills`)

| Skill | Mounted on | Covers |
| --- | --- | --- |
| `write-tech-core` | Every role mounting `layers/writing` (Scaffolder, Planner, Developer, Guardian, Janitor, Steward, Indexer, Operator), and the Documenter | Shared evidence, audience, structure, style, verification rules |
| `review-documentation` | Documenter, Reviewer | What earns a page, what the code already says, and how to judge a docs diff |
| `write-tech-spec` | Scaffolder, Guardian, Janitor, Steward | Problem, outcome, user stories, decisions, out of scope |
| `write-tech-epic-plan` | Scaffolder, Planner | Epic outcome, task boundaries, dependencies, acceptance, proof |
| `write-tech-task-plan` | Scaffolder, Planner | Task problem, behaviour, risks, acceptance, proof |
| `write-tech-pr-description` | Scaffolder, Planner, Developer, Guardian, Janitor, Steward | The change, its reason, review boundaries, verified evidence |
| `write-tech-pr-description-docs` | (unmounted) | A docs-MR description; the documenter writes no MR descriptions now |
| `write-tech-readme` | Documenter | Understand, try, use, navigate |
| `write-tech-getting-started` | (unmounted) | One verified path to first success |
| `write-tech-how-to` | Documenter | One goal-oriented task |
| `write-tech-reference` | Documenter | Commands, APIs, flags, schemas |
| `write-tech-landing` | (unmounted) | Public product landing page |
| `write-tech-blog-post` | (unmounted) | A focused claim and verified examples |
| `write-tech-pr-comment` | Documenter, Reviewer | Evidenced, actionable review comments |
| `write-tech-commit-message` | Documenter, Developer, Reviewer | One coherent change, reason, verified consequences |
| `write-tech-changelog` | Documenter | Existing changelog first, matching its style; new root `CHANGELOG.md` only when none exists |

### Fetched and layer skills

| Skill | Source | Mounted on |
| --- | --- | --- |
| `executing-plans` | `obra/superpowers` | Developer, Operator |
| `requesting-code-review` | `obra/superpowers` | Developer, Operator |
| `browser-testing-with-devtools` | `addyosmani/agent-skills` | Tester, Operator |
| `hunt` | `rig/layers/hunt` in `slopkit/hunt` (skill from `slopkit/skills`) | Tester |
| `security-and-hardening` | `addyosmani/agent-skills` | Planner, Developer, Reviewer, Janitor, Operator |
| `impeccable` | `pbakaus/impeccable` | Developer, Reviewer, Tester, Operator |
| `research` | `mattpocock/skills` | Steward, Operator |
| `brave-search` | `layers/brave-search` | Steward, Operator |
| `protector` | `layers/protector` | Guardian, Operator |
| `writing` layer | `layers/writing` | Scaffolder, Planner, Developer, Guardian, Janitor, Steward, Operator |
| `quickpage` | `layers/quickpage` (skill from `slopkit/skills`) | Every role, Operator included |
| `review-writing` layer (`write-tech-core`, commit message, PR comment, PR description) | `layers/review-writing` | Developer, Reviewer, Janitor |
| `operator-skills` layer | `layers/operator-skills` | Operator (every Agency-owned skill plus the write-tech docs set) |
| `unslop` layer | kit layer | Operator |

`review-writing` carries `write-tech-core` and `write-tech-pr-description` because the comment and
commit skills open with "Read write-tech-core first" and the reviewer checks descriptions. A role
activates `write-tech-core` with every other `write-tech-*` skill, and `useLayerSkill` turns a
`../<name>/SKILL.md` link into the skill's name; `src/agents/skill-dependencies.test.ts` and the
`agency-skill-links` check keep both true.

## 5. Wake prompts

A wake is the turn that starts a session's work. The relay sends most of them;
a daily job sends its own.

### Relay prompts

These are the texts the relay hands a role as the turn that woke it.

| Trigger | Prompt essence | Role |
| --- | --- | --- |
| Human note | The note body, plus the subscription line when relevant; a re-run says a human changed labels or commented | Label/mention/previous-note role |
| Operator note naming `@bot-<role>` | The note body and MR context; a re-run says the operator asked by mentioning the role | Each role the note names, never the operator |
| MR opened by a human with a `kit::*` kind | "MR !N opened by X with kit::task and status::draft"; the relay adds `draft` when no status exists | Role for that kind |
| `kit::*` or `status::*` label change | "MR !N kit/status labels updated" | Role resolved from labels |
| `kit::spec` merge | 9-step split: size, epics only (or one tiny task), write plans, open drafts, comment | Scaffolder (`split`) |
| `kit::epic` merge | 7-step split: task plans under the epic only (`write-tech-task-plan`), dependency order, open drafts, comment | Scaffolder (`epic-split`) |
| Last listed blocker merged | Blocker's number (and title) merged, every listed blocker has merged and the task is unblocked; continue its handoff | The waiting draft task's planner |
| `status::testing-done` | "Document this change on this branch or skip; commit with a `Documented-by` trailer; set `documented`; do not merge this MR" | Documenter |
| `status::documented` | "Invoke `review-documentation`; judge the documentation, then set `deploy-approved` or `changes-requested`" | Reviewer |
| Pipeline failed | "Fix it, push, and wait; you will be woken on the next result. If it is not yours, ask a human" | The kind's green owner: developer, janitor on a `kit::refactor`, guardian on a `kit::protector` (guardian: triage only, no push, ask a human when the fix needs a branch write) |
| Third consecutive failure | "Do not attempt another fix; call `mr_ask_human` and name what keeps failing" | The same owner that got the first two |
| Green pipeline + deploy-approved | "Call `mr_merge` now; if it refuses, say why and stop" | Developer (Documenter for docs) |
| Human answered an open question | "human::question cleared — read their reply and continue" | Role resolved from the labels |
| Steward mention | "Ignore daily mode; act on this MR; reply with `glab mr note -R`" | Steward |
| Janitor mention | MR context, the note, and "improve this MR; push small fixes, do not change its status or merge it" | Janitor |
| Indexer mention | "Indexer mention: a human corrected this project's knowledge base", the MR context, and "fix the page or defend it; do not change this MR's status or merge it; reply with `glab mr note`" | Indexer |
| Operator mention | MR context, note, and the warning that the checkout is not this MR | Operator |
| Operator start | "Start or continue the operator conversation; one chat-stack checkout; clone projects on demand" | Operator |
| Subscription hit | Project, object, status, URL, ref, and "decide whether to act; you may ignore it" | Operator |

Separate from prompts: the relay posts a **silent-wake note** when a
reply-expecting wake produces no assistant text or tool outcome within 120
seconds *and* its session is not running, after re-sending the wake once; a wake
whose second attempt is silent too is the one the MR hears about, and an
insufficient-balance refusal posts the note at once. That note names the role,
the reason and the retry, and is not itself a prompt.

The marker a wake leaves is not a prompt either: a comment naming a role collects
👀 when its run starts and ✅ when it ends, a wake with no comment collects the
pair on the MR, and ❌ from the relay means no run was reached at all — it never
stands in for the silent-wake note. `relay/README.md` § Wake markers holds the
rule, and `src/relay/wake-markers.ts` the implementation.

### Daily dispatch prompts

The daily jobs are CI jobs that dispatch their session from a CLI, not
through the relay. These prompts are the run's framing followed by that role's
briefing from `src/runtime/daily-briefings.ts`, so the wake repeats the job
text the session already has instead of paraphrasing it.

| Job | Framing, then the briefing | Role |
| --- | --- | --- |
| `kit:guardian-review` (daily cron) | "Daily guardian review for `<project>` on `<date>`." | Guardian |
| `kit:janitor-review` (daily cron) and `kit:janitor-survey` (manual job) | "Code-quality survey for `<project>` on `<date>`." | Janitor |
| `steward-review` (daily maintenance pipeline) | "Daily steward review for `<date>`", the pipeline sentence when the job knows it ("read that run's stalled-merges and cleanup jobs first"), then the briefing | Steward |
| `kit:indexer-review` (daily cron) | "Knowledge-base run for `<project>` on `<date>`", then the briefing | Indexer |

The janitor's briefing carries the optional focus of a manual run, because the
focus is part of the job rather than of the framing.

`kit:documenter-sweep` (daily) and `kit:documenter-sweep-now` (manual job) are
the one daily lane that runs on that dispatcher without a briefing: their turn
is built in `src/cli/documenter-sweep.ts` and names the changes the sweep found,
because that list is the run's whole input and a day with nothing missing
dispatches nothing.

## 6. Coverage matrix

| Discipline | Scaf | Plan | Dev | Rev | Test | Doc | Stew | Guard | Jan | Idx | Ops |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| Discovery / interview | ✓ | | | | | | | | | | |
| Spec writing | ✓ | | | | | | ✓ | ✓ | ✓ | | ✓ |
| Plan writing | ✓ | ✓ | | | | | | | ✓ | | ✓ |
| Test-first implementation | | | ✓ | | | | | | ✓ | | |
| Debugging loop | | | ✓ | | ✓ | | | | | | |
| Code quality bar | | ✓ | ✓ | ✓ | | | | | ✓ | | ✓ |
| Code review | | | ✓ | ✓ | | | | | ✓ | | ✓ |
| Security hardening | | ✓ | ✓ | ✓ | | | | | ✓ | | ✓ |
| Browser / preview testing | | | ✓ | ✓ | ✓ | | | | | | ✓ |
| Hunt end-to-end Scenarios | | | | | ✓ | | | | | | |
| UI design critique | | | ✓ | ✓ | ✓ | | | | | | ✓ |
| Documentation | | | | | | ✓ | | | | ✓ | ✓ |
| Changelog | | | | | | ✓ | | | | | ✓ |
| Research (primary sources) | | | | | | | ✓ | | | | ✓ |
| Agent audit | | | | | | | ✓ | | | | |
| Protector / refactor | | | | | | | | ✓ | ✓ | | ✓ |
| Repo orchestration | | | | | | | | | | | ✓ |
| Prose style (`unslop`) | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |
| Memory wiki | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ | ✓ |

## 7. What is missing

This file describes the working tree. The `slopkit/skills` MRs that add
`write-tech-changelog` and make it reuse an existing changelog are merged
(MR !2 and !5); the Agency MR is open. Treat the resolved list below as the
intended state until it lands.

### Resolved in this pass

- **Guardian mounts `protector`.** `guardian.ts` calls
  `useLayerSkill("protector")`, so the dangling reference in the guardian skill
  now resolves.
- **Scaffolder mounts `write-tech-task-plan`,** and the epic-split relay prompt
  names the task-plan contract instead of the epic-plan one.
- **`implementing` is gone.** Its useful parts (work loop, execution block,
  in-session review, changes-requested loop, round budget, merge step) are
  folded into `implement`, which is now the developer's only implementation
  workflow. The reference to the unmounted `code-review` skill is gone.
- **Security has an authoring owner.** `security-and-hardening` is on the
  planner and the developer as well as the reviewer.
- **Design has owners.** `impeccable` is on the developer, reviewer, and tester.
  The tester runs `critique`/`audit` against the preview and is the design gate.
- **The documenter owns the changelog.** `write-tech-changelog` is mounted and
  the persona prompt defines the existing-changelog contract and the new
  root `CHANGELOG.md` fallback. Its size is bounded by the change, not by the
  size of the file.
- **Documentation has one criterion.** `review-documentation` says what earns a
  page; the documenter writes against it and the reviewer judges by it, so the
  two cannot drift into different standards.
- **Writing contracts sit on the roles that write.** `write-tech-commit-message`
  is on the developer and reviewer; `write-tech-pr-comment` is on the reviewer.
  Both stay on the documenter.
- **One severity vocabulary.** Reviewer, developer, `reviewing`,
  `receiving-code-review`, and the implement skill all say **mandatory** and
  **optional**. The earlier three-tier scale is gone.
- **`quality-bar` is shared.** Planner and reviewer mount it alongside the
  developer, so the Standards axis has a common bar.
- **Steward research.** `research` is mounted next to `brave-search`.
- **The security checklist is vendored.** The reviewer, planner, developer,
  and operator get `references/security-checklist.md` at the agent root, where
  `security-and-hardening`'s relative path resolves.
- **The operator gets the agency skill set.** The `operator-skills` layer
  mirrors every Agency-owned skill from `src/skills/` and pins the write-tech
  docs set, so the operator no longer depends on implicit layer discovery for
  its own procedures.

### Decisions recorded

- **The tester is the human/design gate for UI.** In an automated flow no human
  is in the loop. The tester already drives a real browser against the preview,
  so it runs `impeccable critique`/`audit`, compares the result to
  `PRODUCT.md`/`DESIGN.md` and the plan, and requests changes on a bad result.
  The reviewer judges the diff; the developer fixes. Only a passing UI gets
  `deploy-approved`.
- **The tester owns the Hunt scenario lane.** It composes the `hunt` layer, so
  it runs the project's Gherkin Scenarios against the preview and writes the
  Scenario an experience change needs. A Scenario the tester writes lands on the
  MR branch with `git_push_branch`, and its run screenshots, with a recording of
  a changed UI flow, are uploaded into an MR comment, so the developer reviews the failing product and a person reviews
  the end result instead of trusting a green pipeline. The tester still does not
  merge or approve; it hands a passing MR to the documenter.
- **The browser is on the roles that need it.** `agent-browser` and chromium are
  composed by the developer, reviewer, and operator (the tester already had
  them) so `impeccable`'s browser-first critique and audit run against a real
  browser, not a fetched HTML guess. The `impeccable` layer also allows GitHub
  egress because its engine downloads from GitHub.
- **Severity is a two-word contract.** Mandatory findings block the return to
  review. Optional findings are judgement calls that the developer must either
  fix or explain. This is deliberately smaller than the three-tier scale it
  replaces.

### Broken or dead wiring

1. **`brainstorming` has no caller.** The skill exists in `src/skills/` and
   enforces an approval gate before creative work. No role mounts it. The
   scaffolder has `grilling` and `scaffolding` instead.
2. **The reviewer carries no `write-tech-core`.** It mounts only
   `write-tech-commit-message`, `write-tech-pr-comment` and
   `review-documentation`, so its review comments follow the specialized skills
   without the base evidence and style rules. The artifact roles get core with
   `layers/writing`.
3. **`.slopkit/agents/` and `.slopkit/skills/` are documented but not loaded.**
   The repository `AGENTS.md` describes them as optional per-project overlays.
   No code reads them. A child project cannot adjust a role prompt or add a
   skill without rebuilding the image. This pass does not change that.
4. **The security checklist is vendored.** `layers/fetched-skills` ships
   `security-checklist.md` at the agent root, where the skill's
   `../../references/security-checklist.md` path resolves, and `reviewing` now
   points at it instead of telling the reviewer to ignore it.
5. **The changelog contract is merged.** `write-tech-changelog` is on
   `slopkit/skills` main, and the Agency pin points at a commit that is an
   ancestor of that main.
6. **The indexer's map line is never set.** The daily dispatcher reads
   `KIT_INDEXER_MAP_LINE` and no job sets it, so the wake carries the framing
   and the briefing only; what the map did reaches the session through
   `meta.md`.

### Gaps in coverage

1. **Testing is preview- and browser-shaped.** There is no API, CLI, contract,
   load, or migration testing skill. A backend-only project gets the same
   `testing` skill as a web app, minus the browser step.
2. **No data or compatibility discipline.** Nothing covers schema migrations,
   rolling deploys, API versioning, or backwards compatibility. For a
   self-hosted product with a Postgres state store, that is a real hole.
3. **No release versioning automation.** The documenter can maintain
   `CHANGELOG.md`, but nothing bumps a version, tags a release, or turns
   `Unreleased` into release notes. The project publishes a package and a
   public site.
4. **CI triage has no skill.** The relay wakes the pipeline's green owner on a
   red pipeline and says "fix it", but there is no procedure for reading the failed job,
   separating flake from regression, or deciding when a failure is not theirs.
5. **The developer has no comment contract for blockers.** The round budget and
   `blocked` state are in the shared prompt, but the shape of a good blocker or
   escalation note is not. `write-tech-pr-comment` is now on the reviewer, not
   the developer.
6. **The guardian's spec conflicts with the writing contract.** The guardian
   skill asks for "the proposed refactor (exact files)", while `write-tech-*`
   says a plan never lists per-file changes. One of the two should change.

## 8. Suggested order

If the goal is the largest gain per remaining change:

1. Decide the fate of `.slopkit/agents` and `.slopkit/skills`: implement the
   loader, or delete the claim from `AGENTS.md`.
2. Give the reviewer `write-tech-core` so its comments sit on the same base as
   the artifacts they judge.
3. Add the disciplines with no owner: data migrations, compatibility, and CI
   triage.
4. Add release automation on top of the changelog: version bump, tag, and
   release notes from `## [Unreleased]`.
5. Fix the guardian skill's "exact files" wording so it matches `write-tech-*`.
6. Give the developer a comment contract for blocker and escalation notes.
7. Decide whether `brainstorming` should be mounted or deleted.
