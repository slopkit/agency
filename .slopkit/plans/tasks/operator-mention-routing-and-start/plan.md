---
title: Route @kit-operator mentions to the conversation session and start it
status: "status::draft"
kind: task
parent: operator-session-lifecycle
spec: operator-agent
source_mr_iid: 39
split_from_mr_iid: 39
mr_iid: 47
---
Parent epic: `operator-session-lifecycle` (MR !39). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M2 (source MR !36).

**Blocked by:** the sibling task that adds the conversation-id and env helpers
(`operatorConversationId`, `operatorCreateEnv`). `agencyOperatorSessionName` already landed with M1.

**Outcome:** a mention that resolves to `operator` wakes one conversation-scoped session — created on
demand with the operator env and the chat-stack workdir — and never an MR-scoped
`agency-<projectId>-<iid>-operator`.

**Why this is not just a mention.** `parseKitMentions` (`src/dispatch/mentions.ts`) and
`resolveDispatchRoles` (`src/dispatch/resolve-roles.ts`) already return `operator` for
`@kit-operator` and never from a label set. The work is routing: `sessionNameFor` in
`relay/dispatch.ts` builds `agencySessionName(projectId, mrIid, role)` for everything but the
steward, and `dispatchAgentWork` then runs `preflight`, `resolveClone` and `triggerWork` — all of
which assume an MR. The operator has no project scope and no MR clone, so it takes a structural
exception beside the steward's.

## Decisions (state, do not re-open)

1. **Conversation id derives from the mention's MR.** `operatorConversationId(id)` is already
   documented as taking a human-picked id, but a webhook has no human to ask: it carries
   `projectId` + `mrIid` only. So the relay derives `mentionConversationKey(work)` =
   `` `${work.mrIid}-${work.projectId}` `` — `url`-safe because both halves are digits (Rig session
   names travel in a query param). Two mentions on the same MR reach the same session; a mention on
   another MR gets another one; both are `agency-operator-…`, never
   `agency-<projectId>-<iid>-operator`. The human-picked id keeps the documented
   `agency-operator-<id>` shape and is what the CLI and the Rig UI use.
2. **The create happens in the relay, not in the runtime.** Rig's trigger has no create-time `env`
   (only `x-kit-session-env`), and the operator must carry `GITLAB_TOKEN`
   (`KIT_TOKEN_OPERATOR → GITLAB_TOKEN`) plus `FLUE_DATABASE_URL`/`KIT_MEMORY_GROUP`
   (`operatorCreateEnv`). So the operator joins the steward on the explicit
   `getByName` → `create`/`prompt` path with `resolveClone` **not** applied. `triggerWork` stays
   untouched.
