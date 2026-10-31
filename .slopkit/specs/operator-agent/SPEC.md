---
mr_iid: 36
---

# Operator: a chat agent that orchestrates many repositories from one session

A human plans and brainstorms with the operator in a chat session. The operator reads any
enrolled project, opens MRs and branches, watches MRs and pipelines it subscribed to, reads any
other agent's Flue transcript, and stops a stuck agent so it can be retried. It replaces the
"ask a human to run four things in four projects" step with one conversation.

Source: MR !36 (wsosnowski). Answers to the four sizing questions are in the MR notes
(2026-10-12T11:01): Rig has an OpenCode layer and it should be used; the operator has no project
scope and picks its own targets; it holds Owner on `slopkit` and on every enrolled project; stop
is in scope; MR and pipeline subscriptions go through the relay and arrive as new prompts.

## What exists today

- Every role is a Flue agent. `agents/<role>/default.nix` composes layers and Rig materializes a
  session root; `agents/role-outputs.nix` adds `extraLayerModules` per role.
- Roles are dispatched per MR by `relay/server.ts` → `resolveDispatchRoles`, keyed on
  `agency-<project>-<iid>-<role>` session names (`src/runtime/session.ts`).
- Tools are gated by `src/tools/acl.ts`, one `Record<KitRole, ToolName[]>`.
- `scripts/ensure-agent-members.ts` adds every `AgentRole` identity as **Maintainer** on the CI
  project. It deliberately skips non-MR roles like the steward.
- `ensureProjectWebhook` (`src/gitlab/client.ts:422`) registers `push_events`,
  `issues_events`, `merge_requests_events`, `note_events`. There is **no pipeline event** and no
  per-session subscription of any kind.
- `session_transcripts` (steward-only) reads the Flue ledger for any agent's sessions. Nothing can
  stop a session from inside a session.
- The relay only dispatches MR roles. There is no operator entry point, no operator session
  name, and no operator identity.

## What "full control" and "stop" mean here

The operator's PAT (`KIT_TOKEN_OPERATOR`) is group **Owner** on `slopkit` and direct Owner on
every enrolled project. That is strictly wider than the MR agents' Maintainer-on-project rights
and it reverses the direction of epic `relay-and-token-hardening`, which is shrinking agent token
blast radius. Owner is what the brief asks for and what "edit a protected branch" or "change
group membership" needs. The trade is recorded here so the planner does not quietly narrow it back
to Maintainer and so a reviewer sees it as a decision, not an accident.

Stop means **abort the run and wipe the session**, not "leave a note". A stuck agent is retried by
stopping it, then letting the normal label-driven dispatch recreate it. The operator never writes
a `status::` label on another agent's MR on the other agent's behalf without saying so in a note;
its authority is the token, not a state-machine edge.

## Delivery shape

- Size: large
- Shape: milestones
- Rationale: four subsystems that ship separately — the role itself (identity, ACL, layer
  compose), the global session and its entry point, the relay-fed subscription prompt loop, and the
  session-control tools. Each is independently testable and independently useful, and the
  subscription loop is worthless until the operator session exists. Bundling them into one epic
  would put an unshippable four-week MR in front of the planner.

### M1 — Operator role exists and runs (epic)

A `kit-operator` identity, an OpenCode layer on the Rig session, and the operator ACL. After this
milestone the operator can be created by hand with the runtime CLI and answer a prompt about any
project the token can see.

### M2 — Operator session lifecycle and global scope (epic)

One long-lived session per human conversation (`agency-operator-<conversationId>`), a
conversation-scoped checkout that can clone and switch projects, and the group Owner grant wired
into `ensure-agent-members`.

### M3 — Subscriptions: MR and pipeline changes arrive as prompts (epic)

A `subscribe` tool that registers the session against a project + object, the relay learns to
accept pipeline events and to route subscription hits back to the operator session as a prompt, and
the operator's prompt explains the loop.

### M4 — Session control: transcripts and stop (epic)

`session_transcripts` beyond the steward, plus a `session_stop` tool that aborts a run and wipes
the session through the Rig runtime API.

## M1 — Operator role

**Files.** `src/agents/identities.ts` (+ avatar via `scripts/fetch-agent-avatars.ts`,
`agents/avatars.nix`), `src/roles.ts`, `src/gitlab/labels.ts` (only if a role enum is reused),
`src/tools/acl.ts`, `src/tools/types.ts` if a new `ToolName` needs declaring,
`src/agents/operator.ts`, `layers/agency` if the OpenCode layer must be reached from here,
`agents/agency-operator/{default.nix,flake.nix}`, `agents/role-outputs.nix` if a new input is
needed, `scripts/ci-publish-agents.sh` picks the new role up from the directory name.

