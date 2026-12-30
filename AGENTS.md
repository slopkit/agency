# Agency

`@slopkit/agency`: the Flue agents, the child-project CI template and the kit-relay acceptor that
turns GitLab webhooks into Rig sessions. `README.md` and `docs/guide.md` describe the workflow;
`docs/architecture/README.md` indexes how the pieces behave. GitLab is `gitlab.techtailors.net`.

## The MR state machine

- Status changes go through `mr_set_status` and the edges in `src/gitlab/status-machine.ts`. A new
  tool, CLI or relay path never writes a `status::*` label by hand, and agents never mutate through
  raw `glab`: the role-scoped edge is what keeps a role in its lane.
- `status::blocked` is a person's stop: no agent edge enters or leaves it.
- Agents merge their own work, with no human approval: `mr_merge` needs `status::deploy-approved`,
  a green latest pipeline (or none) and no conflicts. Each role's merge lane lives in
  `src/tools/core/gitlab-actions.ts`; add a lane there, not a special case elsewhere.
- A person is asked only through `mr_ask_human` (`human::question`); `mr_merge` refuses while it is
  open, so a question cannot be merged over.
- `ROUND_STATUSES` is the one list the round budget both gates and counts: a status added to the
  gate and not the count is a free gate.
- Dispatch comes from `kit::`/`status::` labels, `@bot-<role>` mentions and the previous note's
  agent. There are no `next::` labels.

## Runtime boundaries

- On GitLab and GitHub agents run only as Flue on Rig sessions created by the relay. In SlopKit Pile
  they run as OpenCode in one image per role, `agency-pile-<role>`, and Pile creates the sessions: nothing of the
  relay, the labels or the `mr_*` tools belongs in `layers/pile-roles` or `layers/pile-stages` (`docs/pile.md`). CI does issue sync, package checks,
  deploy and the daily lanes; it runs no agent jobs (`kit:agent:*`, workers, dual runs).
- Agency agents and tools ship on the `agency` layer; `@flue` resolution stays in the flue layer,
  and the harness runner knows nothing about Flue.
- The operator runs OpenCode, not Flue. Its tools are `@opencode-ai/plugin` adapters in
  `src/tools/opencode/`, declared on `layers/operator-kit`: the operator never composes
  `layers/agency`, so a declaration there never reaches it. Adapters stay Flue-free and import the
  shared bodies in `src/tools/core/` through `@slopkit/agency/...`.
- Agency CI always takes the current `slopkit/rig`: the `rig/latest` CLI,
  `@slopkit/runtime-client@latest` and the kit flake at `?ref=main`. Import kit layers from
  `slopkit/rig`; vendor none here.
- Each role on a forge is a flake at `agents/agency-<role>` (directory name = image name) that declares its
  layer inputs, so it builds and publishes alone. Publish scripts carry no per-role cases.
- Upstream skills are layer refs (`repo` + `rev` + hash) that `rig build` fetches, never copies in
  `src/skills/`. A pinned skill set repeated across layers stays byte-identical (a test checks it):
  `rig publish` archives each layer as a self-contained flake and rejects imports from outside it.
- Add a role only when it owns a distinct lane.

## Secrets and tenants

- No runtime secret reaches a session. Never forward `RIG_RUNTIME_TOKEN`, `RIG_TOKEN_*`,
  `KIT_WEBHOOK_TOKEN` or `GITLAB_WEBHOOK_TOKEN` in a create env or `x-kit-session-env`; Rig answers
  400. The operator's `session_stop` runs on a control token the relay mints for it
  (`docs/architecture/runtime-tokens.md`).
- On the hosted relay a tenant's handler holds only that tenant's tokens, never the shared
  runtime's administrative one.
- Every hosted decision is made on numeric GitHub ids (`gh-<account id>` tenants, `<login>:<user
  id>` admins), never on logins: a login can be renamed and registered again.

## Child projects

- All agentic files of a child project live in one `.slopkit/` tree (config, specs, plans, mirrors,
  agent and skill overlays). `.slopkit/config.ts` is SlopKit's and wraps Flue; child projects never
  see a `flue.config.ts`.
- Children `include:` the agency CI template and override locally; complexity lives in agency.
- Enrol every real SlopKit group project. `slopkit/kit-memory`, `slopkit/kit-memory-flat-wiki`,
  `slopkit/kit-memory-tiered` (wiki stores) and `dev-agency/test-*` get no agentic CI.

## CI

- Tag jobs `nix` alone, so either Nix runner takes them. `k8s` pins a job to agentix; only Push's
  `deploy` talks to the cluster and carries it.
- A job cannot hand itself a token through `variables:`: group variables outrank it, and the group
  already defines `GITLAB_TOKEN`, so `GITLAB_TOKEN: $STRONGER` silently runs as the bot (the 403 on
  every `kit:ensure-identities` run, the `deleted=0 failed=241` cleanup night). Read your own
  variable name or assign `GITLAB_TOKEN=` inside `script:`.
- A job proves it did the work, not just that it exited: a named red job for a missing input
  (`kit:assert-secrets`), a non-zero exit plus a closing count (`deleted=… failed=…`) when any item
  failed. Integration tests wait for real `bot-*` work (webhook → Rig → notes, split MRs, status)
  rather than flipping statuses or opening MRs themselves.
- `docs/maintenance-checks.md` explains what each scheduled job and gate means before you change one.

## Code

- CLIs run under `node --experimental-strip-types`, which erases types without transforming them:
  write fields and assignments out, never constructor parameter properties (oxlint enforces it; see
  `docs/checks.md` for the rest of the gate and the helpers a new module should reuse).

## Writing

- Specs, plans and MR descriptions name behaviour, acceptance criteria and proof, never which files
  change; the developer decides that.
- Public docs pitch self-hosting, open source and bring-your-own model key, leading with self-hosting
  the acceptor and runtime. The hosted relay (`relay.cloud.slopkit.dev`, invite only) is the other
  option, never the default.
