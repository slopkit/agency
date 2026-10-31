---
title: Sessions resolve this GitLab instance and reach the memory group
status: "status::draft"
kind: task
parent: agent-lane-plumbing
spec: steward-lane-plumbing
source_mr_iid: 12
split_from_mr_iid: 12
mr_iid: 21
---
Parent epic: `agent-lane-plumbing` (MR !12). SPEC: `.slopkit/specs/steward-lane-plumbing/SPEC.md`, Item 2.

**Outcome:** a session running in any agent lane talks to `gitlab.techtailors.net` rather than gitlab.com and can see the kit-memory group. Two halves, both load-bearing: the resolvers must prefer the agency-owned host, **and** the session must actually carry it (`CI_API_V4_URL=https://gitlab.com/api/v4` appears in a session from the base layer; if `GITLAB_HOST` is also `gitlab.com` there, swapping the order alone changes nothing).

**Files:** `src/agents/shared.ts`, `src/memory/gitlab-api.ts`, `relay/dispatch.ts`, `src/runtime/steward-env.ts`, `src/runtime/guardian-env.ts`, `layers/agency/default.nix`, `agents/agency-steward/default.nix`, plus tests.

## 1. Resolvers prefer `GITLAB_HOST`

Same shape in three places — `toolContextFromEnv` (`src/agents/shared.ts:196`), `memoryConfigFromEnv` (`src/memory/gitlab-api.ts:45`), `resolveCloneFromEnv` (`relay/dispatch.ts:598`):

```ts
const apiUrl = process.env.GITLAB_HOST
  ? `https://${process.env.GITLAB_HOST}/api/v4`
  : (process.env.CI_API_V4_URL || "https://gitlab.techtailors.net/api/v4");
```

Safe in CI: `.gitlab-ci.yml` sets `GITLAB_HOST: gitlab.techtailors.net` and both names the same instance.

## 2. Session env carries the host and group

- `roleSessionEnv` (`relay/dispatch.ts:124-131`) currently returns only `GITLAB_TOKEN`. Forward `GITLAB_HOST` (`env.GITLAB_HOST || "gitlab.techtailors.net"`) and `KIT_MEMORY_GROUP` when resolvable, so trigger-path sessions do not depend on the layer's `contextEnv` mapping.
- Do the same in the daily-lane create envs (`stewardCreateEnv`, `src/runtime/steward-env.ts`, and its guardian twin, `src/runtime/guardian-env.ts`), which today forward the group but not the host. Their existing tests assert `toEqual({ GITLAB_TOKEN: <pat> })`-style shapes — update them.

## 3. Layer

- `layers/agency/default.nix:80` already declares `KIT_MEMORY_GROUP`; add `default = "slopkit";` to that entry (not a secret, same shape as `GITLAB_HOST` at `:75`).
- `agents/agency-steward/default.nix:10`: put `layers.gitlab` first → `agent.compose = [ layers.gitlab layers.brave-search ];`. The reorder alone may not flip precedence (see Risks) — treat forwarded env as the fix and this as defence in depth. The flake check (`flake.nix:214-216`) uses `index`, so it does not pin the order.

## Tests

- A `toolContextFromEnv` case with `{ GITLAB_HOST: "gitlab.techtailors.net", CI_API_V4_URL: "https://gitlab.com/api/v4" }` asserting `https://gitlab.techtailors.net/api/v4`; the same pair for `memoryConfigFromEnv` and `resolveCloneFromEnv`.
- `roleSessionEnv` and both daily create-env helpers return the host and group alongside the token.

## Acceptance

- With `GITLAB_HOST` set and `CI_API_V4_URL=https://gitlab.com/api/v4` inherited, all three resolvers return the self-hosted API URL.
- A steward session started by the relay and by the daily job reports `GITLAB_HOST=gitlab.techtailors.net` and `KIT_MEMORY_GROUP=slopkit` in its process env.
- `layers/agency/default.nix` gives `KIT_MEMORY_GROUP` a default.

## Proof, not inference

Before closing this task, dump the session env (`/proc/<flue pid>/environ`) of one relay-triggered steward session and one daily steward session and paste the two `GITLAB_HOST` values into the MR body. If a composed layer still injects `gitlab.com`, fall back to setting the host on `agent.env`/the compose fork rather than trusting layer precedence, and say so on the MR.

## Risks

- **Layer precedence is unverified.** Nothing in this repo pins which composed layer wins for `GITLAB_HOST`; `agents/role.nix:12` composes `[ layers.unslop layers.agency ]` and the steward's own compose may be concatenated in front of it, making the reorder a no-op. The forwarded env (2) is the part that must work; the session dump gates calling this done.
- **`KIT_MEMORY_GROUP` default shadows the namespace.** `memoryGroupFromEnv` (`src/memory/gitlab-api.ts:29-37`) prefers `KIT_MEMORY_GROUP` over `CI_PROJECT_NAMESPACE`, so a layer default of `slopkit` overrides the child project's namespace for every role. All enrolled projects are under `slopkit` today, so behaviour is identical — note it in the MR body as a change for any future out-of-group project.
