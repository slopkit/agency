# CI Status Checks

## Wait for CI Pipeline

After pushing changes, use the `scripts/wait-ci.sh` script to wait for the current commit's CI
pipeline to complete and view the full logs:

```bash
./scripts/wait-ci.sh
```

This script:

1. Gets the current commit SHA
2. Waits for the pipeline to be created (up to 60 seconds)
3. Polls for pipeline completion
4. Outputs the full log of each job when finished
5. Exits immediately after the pipeline completes

Exit codes:

- `0` - Pipeline succeeded
- `1` - Pipeline failed or was canceled

## Manual CI Status Check

Use `glab ci list --per-page 5` to list recent pipelines.

Use `GLAB_NO_PROMPT=1 glab ci status --live` to monitor CI pipeline status in real-time.

## GitLab Instance Configuration

```bash
GITLAB_HOST=gitlab.techtailors.net
```

## Package CI

Agency package checks run on Node 26 (`npm ci`, `npm run check:types`, `npm test`). Child projects
include `templates/gitlab-ci/agentic.yml` (the shared stage order, with its jobs in `sync`) and need
`GITLAB_TOKEN` plus a model provider key on the Rig runtime.

A CI job must prove it did the work, not just that it exited. Every ref `deploy` feeds into
`deploy.nix` is proven present by `kit:assert-secrets` (a named red job) and again by the first step
of `deploy` itself; a nightly cleanup that fails any deletion exits non-zero and ends its trace with
`deleted=… failed=…` (or `archived=… failed=…`).

---

# SlopKit Agentic Workflow

This repo is the `@slopkit/agency` package: Flue agents, a GitLab CI sync template, and the
kit-relay acceptor that creates Rig sessions.

## Hybrid local ↔ GitLab

- All agentic files live under **`.slopkit/`** (config, specs, plans, notes, optional agent/skill overlays).
- Edit plans and code locally with Cursor / Claude / OpenCode.
- **Push** → kit-relay push webhook upserts existing GitLab issues/MRs from `.slopkit/` (title + description). Setup/`ensure-webhook` (or first relay contact) registers `push_events`.
- **GitLab comments/description edits** → webhook → `kit:sync-webhook` writes back into `.slopkit/` (sync MR on conflict).
- Conversations are mirrored in `notes.md` beside each work item.

## Agents

Agents do **not** run as CI jobs. Webhooks hit **kit-relay**, which creates or
prompts named Rig sessions. Flue runs inside those sessions.

| Agent | Role |
|--------|------|
| Scaffolder | Size specs; tiny → one `kit::task`; larger → epics then tasks on epic merge; refine `kit::spec` MRs |
| Planner | Deepen draft `kit::epic` / `kit::task` plans |
| Developer | Implement on the plan MR; ready-for-review; merge after tester deploy-approve when CI is green |
| Reviewer | Request changes or approve |
| Tester | Preview verify with Hunt Scenarios; write new Scenarios and screenshot evidence; request fixes or deploy-approve |
| Documenter | Inside the MR, after testing: document the change on its own branch or skip, one short note; the reviewer approves the docs; a daily sweep catches merges that skipped the step and prunes stale docs |
| Steward | Daily: review every agency agent's setup/work, research practice, open one draft `kit::spec` MR. Mention `@bot-steward` on an MR for a one-off review. |
| Guardian | Daily per enrolled project: align the protector layout (legacy root `protector.stack.nix`/`protector.expect.nix` → `.protector/`, regenerate with `protector sync`), then rank the `.protector/expect.nix` backlog, open + merge one `kit::spec` MR (refactor-only, `kit::protector`); at `deploy-approved` verify the fix resolves the violation and merge, else request changes. |
| Janitor | Quality pass. **Survey** (manual `kit:janitor-survey`, the daily `kit:janitor-review` cron, or the sweep a merged `kit::refactor` starts): enter the project's dev shell, read its rules and checks, sweep for duplication, dead code, wrong abstractions, readability traps, an API layer that belongs in its own module/package, and hand-written code a maintained dependency already solves, then open at most one direct `kit::refactor` MR (a tidy batch, or one larger move: an extraction on an existing seam, a dependency adoption that deletes what it replaces, or a structural change with declared micro-deltas) and at most one planned `kit::spec` MR (structural work it does not implement). Only one of each is open at a time: `mr_open_draft` refuses a second, and the relay's post-merge sweep waits for the cron while either is open. Public APIs, config keys, and user-visible results are out of its lane, and every behavior delta must be declared in the MR. **Mention** (`@bot-janitor` on an MR): small fixes pushed to that MR branch plus a note; larger work becomes a separate spec. **State lane** (`kit::refactor` MR): ready → in-progress → ready-for-review, fix at changes-requested, and merge at `deploy-approved` once the pipeline is green. |
| Indexer | Daily per enrolled project: keep that project's knowledge base true in the memory wiki (`shared/projects/<slug>/`). A deterministic map job (`kit:indexer-map`) writes the code map from language-server symbols plus a syntax pass; the session mines MR descriptions, human comments, human transcript turns, and commits for decisions, records known issues with a check that proves each one, and retires what stopped being true. No MR lane, no status edges: its output is the page. Mention `@bot-indexer` to correct a page. |
| Operator | Chat session that orchestrates many repositories: reads any enrolled project, opens MRs, watches subscribed MRs/pipelines, reads other agents' transcripts, stops a stuck agent. **Not label-dispatched** — no `kit/status` set maps to it; it is reached by `@bot-operator` mention only, or by starting a conversation in the Rig runtime UI (`operator:start` is the scripting wrapper). One conversation-scoped session `agency-operator-<conversationId>` per conversation — never `agency-<projectId>-<iid>-operator` — whose workdir is a single `slopkit/chat-stack` clone the operator clones other projects into on demand. OpenCode is its work service (no Flue agent module); its tools arrive through the shared core + OpenCode adapters, not `createToolsForRole`. |