3. **Preflight is bypassed for the operator, by rule, not by accident.** `decidePreflight` latches
   on the last `kit-<role>` note (the relay author is `kit-operator` has `bot: true` and each reply
   carries the `<!-- kit-session -->` footer), so a second mention would be skipped. The relay's
   existing bypass is `work.role !== "steward"`; extend it to the operator with a comment saying
   why (`resolve-roles.ts`'s "never label-driven" is only about *dispatch*, not about this latch).
   Unit-test it directly (`decidePreflight` with a prior `kit-operator` note → `skip === true`),
   because `dispatchAgentWork`'s deps-injected preflight cannot see the default.
4. **A creation attempt is the only guard against two sessions for one conversation.** Rig rejects a
   duplicate name ("session name already exists"), and `createStewardSession` already turns that
   into `getByName` → prompt. Reuse that handling for the operator; do not add a list/scan.
5. **Env at mention time.** A create carries `operatorCreateEnv(process.env)` (the relay holds
   `KIT_TOKEN_OPERATOR`, same as the steward path). A prompt needs no env.
6. **CLI is a scripting convenience.** The happy path is the Rig runtime UI; no CI job, and
   acceptance does not depend on the CLI.

## 1. `relay/dispatch.ts`

- `sessionNameFor`: `work.role === "operator"` → `agencyOperatorSessionName(mentionConversationKey(work))`.
  Export `mentionConversationKey` (and the name helper re-export) so the test reads the same value.
- New `operatorMentionPrompt(work, prompt)`: the long-lived session keeps its original
  `initialData`, so the prompt carries the context itself. Reuse `stewardMentionPrompt`'s shape, but
  say the checkout is `slopkit/chat-stack` (not `slopkit/agency`), that the conversation may already
  be mid-work in another project, and that `glab` needs `-R ${projectPath}` for anything on this MR.
  Factor the shared MR/note lines (`Project`, `MR title`, `MR URL`, `Author`, `Note id`, `Note`) and
  the `-R` reminder into one helper both prompts call; wording may differ.
- New `createOperatorSession(work, prompt, deps)`: mirrors `createStewardSession` — `name` from
  `sessionNameFor`, `agent: agencyImageRef("operator", host)`, `backend: "nix"`,
  `work: { prompt, context }` with `{ conversationId: operatorConversationId(key), role: "operator",
  mode: "mention", mentionProjectId, mentionProjectPath, mrIid, mrId, noteId, noteBody, author,
  mrTitle, mrUrl }`, `workdir: { kind: "clone", url: <chat-stack URL>, ref: <default branch> }`,
  `env: operatorCreateEnv(process.env)` when defined. Keep the `already exists` →
  `getByName` → prompt-or-skip (creating) race handling and the `relayLog` lines.
- `dispatchAgentWork`: add an `operator` branch beside the steward one — `getByName(name)`; absent →
  create (+ `recoverIfCreateFails` with `deps.scheduleRecover`); present → prompt with
  `operatorMentionPrompt`, recreating when the prompt fails on a `FAILED_STATUSES` session. Record
  the same `obs.recordEvent` shape. Do **not** call `resolveClone` on this path.
- Chat-stack URL: one exported `OPERATOR_CHAT_STACK_URL` constant
  (`env.KIT_OPERATOR_REPO_URL || "https://gitlab.techtailors.net/slopkit/chat-stack.git"`), so the
  relay and the CLI share it.
- Extend the comment on the preflight condition to name the operator, so the bypass is intentional.

## 2. `src/cli/operator-start.ts` (thin wrapper)

Model on `src/cli/guardian-daily.ts` (same client type, same `main()` guard). Export
`dispatchOperatorStart({ client, conversationId, repoUrl, defaultBranch, prompt, env })`:
`getByName(agencyOperatorSessionName(id))` → prompt when `running`/`idle`/`creating`, else
`delete` + `create({ name, agent: OPERATOR_AGENT, backend: "nix", work: { prompt, context: {
conversationId: operatorConversationId(id), role: "operator", mode: "start" } }, workdir: { kind:
"clone", url, ref }, env })`. `OPERATOR_AGENT = "repo.slopkit.dev/agency-operator:latest"`. Read
`--conversation-id`/`KIT_OPERATOR_CONVERSATION` in `main()`; exit non-zero when it is missing.

## 3. `AGENTS.md`

The operator row (line ~73) already says "not label-dispatched — reached by `@kit-operator` mention
only". Upgrade it to name the session (`agency-operator-<conversationId>`), the workdir
(`slopkit/chat-stack` clone), and the entry points (Rig runtime UI, or a mention). One table row;
the existing "first-class role in the table" bullet already covers the rest.

## Files

Changed: `relay/dispatch.ts`, `relay/dispatch.test.ts`, `AGENTS.md`.
New: `src/cli/operator-start.ts`, `src/cli/operator-start.test.ts`.
Do **not** touch: `src/runtime/session.ts`, `src/runtime/operator-env.ts`, `src/agent-ci/preflight.ts`
(decision 3), `scripts/ensure-agent-*`, `layers/**`, `relay/server.ts` (no `AgentWork` field is
needed — the derivation reads `projectId`/`mrIid`).

## Verify

- `relay/dispatch.test.ts`: an `@kit-operator` mention creates `agency-operator-<mrIid>-<projectId>`
  with agent `repo.slopkit.dev/agency-operator:latest`, a `slopkit/chat-stack` clone and the
  operator env when `KIT_TOKEN_OPERATOR` is set; a second mention with a live session prompts the
  same name and the prompt carries the MR fields; no produced name matches
  `^agency-<projectId>-<iid>-operator$`; a prompt-race on `already exists` prompts the existing
  session.
- `src/agent-ci/preflight.test.ts` (or relay dispatch test): `decidePreflight` skips a second
  `@kit-operator` dispatch when the last note is from `kit-operator` (locks the bypass assumption).
- `src/cli/operator-start.test.ts`: prompt when the session exists, `delete` + create (env + clone)
  when it does not, and no create when the id is missing.
- `npm run check:types`, `npm run lint`, `npm test`.

## Acceptance

- [ ] An `@kit-operator` mention wakes the conversation-scoped session
      (`agency-operator-<mrIid>-<projectId>`), never an MR-scoped one; two mentions on the same MR
      reach the same session.
- [ ] The created session's workdir is a clone of `slopkit/chat-stack` and its env carries the
      operator token (`GITLAB_TOKEN`) when `KIT_TOKEN_OPERATOR` is set.
- [ ] A mention on a live operator session prompts it and includes the mentioning MR's context.
- [ ] The operator path never calls `resolveClone`, and the preflight latch does not silently drop a
      re-mention (unit-tested).
- [ ] `AGENTS.md` matches the shipped lane.
