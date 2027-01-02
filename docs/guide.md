# Agency guide

Node 26 + Flue agents and a GitLab CI template for an agentic development loop.
Child projects keep app code at the repo root and put all kit state under `.slopkit/`.

## Quick start (this package)

```bash
devenv shell   # Node 26 + FLUE_MODEL
npm ci
npm test
npm run check:types
```

Lint and typecheck both run through oxlint; see `docs/checks.md` for what each command covers, and
`docs/maintenance-checks.md` for the scheduled jobs and the flake check that fails by name on a stale
`npmDepsHash`.

Run an agent (needs provider API key, e.g. `DEEPSEEK_API_KEY`):

```bash
npx flue run src/agents/scaffolder.ts --message "ping"
```

## Child projects

1. Add `.slopkit/config.ts` (see `templates/child/.slopkit/config.ts`).
2. Include the CI template:

```yaml
include:
  - project: 'slopkit/agency'
    ref: 'main'
    file: '/templates/gitlab-ci/agentic.yml'
```

3. Set CI variables: `DEEPSEEK_API_KEY` (or key for `FLUE_MODEL`), `GITLAB_TOKEN`.

Optional: deploy `relay/` to forward GitLab webhooks into `kit:sync-webhook`.

## Agents

Scaffolder → Planner → Developer → Reviewer → Tester → Documenter → Reviewer. Status is a state
machine; `mr_set_status` applies labels plus draft side effects. The documentation step happens
inside the MR: after the tester sets `status::testing-done`, the documenter writes on the MR's own
branch or skips, and the reviewer approves the documentation before `status::deploy-approved`. A merge
needs `status::deploy-approved` and a green pipeline — no human approval. Agents merge their own work. The one thing that asks for a person
is a question: `mr_ask_human` applies `human::question` and posts the question, a human reply clears
the label and wakes the agent, and `mr_merge` refuses while the question is open. A merge also clears
every `status::*` label — status describes live work, and a merged MR has none — whether it came from
`mr_merge` or from the GitLab console. A `kit::task` whose task plan header lists unmerged blockers
in `blocked_by` stays at `status::draft` when an agent moves it to `status::ready`: one comment names
each unmerged blocker and its state, and no person is asked. A person's console approval still moves
it to ready. See `AGENTS.md`.

A role restarts a failed CI job of its own merge request with `mr_restart_job`, at most twice for the
same job on the same commit, and asks a person after that. See `docs/architecture/dispatch.md`,
*Restarting a failed job*.

A wake leaves a marker where it was asked. A comment naming `@bot-<role>` gets 👀 when that role's run
for the wake starts and ✅ when it ends, cast as the role with its own token; a wake with no comment —
a `status::*` transition, an approval, a pipeline result — gets the pair on the MR. A comment marks
itself whatever woke the role, and only the absence of a comment moves the marker to the MR. ❌ marks
the other case: the relay could not hand the wake to any run. A delivered wake that then went silent
keeps its note and no ❌, so a reader sees one or the other, never both, and a retry never replaces a
✅ with 👀. See `relay/README.md` § Wake markers.

An agent that starts work says so. `mr_announce` posts one short note naming what the wake is about
to change, before the reading that takes minutes, so a long run reads as work rather than a dead
session. The rule has one home, the shared instruction block every role composes, and the exception
matters as much: a wake that asks nothing of that role posts no note, so a start note means work
actually started. One note per wake. A second call in the same turn answers `already_announced`, the
next wake announces again, and a run with no MR to announce on, such as a survey or a daily review,
returns nothing. The tool writes the `<!-- kit:start-note -->` mark into the body, never the model,
so preflight still anchors the skip rule on the newest real report: a run that announced and then
died cannot make the retry a person is waiting for look already answered. A start note stays out of
later prompts' note list, because it is the run talking about itself. The steward keeps the rule
without the tool, since its daily run has no MR: a mention on a merge request gets one
`glab mr note`.