### The operator's conversation control

Two tools are specific to the operator, declared as adapters on `layers/operator-kit`
alongside its other tools. `session_transcripts` reads other agents' Flue session
history out of Postgres — per-session aggregates over a bounded window, with
excerpts on request — so the operator can say where a session stalled instead of
guessing. `session_stop` aborts a run and wipes the session by deleting it through
the Rig runtime API; the supervisor exposes no separate stop route.

**Stop does not restart anything.** After the delete, the session comes back
through the normal label-driven relay dispatch on the next event, from a fresh
operator prompt, or from an operator comment that names `@bot-<role>` — the
operator's own route from inside the MR (see `README.md` § Operator dispatch).
The tool never re-dispatches and never writes a `status::` label: its authority
is the runtime token, not a state-machine edge. That is why stopping a stuck
agent is safe to try.

**Two refusals, both returned as errors rather than thrown.** The operator never
stops its own conversation session (`agency-operator-*`), matched against its
`KIT_SESSION_NAME` and against the operator name prefix. And a stop must name one
unambiguous session: zero matches and multiple matches both stop nothing. When
the session has no `RIG_RUNTIME_URL`/`KIT_SESSION_CONTROL_TOKEN` pair, the tool answers
`runtime client not configured` rather than throwing. The full contract lives in
`README.md` § Session control.

**No runtime secret reaches a session.** The operator's `session_stop` runs on a
token the relay mints (`mintOperatorControlToken`, `src/runtime/rig-mint.ts`): one per operator session,
labelled `agency/operator-control/<session>`, 24 hours, no scope, `manages: ["label:agency"]`, its id logged.
Each wake of a running operator session uploads a fresh one to `$HOME/uploads/kit/session-control-token`
(`refreshOperatorControlToken`), which `session_stop` reads first. Never forward `RIG_RUNTIME_TOKEN`,
`RIG_TOKEN_*`, `KIT_WEBHOOK_TOKEN` or `GITLAB_WEBHOOK_TOKEN` in a create env or
`x-kit-session-env`; Rig answers 400. On the hosted relay a tenant's handler holds
only its tenant's tokens (`src/tenants/tenant-runtime-token.ts`), never the
shared runtime's administrative one: they expire after 30 days and are renewed
with `replaces` 10 days before. A hosted session's child token has an empty bag, so
`KIT_RIG_TOKEN_BAG=none` keeps the forge token in the create env, and its session
names carry the tenant (`KIT_SESSION_NAMESPACE`, `src/runtime/session-namespace.ts`).
Hosted tenant ids are `gh-<numeric account id>`, and every hosted decision is made
on numeric ids, never on logins (a login can be renamed and registered again):
the console's owners (`ownedAccounts`), admins (`KIT_HOSTED_ADMINS` entries
`<login>:<user id>`, anything else refused with a startup warning), and the
waitlist and invites, which are keyed by `account_id`. A delivery only refreshes
a tenant's name. `gh-<login>` tenants are moved offline, relay scaled to 0, by
`scripts/migrate-hosted-tenants.ts`: the dry run is read-only (a read-only
transaction, no DDL), a tenant maps by login only under the checks in
`src/tenants/migrate-hosted.ts` (else `--map`), and `--write` journals each move
and removes the legacy tenant last, so a rerun finishes it; the relay finds none.
Operator control tokens are refreshed only when less than 12 h is left
(`OPERATOR_CONTROL_REFRESH_BELOW_MS`). Tenant token renewal is single-writer across replicas (a
check-and-set claim on the OpenBao version). Sessions pinned to a token the roles
no longer hold: `node scripts/stale-agency-sessions.ts` lists only the stuck ones
(the role's `RIG_TOKEN_<ROLE>` gets 403/404 for the name; a role without one is
spared) with a reason per row; `--delete` deletes them.

**Steward schedule:** the daily maintenance schedule runs the `steward-review` job alongside
`cleanup-projects`. Both are gated by
`KIT_RUN_MAINTENANCE=1` on that schedule. The steward identity is `bot-steward`, a group Reporter
with direct Maintainer on `slopkit/agency`, `slopkit/kit-memory`, `slopkit/kit-memory-flat-wiki` and `slopkit/kit-memory-tiered`.

