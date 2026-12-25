# Group memory

The group wiki is separate from Flue's MR-scoped session state. Where a session's memory lives is
decided once, at session create, and never changes for that session. The rules are in
`src/memory/backend.ts`; the rollout steps are in the `memory-backend-rollout` skill.

## Backends and systems

- **builtin**: agency's own `memory_*` tools and start-of-run digest over the GitLab API, on
  `<group>/kit-memory`.
- **layer**: the `mem` service of `slopkit/rig`'s `memory` layer, mounted over MCP as
  `mcp__memory__*`, on `<group>/kit-memory-flat-wiki`. Every Flue role composes the layer; on
  builtin it serves nothing. The service pushes with the role's own `GITLAB_TOKEN` PAT, the same
  credential the builtin tools use, so it adds no privilege.

`KIT_MEMORY_LAYER_GROUPS` (comma list of groups, `*` for all) picks the layer and the session
carries `KIT_MEMORY_BACKEND=layer`. On the layer, `KIT_MEMORY_TIERED_PROJECTS` (comma list of
`group/project`) switches a project to mem's tiered system on `<group>/kit-memory-tiered`
(`KIT_MEMORY_SYSTEM=tiered`). The steward, indexer and operator stay on the flat wiki
(`FLAT_WIKI_ROLES`): their output is a flat-wiki page something else reads. The run timeline and
agency's own wiki writes stay on the flat wiki on either system.

On GitHub, builtin memory is the private repo `<org>/agency-memory` (the connection's
`memoryNamespace`, else the repository's owner), read and pushed with the App's installation token.
The App cannot create a repository, so `npm run memory:init -- <org>` creates it with the person's
own `gh` sign-in (`src/cli/memory-init.ts`). The relay names the org in `KIT_MEMORY_GROUP` only
once the App can read that repo (`src/tenants/memory-repo.ts`); until then the session mounts no
`memory_*` tools and its instructions say there is no group memory yet.

The operator has no Flue module; its `memory-*` OpenCode adapters call the session's mem service on
the layer and fall back to the builtin bodies otherwise.

## The start-of-run digest on the layer

`useAgentStart` in `src/agents/shared.ts` fetches mem's `startup` digest on every wake (60 s budget:
the first wake clones the whole history). The text is persisted (`memoryDigest`) and rendered by
`agentInstructions`; it is also appended as an `agency_memory` signal (`tagName: "memory"`), but only
when the hash of the digest without its timeline (`### Recent timeline`, and tiered's
`Recent work (oldest first):` block) differs from `memoryDigestHash`. Agency appends the timeline
after every run, so hashing it would resend a ~2000-token message on every wake.

Both the signal and the persisted text are needed because of Flue's render order (Flue 2.0.3):

- The agent function renders the instructions at submission initialisation, before start hooks
  (`@flue/runtime/dist/builtin-providers-*.mjs:537-541`, `conversation-stream-store-*.mjs:2150-2156`).
  A non-joined delivery's hooks do not re-render (`:1570-1574`, called without `joined` at
  `:4460`); the next render is `prepareNextTurn` after the first turn
  (`@earendil-works/pi-agent-core/dist/agent-loop.js:138`). State set in a start hook therefore
  reaches the instructions only from the second model call, contrary to `agent-hooks-api.md:30`.
- Signals appended by the hook are in the conversation before turn one (`:1591-1595`).

So the signal covers turn one of a wake whose digest changed, and the persisted text covers turn two
on, later wakes, and the prompt Flue re-renders after compaction. `memory` itself is a
framework-reserved signal type (`dispatch-*.mjs:18-28`, enforced at `:73`), hence `agency_memory`.
`ctx.append` also moves the `useDelivery()` cursor (`:1515-1521`), which no agency role reads.