The **janitor** is a parallel quality lane, not a step in that chain. It surveys the project (manual
`kit:janitor-survey`, the daily `kit:janitor-review` the relay plays, or `@bot-janitor` on an MR) and ships one
`kit::refactor` MR: a tidy batch, or one larger move — extracting an API layer into its own module,
package, or crate, adopting a maintained dependency in place of hand-written code, or a structural
change whose only behavior deltas are declared (HTML nesting that renders the same, log wording) —
or plans structural work that needs a design decision as a `kit::spec` MR it does not implement.
Public APIs, config keys, and user-visible results stay out of its lane. A `kit::refactor` MR still
goes through reviewer and tester; the janitor merges it at
`status::deploy-approved` with a green pipeline, and only that lane, because the tool scopes the
janitor's merge to `kit::refactor`. A project gets one clean-up a day: a run opens at most one MR,
direct or planned, and a merged refactor does not start the next one. `mr_open_draft` refuses a survey
an MR when the janitor has already opened one that UTC day; a mention on an MR may still get its plan,
which then counts as the day's. A lane (`kit::refactor`, or a planned `kit::spec`) holds one open MR on
any day. The epics and tasks a merged plan splits into are other roles' work and run to
the end. A survey that finds nothing writes one wiki note and opens no MR.

Three roles are outside that MR chain and are never resolved from a label: the **steward**
(`@bot-steward`, daily maintenance review), the **indexer** (`@bot-indexer`, the per-project
knowledge base), and the **operator** (`@bot-operator`, a chat session across projects). The operator composes OpenCode as its work service rather than Flue, so it has no
agent module and no status-machine edges; its tools reach it through the OpenCode adapters scoped by
its row in `src/tools/acl.ts`. See [The operator session](#the-operator-session) for how it starts,
[Session control](#session-control-transcripts-and-stop) for the transcripts and stop tools, and
[Operator dispatch](#operator-dispatch) for starting an agent from the operator.

The indexer keeps one page per project in the memory wiki under `shared/projects/<slug>/`. Its map
job builds the code map from `textDocument/documentSymbol` answers plus a syntax pass for import
edges, caps the global page at 600 lines, and writes one page per module; the session writes the
knowledge pages (`index.md`, `decisions.md`, `known-issues.md`, `runbook.md`, `ownership.md`,
`glossary.md`, `invariants.md`, `history.md`) and never touches `notes.md`, the map, or `meta.md`.
Checks are a closed catalog described in the `indexer` skill because the page is model-authored and
the indexer's checked write runs what it names before the wiki write. A failing check refuses the
write on a project named in `KIT_INDEXER_ENFORCED_PROJECTS` (a comma list of `group/project`);
every other project is in dry run and reports each check's outcome while still writing the page.
Every map run also writes the
project's row in `shared/projects/index.md`, the registry `memory_project_list` reads; the row
points at the project's page and takes its summary from that page. `npm run indexer:registry-backfill`
fills the table for project pages that predate the map run. Every role's brief names its own
project's page. The map is measured by
`npm run eval:indexer`, which compares an agent with the map against one with `grep` only and passes
only when accuracy holds and median tokens fall to 60% or less. The daily run is the map job and
then the session in one CI job (`kit:indexer-review`), so a failed map is never followed by a session
reading yesterday's; `kit:indexer-map` and `kit:indexer-survey` are the manual halves, and
the relay plays `kit:indexer-review` daily where `KIT_DAILY_JOBS` names `indexer`. A mention on a merge request starts the
indexer's correction session: check the claim against the code, then fix the page or defend it, and
reply with `glab mr note`. See `docs/maintenance-checks.md` for the jobs and their gates.

The daily `stalled-merges` job asks two questions and files their answers in one issue labelled
`kit::stalled-merges` per project: which approved work merge requests have no merge step left, and
which open work merge requests sit on a status label whose role never ran (`!229` was ready for
review for 18 h while every attempt to wake the developer answered 503). The second names the merge
request, its status label, the role that owes the move and how many hours it has owed it. It also
names merged MRs that kept a `status::*` label in the same issue and trace, and it closes the tracker
once every merge request its last clean scan recorded is accounted for by tonight's read, a merge, a
close, or a label removed while still open.
A finding from either question gets one re-drive wake per waiting period through the relay's
token-gated `POST /api/redrive`; the second night on the same status clock names the merge request
for a person instead, and the issue's ledger records what each attempt did. See
`docs/maintenance-checks.md`.

Plans and merge-request descriptions follow one contract from `slopkit/skills`: `write-tech-spec`,
`write-tech-epic-plan`, `write-tech-task-plan`, and `write-tech-pr-description`. `layers/writing`
mounts them on the roles that write artifacts; `layers/persona-documenter` mounts the pages the
documenter writes, and `src/skills/review-documentation` is the shared criterion the documenter writes
against and the reviewer judges by. Each layer carries the same pin in its own `skills.nix`, because `rig publish`
archives a layer as a self-contained flake; a test fails if the two copies drift. A plan names
behaviour, risks, dependencies, acceptance criteria, and proof — never what changes in each file. A
description carries a planning block (outcome, plan link, problem, what changes) and an execution
block (what differs from the plan, what the tests do not cover). It is written for someone deciding
whether to open the plan or the diff, so the criteria, risks and approach stay in the plan file. Both
blocks are written with `mr_update_description`, which replaces only its own block. A third block is the relay's session index: one line per session that worked the MR —
role, session name, and a link to `RIG_RUNTIME_URL/sessions/<name>` — keyed by session name so a
session dispatched again updates its line instead of adding one. No agent writes it, so a plan
write, an execution write, a docs MR's whole-body write, and a plan-file push all leave it alone,
and a session the runtime wiped on merge stays in it as a record. Without `RIG_RUNTIME_URL` the line
names the role and the session and carries no link. A session with no MR in context, such as a
scheduled steward run, passes the `mrIid` that `mr_open_draft` returned, and may write only an MR
its own identity opened.

### Publishing pages: the `quickpage` layer

Every role, the operator included, composes `layers/quickpage`. It mounts the `quickpage` skill from
`slopkit/skills`, which teaches an agent to publish an MDX page to quickpage, keep notes beside it,
look pages up, and answer a reader's comment. The agent never builds MDX locally: it pushes, and the
remote rejects a bad page with `remote: build failed:` and the compile error. The layer allows egress to
`quickpage.slopkit.dev` and `roast.slopkit.dev` only. `GAWK_PUSH_TOKEN` is optional (the relay forwards it from its own env to every session): without it the skill
still loads and an agent that needs to publish reports the missing token. The skill passes the token to
git per command and never writes it to a file. The layer carries the same `skills.nix` pin as the
other skill layers, so a test fails if the copies drift.

### SlopKit feedback: the `slopkit-feedback` layer

Agents use SlopKit's own tools all day, so they are told to say when one gets in the way. Every Flue
role composes `layers/slopkit-feedback` through `agents/role.nix`. It declares the optional secret
`MOB_API_KEY`, allows egress to `community.slopkit.dev` only, and carries the `slopkit-feedback` skill:
search Mob first, vote or comment on an existing suggestion, and write at most one new suggestion per
session through Mob's JSON API (`/api/v1`).

Feedback is **opt-in per project**. `KIT_FEEDBACK_PROJECTS` (a comma list of `group/project`, `*` for
all) names the projects that take part; it is set in this repository's `.gitlab-ci.yml`, so the relay
deploy and the agency's own daily lanes both read it, and `slopkit/agency` is the first project on it.
The relay forwards `MOB_API_KEY` on session create only to sessions of a listed project
(`feedbackCreateEnv`, inside `roleCreateEnv`); a daily lane uses its own `CI_PROJECT_PATH`. Without the
key a session mounts no skill and its instructions do not mention feedback, so a project that has not
opted in never sees it. The operator, which spans projects, does not take part.

`MOB_API_KEY` is a Mob API key, a JWT whose `scope` claim names what it may do. Make it on
community.slopkit.dev/account/api-keys, signed in as the account the agents should post as, with
`suggestion.read`, `suggestion.create`, `comment.create` and `vote.create`, and store it as a masked
CI/CD variable on `slopkit/agency`. Revoking it there stops every session at once.

## The operator session

The operator is not tied to one MR or one project. It is one long-lived conversation that works out
of a scratch clone of `slopkit/chat-stack`, cloning another project only when it decides to work
there.

There are three ways to reach the conversation, all of them producing the same session name:

| Start | Conversation id | Where the id comes from |
|---|---|---|
| Rig runtime UI | You pick it | The conversation you open |
| `npm run operator:start -- --conversation-id <id>` | You pick it (`KIT_OPERATOR_CONVERSATION` also works) | The flag, for scripting a start; no CI job |
| `@bot-operator` mention on an MR | Derived | `` `${mrIid}-${projectId}` ``, so no human has to choose one |

The same id always maps to the same session (`agency-operator-<id>`, conversation thread
`bot-operator-<id>`), so a second prompt continues the thread instead of starting a new one. Ids are
trimmed and must match `[A-Za-z0-9][A-Za-z0-9._-]*`: they become a session-name segment, so `/`,
`:`, and spaces are rejected.

A mention is the case with no human to pick an id. The relay derives one from the mentioning MR
(`mentionConversationKey` in `src/runtime/session.ts`), so two mentions on the same MR reach the same
session and a mention on another MR gets another. The operator is never an MR-scoped session: the
generic path's `agency-<projectId>-<iid>-operator` and its `kit-mr-<iid>-operator` thread stay
unused.

The operator has no MR clone, so the relay takes the same structural exception it takes for the
steward: `getByName` then `create` or `prompt` on the runtime API, with `resolveClone` and the
trigger route never applied. The trigger route carries no create-time env, and the operator needs
it. The relay creates a session on the first mention (agent `repo.slopkit.dev/agency-operator:latest`,
workdir a clone of `slopkit/chat-stack`) and prompts it on the next. A create that races another is
folded into a prompt of whichever session won, which is the only guard against two sessions per
conversation.

A subscription hit is the one other path onto a session the relay did not create: it prompts the
session already stored on the subscription row, which is the name the operator's own tools wrote when
the subscription was made. When that session is gone the hit is logged and dropped, because the relay
has no name of its own to recreate it with.

Both entry points start a session with its `KIT_SESSION_NAME`, and the relay
forwards the operator's PAT and the runtime pair from its own env. The Rig
runtime UI opens a conversation directly and passes no create env, so the
session gets the operator-kit layer secrets (its `GITLAB_TOKEN`, the model key)
but not the three create-env extras. Such a session has no name to subscribe
under and no runtime token to stop another session with. The tools say so rather
than guessing an identity: the subscription tools return "no session name in
env", and `session_stop` returns "runtime client not configured". Start those
sessions through `operator-start` or an `@bot-operator` mention.

A Flue session keeps the `initialData` of its create. The operator session outlives the mention that
started it, so a mention prompt carries its own MR context (`operatorMentionPrompt`): project, title,
URL, author, note, and the `glab mr note -R <project>` reminder. The MR being mentioned need not be
the directory the session is working in.

The session's env comes from the create call (`operatorCreateEnv` in `src/runtime/operator-env.ts`),
which returns `undefined` when it would be empty so callers can omit `env`:

| Input | Becomes | Why |
|---|---|---|
| `KIT_TOKEN_OPERATOR` | `GITLAB_TOKEN` | The operator PAT. Without it every GitLab tool fails with "No GitLab token". Not forwarded when `RIG_TOKEN_OPERATOR` is set: the session then gets it from that child token's bag ([rig-child-tokens.md](rig-child-tokens.md)). |
| `KIT_MEMORY_GROUP` (or `CI_PROJECT_NAMESPACE`) | `KIT_MEMORY_GROUP` | The kit-memory wiki target. Rig sessions do not inherit the CI job env, so `memory_*` has no target without it. |
| `FLUE_DATABASE_URL` | `FLUE_DATABASE_URL` | The transcripts DSN, so transcripts do not need a kubectl tunnel. It travels only in this create payload. The operator composes no flue layer, and the operator-kit secretspec must not declare it. |
| `RIG_RUNTIME_URL` + a control token the caller mints (`mintOperatorControlToken`) | `RIG_RUNTIME_URL` + `KIT_SESSION_CONTROL_TOKEN` | Forwarded as a pair so `session_stop` can reach the runtime. The caller mints the token with its administrative `RIG_RUNTIME_TOKEN` (`src/runtime/rig-mint.ts`): no scope, `manages: ["label:agency"]` (a hosted tenant: its own label), so it lists, reads, stops and deletes Agency's role sessions and nothing else. One per operator session (label `agency/operator-control/<session>`), 24 hours, its id logged; each wake of a running session uploads a fresh one to `$HOME/uploads/kit/session-control-token`, which `session_stop` reads before the env (`refreshOperatorControlToken`). The administrative token itself is never forwarded: the operator reads untrusted MR text, so whatever its env holds a prompt injection can print, and Rig refuses a create env holding it (400). |
| `KIT_SESSION_NAME` (from the caller's `ownerSession`) | `KIT_SESSION_NAME` | This session's own name, so `session_stop` and the subscription tools can refuse a call that names themselves. Both entry points supply it (`agencyOperatorSessionName`). It does not count toward "there is something to forward": a create carrying only this returns `undefined` like an empty one. |
| `DEEPSEEK_API_KEY` | `DEEPSEEK_API_KEY` | The model key. Rig sessions do not inherit the runtime's env, so the first model call fails without it. |
| `ANTHROPIC_API_KEY` / `OPENAI_API_KEY` | same names | Ride along when the human configured another provider. |
| `BRAVE_API_KEY` | `BRAVE_API_KEY` | Web search. Missing only disables search. |
| `GAWK_PUSH_TOKEN` | `GAWK_PUSH_TOKEN` | quickpage push token (`layers/quickpage`). Missing only stops page publishing; not in the readiness audit. Every role session gets it too, from `roleCreateEnv`. |
| `KIT_OPERATOR_REPO_URL` | `KIT_OPERATOR_REPO_URL` | The chat-stack clone the session owns, when the caller overrides the default. |
| `GITLAB_HOST` | `GITLAB_HOST` | Always set last, defaulting to `gitlab.techtailors.net`, so resolvers do not fall back to an inherited `CI_API_V4_URL`. |

The inbound webhook secret (`KIT_WEBHOOK_TOKEN` / `GITLAB_WEBHOOK_TOKEN`) is never forwarded: with
it a session could forge webhooks, and Rig refuses it. Project hooks are reconciled from the relay's
CI (`scripts/reconcile-project-hooks.ts`).

That is eight inputs as `operatorEnvAudit` counts them (the runtime pair, `RIG_RUNTIME_URL` +
`RIG_RUNTIME_TOKEN` on the relay, counts once, because half a pair mints nothing), which is the number the start panel and `GET /api/operator/env` report.

The workdir URL has one named home, `OPERATOR_REPO_URL_DEFAULT` in
`src/runtime/operator-env.ts`. `KIT_OPERATOR_REPO_URL` overrides it, and both entry points read it
through `operatorChatStackUrl` (`relay/dispatch.ts`) or inline (`src/cli/operator-start.ts`).

## Session control: transcripts and stop

The operator reads the Flue transcript of any agent and stops a session that is stuck, through the
same OpenCode adapters as its other tools (`layers/operator-kit`).

`session_transcripts` answers how much work a session did: counters, and the last forty stream rows.
What was decided needs a different shape. `session_transcript_window` starts at a person's turn and
prints the log that follows — assistant text, each tool call by name with 100 characters of its
input, each result as a size and an `out:<batch>.<index>` reference — and ends at the next human turn
or after 20 lines, returning the cursor for the next window. `session_transcript_output` resolves one
of those references by re-reading the record from the Postgres stream, so it survives a restart and
works from another machine. Human is a payload question, not only an entry-name one: a turn typed into
the runtime UI is human, and a relay-delivered turn is human when its text carries the relay's
`Note:` line, which the steward, operator and indexer mention prompts write. So a person's mention
opens the window even though it arrived inside a dispatched wake, and a scheduled run does not. An
ordinary merge-request-note wake is a different shape: the preflight prompt lists that comment under
`### Recent MR notes` with no `Note:` line, so it reads as machinery and the window opens on some
later turn or not at all. The indexer and the steward carry both tools beside the operator: the
indexer reads a person's words to learn a decision, the steward reads other agents' work.

`session_stop` names its target two ways: an exact `sessionName`, or `projectId` plus `role` with an
optional `mrIid`. The triple goes through `agencySessionName`, the same helper the relay builds
session names with, so a triple resolves to the name the relay actually dispatched, including the
`push-` slot when `mrIid` is `0` or absent. It matches one entry from `RuntimeClient.list()` on exact
name; zero matches and multiple matches both return an error and stop nothing.

Stop means delete. `RuntimeClient` exposes no stop route, and Rig's delete aborts the run and wipes
the session. The tool never writes a `status::` label on another MR (its authority is the runtime
token, not a state-machine edge) and never re-dispatches. A stopped session comes back from the next
label-driven relay event, from a fresh operator prompt, or — the route the operator has from inside
the MR — from a comment the operator writes naming `@bot-<role>` (see § Operator dispatch).

Two refusals, both returned as an error rather than thrown, and both before the runtime call: the
caller's own session, compared against `KIT_SESSION_NAME`, and any name under the operator's session
prefix, so the operator cannot stop an operator session even when it cannot tell whose it is.

When `RIG_RUNTIME_URL` and `KIT_SESSION_CONTROL_TOKEN` are not both set in the session, the client factory in
`src/runtime/session-control.ts` returns `null` and the tool answers `runtime client not configured`
instead of throwing at the model. A session created by the relay or by `operator:start` gets the pair
from `operatorCreateEnv`. A session started without that env, or with only one half of the pair,
lands on the not-configured path.

## Operator dispatch

An operator comment that names `@bot-<role>` starts that role on the MR, whether or not it has run
there before. It is how the operator restarts a session it stopped without asking a person to visit
the MR and type "retry": the stop is the delete, and the comment is the deliberate second step, so
the transcript and the MR agree on who was asked to run the work again.

The relay's note path drops every bot author before it reads the body, because a bot note is the loop
signal the preflight latch exists for. The operator is the one exception, and it is decided by the
GitLab **user id** behind `KIT_TOKEN_OPERATOR` — read once from `/user` per token value and cached for
the process — never by username: a webhook payload claims its author, and the operator's credential
may be a group access token whose bot username is not `bot-operator` at all. An unset token, a failed
`/user` read (not cached, so the next note retries), a read without an id, or a payload without an id
all answer "not the operator", and the note is dropped as before.

An operator note dispatches only the roles it names. Labels and the previous note's author contribute
nothing (that is `resolveDispatchRoles` with `mentionsOnly`), `@bot-operator` never dispatches the
operator itself, and the note writes no label and does not answer a `human::question`. The wake is an
explicit request, so it carries `requestedByOperator` into `decidePreflight`: a role that already
posted would otherwise be skipped by the already-posted latch, and the re-run line in its prompt says
the operator asked for the run rather than claiming a human changed something. The relay logs
`actor=operator` for the note and records the dispatch event with `reason=operator_note`, so an
operator-requested wake is distinguishable from a person's comment after the fact.

## Role images

Every `agency-<role>` image composes the agency layer, which ships the text tools the agent
scripts and docs call: `sed`, `awk`, `diff`, `rg` and `glab`, on top of what the flue and git
layers provide; `ps`, `pkill`, `getent`, `file` and `tar` come from Rig's base layer. `scripts/wait-ci.sh` needs `glab`, and `memory_grep` takes its `rg` path instead
of the grep fallback. The `agency-session-tools` flake check asserts all of them resolve in the
`developer` and `steward` roots, and `flake-checks` runs it on MRs that touch `layers/`, `agents/`
or the flake. Dropping one fails CI, not a live session.

Git in a role's shell commits as the role's bot: the image sets `GIT_CONFIG_SYSTEM` to a config with
its name and address. It has the lowest priority, so a repository's own settings win.

## Layout

- `src/` — Flue agents, tools, sync, GitLab helpers. The shared pieces worth knowing before adding
  a module: `src/errors.ts` (`errorMessage`), `src/gitlab/env.ts` (`gitlabApiUrl` and `gitlabToken`
  rules), `src/gitlab/http.ts` (`gitlabRequest`), `src/util/process.ts` (`runProcess`), and
  `src/tools/metadata.ts` (tool text and enums for both the Flue wrappers and the OpenCode
  adapters), plus `src/runtime/daily-session.ts` (`dispatchDailySession`: the find → prune →
  prompt-or-replace order shared by `guardian-daily`, `janitor-survey`, and `steward-daily`, so a
  new daily role passes its name, prompt, and clone instead of copying that order).
  `docs/checks.md` says which of them a new module should reuse.
- `templates/gitlab-ci/agentic.yml` — child CI include; `.kit_node` installs the agency git
  checkout plus `@flue/cli` and an explicit `@slopkit/runtime-client` version in every install
  call, so a restored `node_modules` cache that already holds the same agency commit cannot leave
  the daily steward/guardian/janitor/operator CLIs without their runtime client
- `templates/child/` / `project-template/` — minimal child example
- `relay/` — webhook acceptor, plus the signed-in console it serves at `/` (`relay/console/`;
  `relay/README.md` covers auth, the inbox rules and the routes). Design rationale and the
  prototype set live in `.slopkit/specs/relay-console/SPEC.md` and `docs/prototypes/relay-console/`

## License

[EUPL-1.2](../LICENSE)
