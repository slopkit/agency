---
name: memory-backend-rollout
description: Use when moving a group onto the layer memory backend or a project onto tiered memory, rolling either back, or working out why a session reads the wrong wiki (`KIT_MEMORY_LAYER_GROUPS`, `KIT_MEMORY_TIERED_PROJECTS`, `kit-memory`, `kit-memory-flat-wiki`, `kit-memory-tiered`).
---

# Rolling out a memory backend

How the backends differ: `docs/architecture/memory.md`. The rule that applies them:
`src/memory/backend.ts`.

Both lists are read only where a session is created, so a change reaches new sessions only. A
running session keeps the backend and system it was created with until it is wiped (MR merge or
close, or a stop).

## Two readers, two scopes

A list is read by the relay (forwarded by `deploy.nix`, so it changes on the next relay deploy) and
by each daily lane from its own pipeline's CI variables. Where you set the variable decides who sees
it:

- A `slopkit` group variable reaches the relay deploy and the daily lanes of every enrolled project.
- A project variable on `slopkit/agency` reaches the relay deploy and agency's own daily lanes only.
- A project variable on any other project reaches only that project's daily lanes.

## Steps

1. Layer backend for a group: add the group to `KIT_MEMORY_LAYER_GROUPS` (comma list, `*` for all)
   as a `slopkit` group variable. Set on `slopkit/agency` alone it would miss the other projects'
   daily lanes.
2. Tiered for a project (layer only): add `group/project` to `KIT_MEMORY_TIERED_PROJECTS`. The canary
   is `slopkit/agency`, set as its project variable, which covers both readers for that project. For
   another project, set it on that project for its lanes, and make sure the relay's copy names it
   too (or use a `slopkit` group variable for both).
3. Redeploy the relay (a `main` pipeline's `deploy`).
4. Check a fresh session: its create env carries `KIT_MEMORY_BACKEND=layer` and, on tiered,
   `KIT_MEMORY_SYSTEM=tiered`. The steward, indexer and operator stay on the flat wiki on a tiered
   project by design (`FLAT_WIKI_ROLES`).

Rollback is the same edit in reverse plus a redeploy; wipe or stop the sessions that should switch
now rather than at their next merge.
