---
title: Route @kit-operator mentions to the conversation session and start it
status: "status::draft"
kind: task
parent: operator-session-lifecycle
spec: operator-agent
source_mr_iid: 39
split_from_mr_iid: 39
---
Parent epic: `operator-session-lifecycle` (MR !39). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M2 (source MR !36).

**Blocked by:** epic `operator-role` (M1) and the sibling task
`operator-conversation-identity-and-token` (the conversation-id and env helpers this routes through).

**Outcome:** an `@kit-operator` mention in a note wakes the conversation-scoped session
`agency-operator-<conversationId>` — never an MR-scoped `agency-<project>-<iid>-operator` session —
and that session is created on demand with the operator env and the chat-stack workdir.

**Why this is not just a mention.** `parseKitMentions` (`src/dispatch/mentions.ts`) and
`resolveDispatchRoles` (`src/dispatch/resolve-roles.ts`) already accept any `KitRole`, so parsing
works once M1 adds `operator`. The work is routing: `sessionNameFor` in `relay/dispatch.ts` builds
`agencySessionName(projectId, mrIid, role)` for every non-steward role, and `triggerWork` resolves an
MR clone (`resolveJobClone`) plus `mrPayload` context via `roleSessionEnv`. The operator has no
project scope and no MR clone, so it must bypass that path entirely — the same structural exception
the steward already has.

## 1. `relay/dispatch.ts`

- `sessionNameFor`: `work.role === "operator"` → the conversation-scoped name, derived
deterministically from the mentioning note (state the derivation in a comment: the MR/thread the
  note lives on, e.g. `kit-operator-mr-<projectId>-<iid>`, or a single global `kit-operator-default`
  when the event carries no MR). Pick one and document it; the acceptance is that two mentions on
  the same MR reach the same session and a mention on another MR does not fork a stray MR-scoped one.
- Add an operator create path beside `createStewardSession`: name `agencyOperatorSessionName(id)`,
  agent `repo.slopkit.dev/agency-operator:latest`, `backend: "nix"`, workdir
  `{ kind: "clone", url: <chat-stack URL from the sibling task>, ref: <default branch> }`,
  `env: operatorCreateEnv(process.env)` when defined, and a context carrying `conversationId`,
  `role: "operator"`, and the mention MR/note fields.
- The mention prompt must carry the MR context itself (a long-lived conversation session keeps its
  original `initialData`, exactly like the steward): project path, MR title/URL/author, note id and
  body, and the `-R <project> <iid>` reminder for `glab`. Factor the shared part with
  `stewardMentionPrompt` rather than copying it verbatim.
- Preflight: the operator has no status-machine work to de-duplicate. The existing preflight guard
  skips only the steward; decide explicitly (in a comment) whether the operator joins that skip or
  gets its own rule, and cover the choice with a test. Do not let a re-mention be silently dropped in
  a way that loses the note.
- **Do not** run `resolveClone` for the operator; an MR checkout would defeat the global scope.
- Prompt the existing session when one is found; create when absent. Keep the existing
  `creating`-then-failed background recreate behavior.

## 2. `src/cli/operator-start.ts` (thin wrapper, optional entry point)

Model on `src/cli/guardian-daily.ts`: `getByName(agencyOperatorSessionName(id))`, prompt when
`running`/`idle`/`creating`, else `create({ name, agent: "repo.slopkit.dev/agency-operator:latest",
backend: "nix", work: { prompt, context: { conversationId: operatorConversationId(id) } },
workdir: { kind: "clone", url: chat-stack, ref: default }, env: operatorCreateEnv(process.env) })`.
Export a testable `dispatchOperatorStart(...)` and unit-test create-vs-prompt with a fake client, as
`guardian-daily.test.ts` does. This is a scripting convenience for a human — the happy path is the
Rig runtime UI, so do **not** add a CI job and do not gate acceptance on the CLI.

## 3. `AGENTS.md`

Check the operator row in the agent table against what actually ships (image name, chat-stack
workdir, not label-dispatched, started from the Rig runtime UI or an `@kit-operator` mention) and
correct any drift. Keep it one table row plus the existing prose; no new section.

## Files

Changed: `relay/dispatch.ts`, `relay/dispatch.test.ts`, `AGENTS.md`.
New: `src/cli/operator-start.ts`, `src/cli/operator-start.test.ts`.
Do **not** touch: `src/runtime/session.ts`, `src/runtime/operator-env.ts`,
`scripts/ensure-agent-*`, `layers/**`, `relay/server.ts` unless the env header actually needs a new
field.

## Verify

- Unit: relay routing test — an `@kit-operator` mention produces session name
  `agency-operator-<conversationId>` and never a name matching `agency-<project>-<iid>-operator`; a
  second mention reaches the same name; create carries the chat-stack clone and the operator env.
- `src/cli/operator-start.test.ts`: prompt when the session exists, create (with env + clone) when
  not.
- Type/lint/test suite green.

## Acceptance

- [ ] An `@kit-operator` mention routes to the conversation-scoped operator session, not an MR-scoped
      one, and the derivation is deterministic.
- [ ] The created session's workdir is a clone of `slopkit/chat-stack` and its env carries the
      operator token.
- [ ] A mention on a live operator session prompts it and includes the mentioning MR's context.
- [ ] `AGENTS.md` matches the shipped lane.
