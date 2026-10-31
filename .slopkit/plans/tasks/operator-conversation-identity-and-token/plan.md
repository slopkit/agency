---
title: Operator conversation id and session env (token, DSN, chat-stack workdir)
status: "status::draft"
kind: task
parent: operator-session-lifecycle
spec: operator-agent
source_mr_iid: 39
split_from_mr_iid: 39
mr_iid: 46
---
Parent epic: `operator-session-lifecycle` (MR !39). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M2
(source MR !36).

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
session name. The existing guards reject a bad *date* by regex; here the input is free text, so the
guard is an allowlist: after trimming, the id must match `^[A-Za-z0-9][A-Za-z0-9._-]*$` (it becomes
both a Rig session name segment and a `kit-operator-` suffix, so no `/`, `:`, or spaces). Throw with
the house message style, e.g.
``operatorConversationId: id must be non-empty and match [A-Za-z0-9._-] (got "<id>")``.
The human picks the id when starting a conversation; the same id must always map to the same
session so a second prompt reuses it. Extend `src/agent-ci/conversation-id.test.ts`:
`operatorConversationId("x") === "kit-operator-x"`, a multi-word id round-trips, and empty /
whitespace / `"a/b"` / `"a b"` each throw.

## 2. Create env — `src/runtime/operator-env.ts` (new)

Mirror `steward-env.ts` exactly (same shape, same ordering, same blank-value trimming). Forward, in
order:

- `KIT_TOKEN_OPERATOR` → `GITLAB_TOKEN` (the runtime maps `KIT_TOKEN_<ROLE>` only when it is in the
  runtime env, which it is not for the operator).
- `KIT_MEMORY_GROUP`, falling back to `CI_PROJECT_NAMESPACE` — without it `memory_*` tools have no
  wiki target, because Rig sessions do not inherit the CI job env.
- `FLUE_DATABASE_URL` when present, so transcripts work without a kubectl tunnel.
- `GITLAB_HOST` last, defaulting to `gitlab.techtailors.net`, so the resolvers do not fall back to an
  inherited `CI_API_V4_URL`.

Return `undefined` when the map would be empty, so callers omit `env`. Tests in
`src/runtime/operator-env.test.ts` mirror `guardian-env.test.ts`: forwards token + host; forwards
memory group (from `KIT_MEMORY_GROUP` and from `CI_PROJECT_NAMESPACE`) and DSN when present;
returns `undefined` when neither token nor DSN is present; ignores blank values.

Note for the next task: `relay/dispatch.ts` already has a generic `roleSessionEnv(role)` that keys off
`KIT_TOKEN_<ROLE>`. This helper is the create-path equivalent (it also carries the DSN); do not
replace the relay's generic path with it.

## 3. Workdir URL — one named home, no layer changes

The session workdir is a scratch clone of `slopkit/chat-stack`, not `slopkit/agency` and not a
single target project (human decision, epic MR !39, 2026-10-12).

- The house convention for a clone URL is a **per-role env knob resolved at the CLI/entry point**,
  not a TS constant: `src/cli/guardian-daily.ts` reads `KIT_GUARDIAN_REPO_URL`, `steward-daily.ts`
  reads `KIT_AGENCY_REPO_URL`. Follow that: name the knob `KIT_OPERATOR_REPO_URL`, defaulting to
  `https://gitlab.techtailors.net/slopkit/chat-stack.git`. Since this task ships no entry point
  (Task 3 of the epic does), pin the knob as a single exported constant now and have the ratio
  documented next to it — e.g. `export const OPERATOR_REPO_URL_DEFAULT = "https://gitlab.techtailors.net/slopkit/chat-stack.git"`
  in `src/runtime/operator-env.ts`, with a doc comment stating that the entry point reads
  `KIT_OPERATOR_REPO_URL || OPERATOR_REPO_URL_DEFAULT`. That gives the next task one place to import
  from and satisfies "not duplicated in string literals" without inventing a config module.
  - Do **not** put the URL literal in the plan body as the only home; the constant is the home.
  - If the default branch cannot be resolved at create time, pass `main`.
  - Note: SPEC M2 still says the workdir is "a clone of `slopkit/agency`". That line is stale — the
    epic plan (MR !39, "Decisions") supersedes it with `slopkit/chat-stack`. This task follows the
    epic; leave the SPEC alone (a docs pass owns it).

- **`layers/operator-kit/default.nix`: no change needed for the token or the DSN.** Verified:
  - `layers/operator-kit` already declares `GITLAB_TOKEN` (description names `KIT_TOKEN_OPERATOR`)
    and `KIT_MEMORY_GROUP`. Role *layers* do not "forward `KIT_TOKEN_<ROLE>`"; they declare the
    secret, and Rig maps `IdentityRole.tokenVar` (`src/agents/identities.ts`) to it and injects it
    into the session env at materialize time. `layers/agency` is the same shape. So a hand-created
    session already has `GITLAB_TOKEN` from the layer, and `operatorCreateEnv`'s `GITLAB_TOKEN` is
    the belt-and-braces path for non-Rig callers.
  - `FLUE_DATABASE_URL` **must not** be added to the operator-kit scope: `flake.nix` asserts the
    operator-kit secretspec contains no `FLUE_DATABASE_URL`/`FLUE_MODEL` (the operator composes no
    `flue` layer). The DSN reaches the session only through `operatorCreateEnv`'s `env` payload.
  - Keep this task additive and do not touch `layers/agency`.

## Files

New: `src/runtime/operator-env.ts` (env helper + `OPERATOR_REPO_URL_DEFAULT`),
`src/runtime/operator-env.test.ts`.
Changed: `src/agent-ci/conversation-id.ts` (+ test). Optionally `src/runtime/session.ts` only if a
default constant belongs there (it does not — the name helpers are already there; the URL is env).
`layers/operator-kit/default.nix` is **not** expected to change; touch it only if a test proves a
gap.
Do **not** touch: `relay/`, `scripts/ensure-agent-*`, `agents/agency-operator/**`,
`src/runtime/steward-env.ts`, `src/runtime/guardian-env.ts`, `layers/agency/**`, the SPEC.

## Verify

- Unit: `operatorConversationId` rejects empty/unsafe ids and prefixes `kit-operator-`;
  `operatorCreateEnv` cases above.
- Type/lint: `npm run check:types`, `npm test`, `npm run lint`.

## Acceptance

- [ ] `operatorConversationId("x")` → `kit-operator-x`; empty/whitespace/unsafe ids throw.
- [ ] `operatorCreateEnv` forwards token + host, forwards memory group (both sources) and DSN when
      present, and returns `undefined` when neither token nor DSN is present.
- [ ] The `chat-stack` repo URL has one named home (`OPERATOR_REPO_URL_DEFAULT`, with
      `KIT_OPERATOR_REPO_URL` named as the entry-point override) and appears in no other literal.
- [ ] No layer change is required: the operator session already receives `GITLAB_TOKEN` from the
      `operator-kit` secret, and the DSN travels only in the create `env` payload.

## Risks

- **Over-eager layer edit.** The obvious reading of "the layer forwards the token" sends the
  Developer into `layers/operator-kit`; there is nothing to add (secret declaration + Rig injection
  already cover it), and adding `FLUE_DATABASE_URL` there breaks the `flake.nix` assertion.
- **M1 coupling.** Nothing here compiles against M1 code, but `operatorCreateEnv` is only exercised
  end-to-end once the image exists; keep the unit tests env-only so they run before M1.