**Operator access:** the `bot-operator` identity is a group **Owner** on `slopkit`
(`accessForRole("operator")` in `scripts/ensure-agent-identities.ts`), and
`scripts/ensure-agent-members.ts` additionally grants it project **Owner** on each enrolled project.
That write is skipped when the effective access read (inherited membership included) already shows
Owner: a Maintainer token cannot write an Owner membership, so the job reads first and proves the
grant instead of provoking a 403. That is deliberately wider than the MR roles' Maintainer — the
operator edits protected branches and changes group membership — and it is the opposite direction
from `relay-and-token-hardening`, so recorded as a decision rather than an oversight.

**Guardian schedule:** each enrolled project runs `kit:ensure-guardian-schedule` once (manual,
default branch) to create its daily cron, which triggers `kit:guardian-review`. The job is gated by `KIT_RUN_GUARDIAN=1`, which the bootstrap sets on the cron. The
guardian is `bot-guardian` ("House"), a group Maintainer like the other MR agents.

**Janitor triggers:** `kit:janitor-review` is the daily cron (`KIT_RUN_JANITOR=1`, bootstrapped
once per project with `kit:ensure-janitor-schedule`, 07:00 UTC). `kit:janitor-survey` is the manual
job on the default branch; set `KIT_JANITOR_FOCUS` to point it at a path or area. The manual job is
`allow_failure: true` so it never blocks a main pipeline; the daily job stays red on failure. The
relay also dispatches `@bot-janitor` mentions on any MR. A merged `kit::refactor` MR starts the next
survey from the merge webhook, so a fresh refactor is waiting instead of the lane sitting empty until
07:00; the relay skips that sweep while a `kit::refactor` or a janitor-authored `kit::spec` is
already open and leaves the case to the cron. Each project carries at most one open
`kit::refactor` and at most one open janitor plan: `mr_open_draft` refuses a second one in either
lane, so a survey that races an occupied lane cannot open another. The janitor is `bot-janitor`
("Winston"), a group Maintainer. Its workdir is a **full** clone (`depth: 0` on the survey create,
`workdirDepth=0` on the relay trigger), not rig's `--depth 1` snapshot: blame, deleted code, and how
an abstraction grew are part of the survey. The reviewer, developer and documenter get full clones
too (`cloneDepthForRole`), because they diff an MR against `origin/<target>`; the other roles stay
shallow. It composes the `devenv` layer, so
it runs the project's own checks in the project's own shell. A survey that finds nothing writes one
wiki note and opens no MR. The first
rollout needs `kit:ensure-identities` (manual, default branch) to mint the `bot-janitor` user and the
`KIT_TOKEN_JANITOR` variable; that job uses `KIT_ADMIN_TOKEN` (an instance-admin PAT with `api`
scope, group variable) because creating a user and avatar is an admin API, not the cleanup token's
Owner grant. Until it exists the survey job fails with a named message and a relay-dispatched
janitor session has no GitLab credential.

**A job cannot hand itself a token through `variables:`.** Group variables outrank a job's
`variables:` block, and the group already defines `GITLAB_TOKEN` (the non-admin bot), so
`GITLAB_TOKEN: $SOMETHING_STRONGER` silently ran as the bot: that is the 403 on every
`kit:ensure-identities` run and the `deleted=0 failed=241` cleanup night. Read your own variable
name (`KIT_ADMIN_TOKEN`) or assign `GITLAB_TOKEN` inside `script:`, as `cleanup-projects` does.

Dispatch comes from MR **kit/status** labels, optional `@bot-*` mentions, and the previous note's
agent when that differs. No `next::` labels.

**Every wake is visible.** The relay delivers each dispatched wake — human note, `status::*`
transition, merge-time split, the documentation step — as a *user turn*, so the Rig UI's primary chat lane
renders it; no wake relies on Flue's signal classification, which projects a dispatched signal as
`display: 'diagnostic'` (an activity pane, not chat). The delivered payload also carries an origin
marker (`wakeOrigin`, mirroring `mode`) and an expectation flag (`wakeExpectsReply`) so a presenter
can render a machine wake as activity rather than as somebody's question: `src/relay/turn-lane.ts`
holds that rule, and the steward's `session_transcripts` digest reports the same origin (Flue names
a relay turn's input entry `entry_dispatch_…` and a UI turn's `entry_direct_…`). The live-subscription
half (a wake the viewer never triggered needs a refresh) lives in `slopkit/rig`, not here.

**A wake leaves its marker where it was asked.** A comment naming `@bot-<role>` collects 👀 when that
role's run for the wake starts and ✅ when it ends, cast as that role with its own PAT; a wake with no
comment — a `status::*` transition, an approval, a pipeline result — collects the same pair on the MR.
A comment marks itself whatever woke the role (a mention, the MR's state label, the previous note's
author): every note wake carries that comment's id, and only a wake with no comment moves the marker to
the MR. When the relay cannot hand the wake to any run (a dispatch that threw, a prompt the runtime
refused) it casts ❌ on the same surface, and only there: a wake that was delivered and then went silent
keeps the note and no ❌, so per wake a reader sees ❌ or the 👀/✅ pair, never both. `src/relay/wake-markers.ts` is
the one implementation both casters use. The run hooks read the turn's merged `context.json`, the relay
sends `noteId: null` on a commentless wake so that merge cannot leave the previous mention's comment in
place, and a role without its own token casts nothing rather than borrowing the bot's. Every read and
write is scoped to the role's own `bot-<role>` identity: awards are per user, so one role's ✅ never
silences another role's markers on the same comment or MR.