**Decisions the planner should not relitigate.**

- The operator is a new `KitRole` (`operator`), **not** an `AgentRole`. It has no status-machine
  edges and must not appear in `ALL_AGENT_ROLES` or `roleFromLabels`; `resolveDispatchRoles` must
  never return it from labels. It *is* reachable by `@kit-operator` mention, which
  `parseKitMentions` already supports once the identity exists.
- "Harness is opencode" is satisfied by composing the Rig **OpenCode layer** into the operator's
  session root, the same way the tester composes `chromium`/`agent-browser`. This repo does not
  vendor an OpenCode harness and must not revive `src/agent/opencode.ts`. The planner confirms the
  layer name against `slopkit/rig` and adds it to `extraLayerModules` in
  `agents/agency-operator/flake.nix`. OpenCode is the operator's runtime and work
  service; the operator's tools are shared between the Flue and OpenCode harnesses
  (see the module below).
- Layer compose: `devenv`, `gitlab`, `opencode`, and the operator's own toolkit
  layer, on top of `unslop`. The operator composes **no** `flue` layer and runs no
  `flue-agent-server`; `layers/agency` cannot be reused because it composes `flue`.
  DeepSeek is already the default model; no override.
- New session name helper `agencyOperatorSessionName(conversationId)` in
  `src/runtime/session.ts`, prefix `agency-operator-`.

**ACL.** The operator gets: `mr.comment`, `mr.setStatus`, `mr.openDraft`, `mr.merge`,
`git.pushBranch`, `spec.splitToPlans`, `session.transcripts`, `web.search`, all `memory.*`, plus
the new `session.stop` (M4) and `session.subscribe` (M3). It deliberately does **not** get
`mr.setStatus` restricted by the state machine — see the authority note above; the planner decides
whether to reuse `createSetStatusTool` with a bypass or add an operator variant, and writes the
decision in the plan.

## M2 — Session lifecycle and global scope

**Files.** `src/runtime/session.ts`, `src/runtime/operator-env.ts` (new, mirrors
`steward-env.ts` / `guardian-env.ts`), `src/cli/operator-start.ts` (new entry point),
`templates/gitlab-ci/agentic.yml` and/or `relay/server.ts` for the trigger,
`scripts/ensure-agent-members.ts`, `scripts/ensure-agent-identities.ts`, `AGENTS.md`.

- Session name `agency-operator-<conversationId>`; conversation id `kit-operator-<conversationId>`.
  The human picks the id. One session serves many projects.
- `operatorCreateEnv` forwards `KIT_TOKEN_OPERATOR` → `GITLAB_TOKEN`, `GITLAB_HOST`, the memory
  group, and `FLUE_DATABASE_URL` so transcripts work without a tunnel. Same shape as the steward
  helper, tested the same way.
- The session workdir is a scratch clone of `slopkit/agency`, not a single project. The operator
  clones another project when it decides to work there. State the clone strategy in the plan: one
  checkout per project under a work dir, or re-clone per target.
- `scripts/ensure-agent-members.ts` grows an explicit operator path: `memberRoles()` keeps
  Maintainer for the seven `AgentRole`s, and the operator is added separately at Owner (40 →
  Owner is 50). `ensure-agent-identities.ts` gets the same split so the group grant matches.
  This is the "each agency ensure job adds project permissions to operator" requirement.
- Entry point: a human starts the session once (manual CI job or a runtime CLI call), then talks
  to it through the Rig session prompt. Confirm the entry point with the human in the plan's
  first task; the brief does not name one and the operator is not MR-driven.
- `AGENTS.md` gains the operator row in the agent table and a note that it is not label-dispatched.

## M3 — Subscriptions

**Files.** `src/tools/subscribe.ts` (new), `src/tools/acl.ts`, `src/tools/types.ts`,
`relay/server.ts`, `relay/dispatch.ts`, `src/gitlab/client.ts` (`ensureProjectWebhook`),
`src/cli/ensure-webhook.ts`, `src/subscriptions/*` (new store), tests alongside each.

- `session_subscribe` tool: the operator names a project and what it wants (`mr`, `pipeline`,
  `all` on a project, optionally one MR iid or ref). Subscriptions persist in the Flue Postgres
  the session already has, keyed by session name. `session_unsubscribe` is the other half; the tool
  is idle if persistence is unavailable, and says so rather than failing silently.
