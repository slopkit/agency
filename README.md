# @slopkit/agency

Node 26 + Flue agents and a GitLab CI template for an agentic development loop.
Child projects keep app code at the repo root and put all kit state under `.slopkit/`.

## Quick start (this package)

```bash
devenv shell   # Node 26 + FLUE_MODEL
npm ci
npm test
npm run check:types
```

Run an agent (needs provider API key, e.g. `DEEPSEEK_API_KEY`):

```bash
npx flue run src/agents/scaffolder.ts --message "ping"
```

## Child projects

1. Add `.slopkit/config.ts` (see `templates/child/.slopkit/config.ts`).
2. Include the CI template:

```yaml
include:
  - project: 'slopkit/agency'
    ref: 'main'
    file: '/templates/gitlab-ci/agentic.yml'
```

3. Set CI variables: `DEEPSEEK_API_KEY` (or key for `FLUE_MODEL`), `GITLAB_TOKEN`.

Optional: deploy `relay/` to forward GitLab webhooks into `kit:sync-webhook`.

## Agents

Scaffolder → Planner → Developer → Reviewer → Tester → Documenter. Status is a state machine;
`mr_set_status` applies labels plus draft/review side effects. See `AGENTS.md`.

Two roles are outside that MR chain and are reachable by `@kit-<role>` mention only, never by a
label: the **steward** (`@kit-steward`, daily maintenance review) and the **operator**
(`@kit-operator`). The operator composes OpenCode as its work service rather than Flue, so it has
no agent module and no status-machine edges; its tools reach it through the OpenCode adapters
scoped by its row in `src/tools/acl.ts`.

## Role images

Every `agency-<role>` image composes the agency layer, which ships the text tools the agent
scripts and docs call: `sed`, `awk`, `diff`, `rg` and `glab`, on top of what the flue and git
layers provide. `scripts/wait-ci.sh` needs `glab`, and `memory_search` takes its `rg` path instead
of the grep fallback. The `agency-session-tools` flake check asserts all five resolve in the
`developer` and `steward` roots, and `flake-checks` runs it on MRs that touch `layers/`, `agents/`
or the flake. Dropping one fails CI, not a live session.

## Layout

- `src/` — Flue agents, tools, sync, GitLab helpers
- `templates/gitlab-ci/agentic.yml` — child CI include
- `templates/child/` / `project-template/` — minimal child example
- `relay/` — webhook → pipeline trigger

## License

AGPL-3.0 — see LICENSE.
