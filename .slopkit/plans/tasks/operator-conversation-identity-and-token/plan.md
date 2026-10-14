---
title: Operator conversation id and session env (token, DSN, chat-stack workdir)
status: "status::draft"
kind: task
parent: operator-session-lifecycle
spec: operator-agent
source_mr_iid: 39
split_from_mr_iid: 39
---
Parent epic: `operator-session-lifecycle` (MR !39). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M2 (source MR !36).

**Blocked by:** epic `operator-role` (M1). The `kit-operator` identity, `KIT_TOKEN_OPERATOR`, and the
`repo.slopkit.dev/agency-operator:latest` image come from M1. Do not start until M1 has merged;
this task must still degrade cleanly when the token is absent.

**Outcome:** an operator session can be created by hand with its own env — the operator PAT, the
memory group, and the transcripts DSN — and it knows its deterministic conversation identity
(`kit-operator-<id>`) and that its workdir is the `slopkit/chat-stack` checkout.

**What already exists (verified against `main` at epic merge).** `agencyOperatorSessionName` /
`agencyOperatorSessionPrefix` landed with M1 in `src/runtime/session.ts` (plus tests).
`src/agent-ci/conversation-id.ts` has `stewardConversationId` / `guardianConversationId` but no
operator function. `src/runtime/steward-env.ts` and `guardian-env.ts` are the env template: build a
`Record<string, string>`, return `undefined` when it would be empty, hardcode `GITLAB_HOST` last.
Do not re-add the session-name helper.

## 1. Conversation id — `src/agent-ci/conversation-id.ts`

Add `operatorConversationId(conversationId: string)` → `kit-operator-<id>`, guarding like
`stewardConversationId` does: reject an empty/whitespace id and one with characters unsafe in a
session name (letters, digits, `-`, `_`; keep the guard message in the house style). The human
picks the id when starting a conversation; the same id must always map to the same session so a
second prompt reuses it. Extend `src/agent-ci/conversation-id.test.ts`.

## 2. Create env — `src/runtime/operator-env.ts` (new)

Mirror `steward-env.ts` exactly. Forward, in order:

- `KIT_TOKEN_OPERATOR` → `GITLAB_TOKEN` (the runtime maps `KIT_TOKEN_<ROLE>` only when it is in the
  runtime env, which it is not for the operator).
- `KIT_MEMORY_GROUP`, falling back to `CI_PROJECT_NAMESPACE` — without it `memory_*` tools have no
  wiki target, because Rig sessions do not inherit the CI job env.
- `FLUE_DATABASE_URL` when present, so transcripts work without a kubectl tunnel.
- `GITLAB_HOST` last, defaulting to `gitlab.techtailors.net`, so the resolvers do not fall back to an
  inherited `CI_API_V4_URL`.

Return `undefined` when the map would be empty, so callers omit `env`. Tests in
`src/runtime/operator-env.test.ts` mirror `guardian-env.test.ts`: forwards token + host; forwards
memory group and DSN when present; returns `undefined` when neither token nor DSN is present.

Note for the next task: `relay/dispatch.ts` already has a generic `roleSessionEnv(role)` that keys off
`KIT_TOKEN_<ROLE>`. This helper is the create-path equivalent (it also carries the DSN); do not
replace the relay's generic path with it.

## 3. Workdir + fan-out env

The session workdir is a scratch clone of `slopkit/chat-stack`, not `slopkit/agency` and not a
single target project (human decision, epic MR !39, 2026-10-12).

- Make that reachable without a hardcoded private URL in TS: add `KIT_OPERATOR_REPO_URL` (default
  `https://gitlab.techtailors.net/slopkit/chat-stack.git`) beside the existing `KIT_AGENCY_REPO_URL`
  knobs, so the next task and scripts use one constant. If a default branch cannot be resolved,
  pass `main`.
- `layers/operator-kit/default.nix` (the layer the operator already composes): forward
  `KIT_TOKEN_OPERATOR` → `GITLAB_TOKEN`, `KIT_MEMORY_GROUP`, and `FLUE_DATABASE_URL` the way the
  other role layers forward their keys, so a session created without the `env` payload still has a
  token. Keep it additive; do not touch `layers/agency`.

## Files

New: `src/runtime/operator-env.ts`, `src/runtime/operator-env.test.ts`.
Changed: `src/agent-ci/conversation-id.ts` (+ test), `src/runtime/session.ts` only if a default
constant belongs there, `layers/operator-kit/default.nix`.
Do **not** touch: `relay/`, `scripts/ensure-agent-*`, `agents/agency-operator/**`,
`src/runtime/steward-env.ts`, `src/runtime/guardian-env.ts`, `layers/agency/**`.

## Verify

- Unit: `operatorConversationId` rejects empty/unsafe ids and prefixes `kit-operator-`;
  `operatorCreateEnv` cases above.
- Type/lint: `npm run check:types`, `npm test`, `npm run lint`.

## Acceptance

- [ ] `operatorConversationId("x")` → `kit-operator-x`; empty/unsafe ids throw.
- [ ] `operatorCreateEnv` forwards token + host, forwards memory group and DSN when present, returns
      `undefined` when neither token nor DSN is present.
- [ ] The `chat-stack` repo URL has one named home and is not duplicated in string literals.
- [ ] The operator layer forwards its token so a hand-created session has `GITLAB_TOKEN`.
