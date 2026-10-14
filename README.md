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

## The operator session

The operator is not tied to one MR or one project. It is meant to be one long-lived conversation
that works out of a scratch clone of `slopkit/chat-stack`, cloning another project only when it
decides to work there.

That start path is not wired yet. The pieces on `main` today are the ids, the URL constant, and the
create-env shaper; the routing that would create the session is the epic's M2 Task 3, and this repo
has no `relay/` change for it. So a `@kit-operator` mention does not reach the operator: `relay/`
never dispatches the role, and the generic MR path would build `agency-<projectId>-<iid>-operator`
with thread `kit-mr-<iid>-operator`, the two ids `src/runtime/session.ts` rules out. Nothing
constructs `agency-operator-<id>` yet, so no operator session can be started, from the Rig runtime
UI or anywhere else.

You pick the conversation id, and the same id always maps to the same session
(`agency-operator-<id>`, conversation thread `kit-operator-<id>`), so a second prompt continues the
thread instead of starting a new one. Ids are trimmed and must match `[A-Za-z0-9][A-Za-z0-9._-]*`:
they become a session-name segment, so `/`, `:`, and spaces are rejected.

The session's env comes from the create call (`operatorCreateEnv` in `src/runtime/operator-env.ts`),
which returns `undefined` when it would be empty so callers can omit `env`:

| Input | Becomes | Why |
|---|---|---|
| `KIT_TOKEN_OPERATOR` | `GITLAB_TOKEN` | The operator PAT. Without it every GitLab tool fails with "No GitLab token". |
| `KIT_MEMORY_GROUP` (or `CI_PROJECT_NAMESPACE`) | `KIT_MEMORY_GROUP` | The kit-memory wiki target. Rig sessions do not inherit the CI job env, so `memory_*` has no target without it. |
| `FLUE_DATABASE_URL` | `FLUE_DATABASE_URL` | The transcripts DSN, so transcripts do not need a kubectl tunnel. It travels only in this create payload. The operator composes no flue layer, and the operator-kit secretspec must not declare it. |
| `GITLAB_HOST` | `GITLAB_HOST` | Always set last, defaulting to `gitlab.techtailors.net`, so resolvers do not fall back to an inherited `CI_API_V4_URL`. |

The workdir URL has one named home, `OPERATOR_REPO_URL_DEFAULT`. The knob that will override it is
`KIT_OPERATOR_REPO_URL`, and nothing reads that knob yet. It is reserved for the entry point M2
Task 3 adds.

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