- The relay learns `pipeline_events`. `ensureProjectWebhook` adds `pipeline_events: true`, so
  `kit:ensure-webhook` must be re-run in each enrolled project after this lands — call that out in
  the plan and in the MR note, do not assume it happens.
- On a matching event the relay prompts the operator session, not a per-MR role. The prompt is a
  short factual line: project, object, action, url, and the MR/ref, so the operator decides what to
  do. Route through the existing `RuntimeClient.prompt`. Reuse the MR-update path for MR events
  rather than adding a second dispatcher.
- The operator's prompt (`src/agents/operator.ts` blurb + `sharedInstructionsForRole`) explains the
  loop in the operator's own words: how a subscription arrives, that it may ignore one, how to
  stop a stuck agent and let re-dispatch retry it, and that it must say which project it is
  acting on before it acts.
- Guard against feedback: an event caused by the operator's own action must not re-prompt it
  forever. The relay already skips bot actors for notes; extend that to subscriptions and say so in
  the plan.

## M4 — Session control

**Files.** `src/tools/session-stop.ts` (new), `src/tools/acl.ts`, `src/runtime/*` for the client
factory, tests.

- `session_stop` takes a session name or `(projectId, mrIid, role)`, resolves it with
  `RuntimeClient.getByName`/`list`, and calls the runtime's stop/delete. It confirms the target in
  output (`stopped agency-<project>-<iid>-<developer>`), and it refuses to stop the operator's own
  session.
- `session_transcripts` moves from steward-only to shared: the operator gets it through the ACL,
  and the tool keeps its one DSN and its bounded window.
- Retry story: after a stop, the normal label-driven dispatch recreates the session, or the
  operator prompts a fresh one. The tool does not itself re-dispatch.

## Out of scope

- No new GitLab group or project permissions other than the operator grant.
- No change to how the other eight roles run.
- No OpenCode harness vendoring (see M1).
- No per-session git worktrees for every project; the operator picks its own working strategy.
- No UI. The chat surface is the Rig session.

## Acceptance criteria

M1.

- `kit-operator` exists with an avatar, a PAT CI var, and a Rig image
  `repo.slopkit.dev/agency-operator:latest` published by `publish-agents` with no special-casing.
- The operator session root contains the OpenCode layer; a session can run an OpenCode command.
- `resolveDispatchRoles` never returns `operator` for any label set; `@kit-operator` in a note
  returns it.
- ACL test asserts the exact tool list, including that the operator does not get tools it should
  not have.

M2.

- Starting a conversation creates one session `agency-operator-<conversationId>`; a second prompt
  reuses it.
- The session can open an MR in a project that is not its clone.
- `kit:ensure-agent-members` run with `--dry-run` logs the operator as Owner, the seven MR roles as
  Maintainer, and the steward and guardian as untouched.
- `operatorCreateEnv` forwards the token and host and returns undefined when neither is present.

M3.

- After subscribing to a project's pipeline events, a pipeline that finishes on that project
  prompts the operator session with the project, status and pipeline url.
- Subscribing to one MR prompts on that MR's updates and not on another MR's.
- An event the operator caused does not re-prompt it.
- `ensureProjectWebhook` registers pipeline events; the plan names the re-run step.

M4.

- `session_stop` on a running session leaves it removable and the next label-driven dispatch
  creates it again.
- `session_stop` refuses the operator's own session.
- `session_transcripts` works in a session other than the steward's.

## Verify

- Unit: ACL table, `resolveDispatchRoles` exclusion, session-name helper, `operatorCreateEnv`,
  subscription match/skip logic, `session_stop` target resolution and self-refusal.
- Integration: extend `tests/workflow.integration.ts` with one case that a subscription hit prompts
  the operator session; keep the existing MR flow green.
- Manual: one real conversation where the operator opens a draft `kit::spec` MR for the scaffolder
  to split, then stops a deliberately stuck agent.

## Risks

- **Rights direction.** Owner on the group is a real capability increase while
  `relay-and-token-hardening` argues the other way. If a human later narrows it, M2's grant is the
  one line to change; M1, M3 and M4 are unaffected.
- **Webhook re-run.** Pipeline events exist in GitLab but the registered hook must be updated per
  project. If that step is skipped the subscription feature looks broken and is not.
- **Feedback loops.** A subscription that fires on the operator's own writes will burn tokens in a
  loop. The relay-side actor guard is the fix, and it needs a test.
- **OpenCode layer name.** The planner must confirm the layer exists in the pinned `slopkit/rig`
  before M1 closes; if it does not, M1's layer compose is the one thing to renegotiate with the
  human, not the rest of the spec.