**A silent wake is not silence.** A reply-expecting wake that fails to dispatch, or whose session never
becomes ready, leaves exactly one MR note naming the role and the reason. A wake the runtime accepted
is watched on the conversation's durable stream (`FLUE_DATABASE_URL`) for the silent-wake window
(120s), where activity is an `assistant_text_delta` **or** a `tool_outcome`; an empty window is then
checked against the session, and a `running`/`creating` session means the work is alive, so nothing is
reported and nothing is re-sent. Only when the session is also not working does the relay re-dispatch
the wake once, with the same prompt, session, conversation id and note key, and the MR is told only if
that second attempt is silent too. A detector read failure — stream or status — stands down rather
than posting.

**Staged split on merge:** `kit::spec` merge → scaffolder `split` (epics; a spec of one task or one epic is retyped instead of merged).
`kit::epic` merge → scaffolder `epic-split` (tasks for that epic). Then planners/developers on the
task MRs. Any other merge only wipes the MR's sessions: the documentation step ran on the branch, before the merge, at `status::testing-done`.

**The small lane.** A spec and a task are the same artifact at two sizes, so a spec that turns out
trivial does not need a merge: `mr_retype` moves the MR to `kit::task` in place — same branch, same
history — and the planner plans it next. That removes the spec merge, the split wake, and the second
MR, and a tiny change costs seven wakes instead of ten. A spec whose split would open exactly one
epic is retyped the same way, to `kit::epic`: the planner writes the epic plan on the same MR, and
that epic's merge splits it into tasks. Retyping is bidirectional: a planner or
developer that finds a task bigger than its description escalates it back to `kit::spec` for the
scaffolder to size. A downgrade is refused once the MR has left `draft`.

A human may also file the task directly: an MR opened by a person that carries a `kit::*` kind wakes
the state role for that kind, and the relay adds `status::draft` when the MR has no status label.

Status is a **state machine**. Agents call **`mr_set_status` only** (role-scoped). That one call also undrafts and posts the changes-requested note as side effects. Do not use raw `glab` for mutations.

**The documentation step runs inside the MR.** After the tester sets `status::testing-done`, the
documenter sets `status::documenting`, writes on the MR's own branch (or skips, which is the
default), and sets `status::documented`. That call also adds the permanent `kit::documented` marker,
which the merge strip leaves alone. The reviewer then takes the same session it used for the code
review and invokes `review-documentation`; `status::deploy-approved` or `status::changes-requested`
follows. `deploy-approved` is the reviewer's verdict now, not the tester's: the tester's preview
check moved into `testing-done`. A `kit::docs` MR is already documentation, so it skips the step
(`setStatus` refuses `testing-done → documenting` on it) and the documenter merges it as before.

The documenter writes only what the code cannot say: no export or flag tables, no precedence
chains, no call graphs, no counts. Architecture is the exception and must stay true. Its size is
bounded by `max(5, added + removed lines)` of the code change, and above 200 lines it asks a human.
One note, at most 400 characters.

**The daily sweep is the safety net.** `kit:documenter-sweep` (`KIT_RUN_DOCS_SWEEP=1`, created once by
`kit:ensure-documenter-sweep`) lists merges from the last 24 hours, and a merge without
`kit::documented` and without `status::documented` in its label history is a gap. No gaps means no
session and no comment. With gaps it dispatches one documenter session, which opens one `kit::docs`
MR holding the gap-fill and the pruning of documentation that no longer matches the code. The sweep
MR is reviewed and merged like any other `kit::docs` MR.

**Agents merge their own work.** `mr_merge` requires `status::deploy-approved`, a green latest
pipeline (or none), and no conflicts; no human approval is involved. Each role keeps its lane in
`src/tools/core/gitlab-actions.ts`: the documenter merges `kit::docs` (the sweep's MRs and a person's docs-only MRs), the guardian its own
`kit::spec` + `kit::protector`, the janitor only `kit::refactor`, and the developer the rest. The
reviewer's `status::approved` is a signal to the tester, not a GitLab approval; no agent approves an
MR in GitLab.

Human interaction exists only for questions. An agent that cannot decide calls `mr_ask_human`, which
applies `human::question` and posts the question on the MR. The relay clears the label when a person
replies (or the person removes it by hand) and wakes the role; `mr_merge` refuses while the label is
present, so a question cannot be merged over. `status::blocked` stays a person's stop — no agent edge
enters or leaves it. Agents are woken on the events that unblock a merge: `deploy-approved`, a
cleared `human::question`, a green pipeline, and any red pipeline on a work merge request in a state
that is still being worked (any state but `draft` and `blocked`) — which wakes the kind's green
owner: the janitor on a `kit::refactor`, the guardian on a `kit::protector`, the developer otherwise,
with a cap of three consecutive failures before a human is asked to step in. On a `kit::docs` MR the
merge owner is the documenter, so a red pipeline there wakes the documenter rather than nobody once
the merge gate would accept the MR; a docs MR at any earlier status still wakes nobody. A pipeline
result is the one wake the preflight latch does not skip, because the role's own "merging once the
pipeline is green" note is exactly what follows a pipeline wait.

**Round budget:** max 10 review/test cycle label events since the last human answer or `status::blocked` (from MR
history API). `ROUND_STATUSES` in `src/gitlab/status-machine.ts` is the single list: the same set is
gated and counted, so a gate can never be free. At the cap, call `mr_ask_human` with what keeps
looping and stop; the human answer clears the label and opens a fresh budget. `status::blocked` is a
human's stop, not an agent's.

## Layout

```text
.slopkit/
  config.ts
  specs/<slug>/SPEC.md
  plans/milestones|epics|...
  agents/   # optional overlays
  skills/   # optional overlays
layers/agency/          # Rig layer (this repo): secrets, network, @slopkit/agency
agents/<role>/          # role agent flakes; stack flue + git + unslop + agency
                          # CI downloads `rig` and publishes repo.slopkit.dev/agency-<role>
```

Model: hardcoded default → `FLUE_MODEL` → `.slopkit/config.ts` → optional per-agent override.

## Learned User Preferences

- Prefer a new role only when it owns a distinct lane: the **janitor** (`@bot-janitor`, `kit::refactor`) owns structural quality work — a manual/daily survey (and a sweep the relay starts when a refactor merges) opens at most one direct `kit::refactor` MR (a tidy batch, or one larger move: an extraction on an existing seam, a maintained dependency adopted in place of hand-written code, or a structural change with declared micro-deltas) and at most one planned `kit::spec` MR, with only one of each open at a time (`mr_open_draft` refuses a second, and the post-merge sweep waits for the cron while either lane is full); a mention improves that MR, and the janitor merges its own refactor lane at `deploy-approved`, the same rule as every other lane: no human approval gate
- Prefer agency-owned complexity: this repo publishes the CI template/component; child projects `include:` it and override locally; enroll every real SlopKit group project the same way (skip `kit-memory`, `kit-memory-flat-wiki`, `kit-memory-tiered` and `dev-agency/test-*`)
- Prefer Agency CI to always pull the current slopkit/rig release: generic `rig/latest` CLI, `@slopkit/runtime-client@latest`, and the kit flake at `?ref=main` (updated in `publish-agents`); use the cache-reuse-capable slopkit/push CI template (no ad-hoc env); agent flakes live at `agents/agency-<role>` (directory matches the `rig push` image name) and declare layer deps as inputs so each flake alone builds/pushes (no role special-casing in publish scripts); import kit layers from slopkit/rig rather than vendoring them here
- Prefer Flue on Rig runtime sessions only (hard cutover — no `kit:agent:*` jobs, no `kit-agent-worker`, no dual-run/migration); warm Flue as a session service (not one-shot `flue run`); CI stays issue-sync/package/deploy (`kit:sync-webhook`); fs→GitLab is a push webhook, not `kit:sync-push`
- Prefer agency agents/toolkit only on the agency layer; `@flue` and Flue resolve stay in the flue layer; harness runner must not know about Flue
- Agent model: hardcoded default `deepseek/deepseek-v4-flash`, then `FLUE_MODEL` / `.slopkit/config.ts`, then optional per-agent override
- Prefer hybrid sync via webhooks: push upserts existing GitLab issues/MRs from `.slopkit/`; issue events still pull via `kit:sync-webhook`; document the workflow in AGENTS.md
- Prefer a single `.slopkit/` tree for all agentic project files (plans, issue/MR mirrors, agents, skills, AGENTS.md, config.ts), not scattered `plans/` / `src/agents` / `.agents` / root paths
- Prefer SlopKit-owned `.slopkit/config.ts` that wraps Flue; do not expose `flue.config.ts` to child projects
- Prefer upstream skills as kit layer GitHub refs (`repo` + `rev` + hash) that `rig build` fetches, not copies into `src/skills/` (the operator's local mirror is the one generated exception); mount Superpowers `executing-plans` + `requesting-code-review` on Developer, Osmani `browser-testing-with-devtools` on Tester, Osmani `security-and-hardening` on Reviewer, Planner, and Developer, and `pbakaus/impeccable` on Developer, Reviewer, Tester, and Operator; keep `agent-browser` materialized at build and steer domain allowlists via env; mount `quality-bar` on Planner, Developer, and Reviewer; mount `unslop` on all agents for human-facing notes and artifacts; mount the pages this role writes on Documenter (`write-tech-core`, `write-tech-how-to`, `write-tech-reference`, `write-tech-readme`, `write-tech-changelog`, `write-tech-commit-message`) plus the `review-documentation` criteria it writes against, `write-tech-commit-message` on Developer and Reviewer, and `write-tech-pr-comment` on Reviewer
- Prefer per-agent GitLab identities (`bot-*` users with named personas) so agents comment and act as themselves, not a shared CI bot; home group is `slopkit`; run `kit:ensure-agent-identities` / `kit:ensure-agent-members` manually on the default branch only
- Prefer webhook → Rig named sessions (always the kit/status-derived role, plus `@bot-*` mention and previous-note agent when they differ); a direct default-branch push starts nothing, the daily sweep finds it; never stamp `next::` or rely on custom CI variables on Create MR pipeline
- Prefer public docs to pitch self-host, open-source, and BYOK (any provider/model), and lead with self-hosting the acceptor and runtime; the hosted relay (`relay.cloud.slopkit.dev`, invite only, tenants still bring their own runtime and model keys) is named as the other option, never as the default
- Prefer planning artifacts that name behaviour, not files: specs, epic plans, task plans, and MR descriptions follow the `write-tech-*` skills in `slopkit/skills` (mounted by `layers/writing`), with acceptance criteria and proof carrying the evidence; the developer alone decides which files change

## Learned Workspace Facts

- This project lives under the SlopKit group (`slopkit/agency`, public); child customization root is `.slopkit/`; public site lives in `slopkit/agency-website` (`agency.slopkit.dev`); all real SlopKit group projects are enrolled (`agentic.yml`, `.slopkit/config.ts`, relay webhook); `slopkit/kit-memory`, `slopkit/kit-memory-flat-wiki` and `slopkit/kit-memory-tiered` are the group wiki stores and do not get agentic CI; skip `dev-agency/test-*`
- Agentic runtime is Node + warm Flue on **Rig** named sessions (`agency-{projectId}-{mrIid}-{role}`, image `repo.slopkit.dev/agency-<role>:latest`); **kit-relay** accepts webhooks and calls `@slopkit/runtime-client`; tester, developer, reviewer, and operator stack `kit.kitLayers.agent-browser` (`AGENT_BROWSER_ALLOWED_DOMAINS`) so `impeccable` has a real browser; documenter (`bot-documenter` / Barbara) stacks `persona-documenter` (the write-tech pages it writes, plus the shared `review-documentation` criteria); plans/labels/MR shapes follow Flue primitives (skills/tools/AGENTS.md) rather than a straight OpenCode port
- Local Node 26 comes from devenv (`devenv.nix` / `devenv shell`), which also exposes the same `rig/latest` CLI as CI. CI jobs are tagged `nix` alone, so either Nix runner takes them: the always-on agentix shell runner (`nix` + `k8s`) or discworld (`nix` + `discworld`), a local desktop runner that is off overnight. Do not add `k8s` to a job that does not talk to the cluster: it pins the job to agentix alone and queues it there while discworld idles. Only Push's `deploy` carries `k8s`. Jobs load Node via flake-locked `nixpkgs#nodejs_26` (`--inputs-from .`, not floating `<nixpkgs>`) when the runner has none. Default-branch integration needs `deploy` (Push `wait` needs that exact job name) and both share `resource_group: kit-relay`; tests wait until `/health` reports `ok <CI_COMMIT_SHA>` or a revision `scripts/wait-relay-ready.sh` gets the forge to prove descends from it (not just deploy job exit) so an old Ready pod is not used and a merge that moved `main` past the pipeline is not read as a dead relay. Integration tests must wait for real `bot-*` agent work (webhook → Rig → notes, split MRs, status) rather than flipping statuses or opening split MRs themselves; test-* cleanup stays in `slopkit/dev-agency` (`CLEANUP_GROUP`; namespace resolve is exact path only) — archive leftover test projects, then permanently delete archived ones older than 3 days. Agency always installs `@slopkit/runtime-client@latest` and downloads `rig/latest`; `publish-agents` runs `nix flake update kit` against `slopkit/rig?ref=main`. `publish-chromium` runs before it on the same runner and publishes the chromium layer alone (`scripts/ci-publish-agents.sh --layer chromium`), so its 1.8 GB closure reaches the repo cache once instead of inside every browser role's 900 s publish budget; `flake.nix` computes a layer root locally when its compose closure contains a layer this repo defines (`agent-browser` composes the overridden `chromium`), because a kit-prebuilt root carries the kit's slim chromium and therefore compiles it from source.
- Kit-relay `GET /` is an ephemeral dashboard (sessions → Rig links, recent events, teed `relay:` logs); `GET /health` stays plain text for probes; state clears on pod restart.
- Flue session/state persists in Postgres (db-operator / kubenix `slopkit-agency`); discworld reaches it via system `kubectl-postgres-tunnel` on `127.0.0.1:5432`; in-cluster Rig must use the cluster Postgres service (do not point it at the tunnel URL); do not expose Postgres on the LAN. The group `FLUE_DATABASE_URL` is the discworld tunnel, so every in-cluster consumer composes its own DSN in `deploy.nix` from `FLUE_PG_USER`/`FLUE_PG_PASSWORD`/`FLUE_PG_DATABASE` (rig and the relay both do) — a pod that inherits the group value dials itself and gets `ECONNREFUSED`
- The acceptor runs preflight before create/prompt: skip when this role already posted a `bot-*` note unless a human changed `status::*`/`kit::*`/`human::*` labels or commented since, another agent advanced status to a state that maps back to this role (tester `deploy-approved` → developer merge; reviewer `changes-requested`), the operator named the role in a comment (`requestedByOperator`, the one bot write that is an explicit request — see `README.md` § Operator dispatch), the nightly re-drive asked for the run (`redrive`; see `relay/README.md` § The re-drive route), or a pipeline result carried the wake (`pipelineResult`, `src/relay/pipeline-wake.ts`). Do not scan `kit:agent:*` CI jobs. Prompts include MR discussions (threads + DiffNotes with path:line, up to 50 user notes), commits, and labels. Split / epic-split ignore the refine-success latch and reuse the scaffolder session (checkout default branch; no wipe). Prompt a failed/stopped session before recreating. After create, if the session stays `creating` then fails (Flue service ready timeout), recreate once in the background so the GitLab webhook is not blocked.
- Spec→epic→task is staged on merge webhooks (worker modes `split` / `epic-split`), not a default-branch CI split job; tools `spec_split_to_plans` + `mr_open_draft` write plans and open draft MRs; all agents use real `mr_comment` (notes append a Rig session footer); after tester `status::deploy-approved`, developer merges with `mr_merge` (undrafts if needed) when the latest pipeline is success or there is no pipeline; a successful merge — from `mr_merge` or from the GitLab console, which the relay strips on the merge webhook — clears every `status::*` label and an open `human::question`, so status never outlives the MR it described, and `stalled-merges` names any merged MR that escaped with one
- CLIs run under Node `--experimental-strip-types` (strip-only): no constructor parameter properties; oxlint `typescript/parameter-properties` enforces this (`npm run lint`, type-aware via `oxlint-tsgolint`). Typecheck is `oxlint --type-check` (`.oxlintrc.json` holds the lint config)
- Human MR **comments** and **label/status** updates do not create agent MR pipelines; child projects need the webhook acceptor (`relay/`) + `KIT_WEBHOOK_URL` (`ensure-webhook` in project setup or on first relay contact, including `push_events`); the acceptor creates or prompts Rig sessions for notes, kit/status updates, and spec/epic merges, upserts existing issues/MRs on push, and starts nothing after a merge or a direct push (the documentation step runs inside the MR; a skipped merge is caught by `kit:documenter-sweep`); `kit:sync-webhook` is for issue → filesystem sync only
- `gitlab-overlay/` merges custom CE view partials onto `app/views` (ConfigMap/Helm init, or `scripts/kit-overlay-live.sh` for live pods): Design approval in `shared/issuable/sidebar_weight`, Agents transcripts in MR reports tab/pane slots
- Per-agent `bot-*` users and personas live in `src/agents/identities.ts` (DiceBear Micah fully pinned avatars with light backgrounds, no seed) — the operator is `bot-operator` ("Mycroft"), a `KitRole` but not an `AgentRole`. Rig reads Nix `agent.avatar` (public URL, also `identity.avatar`); GitLab upload still uses `avatarPath` under `src/identities/avatars/`. Identities home group is `slopkit` (`KIT_IDENTITIES_GROUP`); group CI vars `KIT_TOKEN_<ROLE>` must not be protected so the kit-relay receives them; the relay forwards the matching PAT as the session's `GITLAB_TOKEN` env (the steward and the operator on create via `stewardCreateEnv` / `operatorCreateEnv`, every other role in the trigger request's `x-kit-session-env` header), so each session carries its own credential and the Rig runtime holds no role PATs; a role with a Rig child token (`RIG_TOKEN_<ROLE>`, `src/runtime/rig-tokens.ts`) gets the PAT from that token's secret bag instead and the relay forwards none, creating, reading, resuming and prompting (ACP over `/v1/acp`) the role's sessions with the child while list and delete stay on the administrative `RIG_RUNTIME_TOKEN` (`src/runtime/role-runtime.ts`, `docs/rig-child-tokens.md`); children are minted once by the operator (`npm run rig:tokens`), never by the relay at runtime, and an unset `RIG_TOKEN_<ROLE>` keeps that role on the administrative path
- Per `(project, MR, role)` Rig session on the runtime PVC: clone the MR branch, inject agency-layer secrets, run warm Flue as a session service (agent Node packages under `/lib`; Flue `FLUE_AGENT_MODULE` is the agency package path for each `agency-*` role, not a relative name resolved against the clone workdir; workspace `node_modules` under workdir; no HOME→`/lib` mapping). Wipe on task MR merge/close. Reopen prepends a cold-start explanation. Agency layer secrets live in Nix (`secrets.*`); Rig generates `secrets/agency.secretspec.toml` at materialize time. Agency may pass supervisor URL/token via env (empty Rig config is enough). Group wiki is distinct from Flue MR-scoped session state, and has two backends, chosen per group at session create by `KIT_MEMORY_LAYER_GROUPS` (comma list, `*` for all; a group-level CI variable on the `slopkit` group, so the daily lanes in every enrolled project's pipeline and agency's own deploy all see it; a variable on `slopkit/agency` alone would not reach the lanes) and carried as `KIT_MEMORY_BACKEND=layer`: **builtin** (`kit-memory`, the `memory_*` tools and the start-of-run digest over the GitLab API) and **layer** (`kit-memory-flat-wiki`, served by the `memory-flat-wiki` layer's `mem` session service, `mem mcp --system flat-wiki` from `slopkit/mem`, mounted as `mcp__memory__*`). Every Flue role composes the layer; on builtin it serves nothing. Agency writes the run timeline into whichever wiki the backend names. The operator keeps its built-in adapters on either backend. On the layer, a project listed in `KIT_MEMORY_TIERED_PROJECTS` (comma list of `group/project`; forwarded to the relay by `deploy.nix`) gets mem's **tiered** system instead (`KIT_MEMORY_SYSTEM=tiered` at create, `mem mcp --system tiered` on `<group>/kit-memory-tiered`, tools `write`/`supersede`/`forget`/`recall`/`grep`/`log`/`timeline`/`history`; durable facts are notes, finished work is a `log` entry, and a skill's `daily/<date>.md` page maps to `log`), except the steward, indexer and operator (`FLAT_WIKI_ROLES` in `src/memory/backend.ts`); the run timeline and agency's own wiki writes stay on `kit-memory-flat-wiki`. The list is read wherever a session is created: the relay, and each daily lane from its own pipeline's variables. The canary is `slopkit/agency`, so a project-level variable on `slopkit/agency` reaches both the relay deploy and that project's daily lanes; adding another project needs that project's own variable, or a `slopkit` group variable, for its lanes. Removing a project changes only new sessions: its running sessions stay tiered until they are wiped. On the layer, the `startup` digest is fetched in `useAgentStart` at every wake. The fetch is given 60 s (the first wake clones the whole history). The stored text (`memoryDigest` state) is the freshest digest on every wake, but it is sent as an `agency_memory` signal only when the hash of the digest without its `### Recent timeline` section differs from the last one (`memoryDigestHash` state; on tiered, the hash also leaves out the trailing `Recent work (oldest first):` block), because agency appends the timeline after every run and a timeline-only change would otherwise add a ~2000-token message to every wake. The signal (`ctx.append`, `tagName: "memory"`, so the model sees `<memory type="agency_memory">`; Flue XML-escapes `&`, `<`, `>` in the body). `agentInstructions` renders the stored digest on the layer (not the built-in one). Both are needed (Flue 2.0.3): the agent function renders at submission initialisation, before start hooks (`@flue/runtime/dist/builtin-providers-DW08g5fh.mjs:537-541`, `conversation-stream-store-CXwRWonS.mjs:2150-2156`); a non-joined delivery's hooks do not re-render (`:1570-1574`, called without `joined` at `:4460`), and the next render is `prepareNextTurn` after the first turn (`@earendil-works/pi-agent-core/dist/agent-loop.js:138`). State set in a start hook therefore reaches instructions only from the second model call, contrary to `agent-hooks-api.md:30`; signals appended by the hook are in the conversation before turn one (`:1591-1595`). So the message covers turn one of a wake whose digest changed, and the persisted text covers turn two on, later wakes and the prompt re-rendered after compaction. `memory` is a framework-reserved signal type (`dist/dispatch-nU3cIlT-.mjs:18-28`, enforced at `:73`); `ctx.append` also moves the `useDelivery()` cursor (`:1515-1521`), which no agency role reads. The `memory-flat-wiki` layer (`mem` service next to Flue) pushes to `kit-memory-flat-wiki` with the role's `GITLAB_TOKEN` PAT, the same credential the built-in memory tools use for kit-memory (no new privilege); a project-scoped token is a later rollout item.
- The operator's work service is OpenCode, not Flue: `agents/agency-operator/` composes `unslop gitlab opencode devenv operator-kit` and declares no `FLUE_AGENT_MODULE`, so there is no `src/agents/operator.ts`. Its agency tools are `@opencode-ai/plugin` adapters under `src/tools/opencode/`, declared as `tools.<name>.source` on **`layers/operator-kit`** (not `layers/agency` — the operator never composes that layer, so a declaration there would never reach the session). Each adapter is Flue-free and scoped to the operator's `src/tools/acl.ts` row; it imports the shared bodies in `src/tools/core/` (plus `src/memory/core.ts`) through the bare `@slopkit/agency/...` specifier, which `operator-kit` makes resolvable at `$HOME/.opencode/node_modules`; `createToolsForRole("operator", …)` is never a live path.
- Plans, specs, and MR descriptions are written to the `write-tech-*` skills pinned in the layer `skills.nix` files (byte-identical copies; a test keeps them in step) and mounted by `layers/writing` (scaffolder, planner, developer, guardian, janitor, steward, operator), `layers/review-writing` (developer, reviewer, janitor; it carries `write-tech-core` and `write-tech-pr-description` too, because the comment and commit skills open with "Read write-tech-core first" and the reviewer checks descriptions). A role activates `write-tech-core` with every other `write-tech-*` skill, and `useLayerSkill` turns a `../<name>/SKILL.md` link into the skill's name; `src/agents/skill-dependencies.test.ts` and the `agency-skill-links` check keep both true, and `persona-documenter` (documenter). Each layer carries its own copy because `rig publish` archives a layer as a self-contained flake and rejects imports outside the layer. `mr_update_description` writes exactly one marker block — `plan` for planning roles, `execution` for the developer, `body` for a `kit::docs` MR — so the other block and human text survive. `mr_open_draft` stays generic and may open an MR with no description; the planning agent fills it in the same run.
