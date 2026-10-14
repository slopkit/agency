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

Two roles are outside that MR chain and are never resolved from a label: the **steward**
(`@kit-steward`, daily maintenance review) and the **operator** (`@kit-operator`, a chat session
across projects). The operator composes OpenCode as its work service rather than Flue, so it has no
agent module and no status-machine edges; its tools reach it through the OpenCode adapters scoped by
its row in `src/tools/acl.ts`. See [The operator session](#the-operator-session) for how it starts.

## The operator session

The operator is not tied to one MR or one project. It is one long-lived conversation that works out
of a scratch clone of `slopkit/chat-stack`, cloning another project only when it decides to work
there.

There are three ways to reach the conversation, all of them producing the same session name:

| Start | Conversation id | Where the id comes from |
|---|---|---|
| Rig runtime UI | You pick it | The conversation you open |
| `npm run operator:start -- --conversation-id <id>` | You pick it (`KIT_OPERATOR_CONVERSATION` also works) | The flag, for scripting a start; no CI job |
| `@kit-operator` mention on an MR | Derived | `` `${mrIid}-${projectId}` ``, so no human has to choose one |

The same id always maps to the same session (`agency-operator-<id>`, conversation thread
`kit-operator-<id>`), so a second prompt continues the thread instead of starting a new one. Ids are
trimmed and must match `[A-Za-z0-9][A-Za-z0-9._-]*`: they become a session-name segment, so `/`,
`:`, and spaces are rejected.

A mention is the case with no human to pick an id. The relay derives one from the mentioning MR
(`mentionConversationKey` in `relay/dispatch.ts`), so two mentions on the same MR reach the same
session and a mention on another MR gets another. The operator is never an MR-scoped session: the
generic path's `agency-<projectId>-<iid>-operator` and its `kit-mr-<iid>-operator` thread stay
unused.

The operator has no MR clone, so the relay takes the same structural exception it takes for the
steward: `getByName` then `create` or `prompt` on the runtime API, with `resolveClone` and the
trigger route never applied. The trigger route carries no create-time env, and the operator needs
it. The relay creates a session on the first mention (agent `repo.slopkit.dev/agency-operator:latest`,
workdir a clone of `slopkit/chat-stack`) and prompts it on the next. A create that races another is
folded into a prompt of whichever session won, which is the only guard against two sessions per
conversation.

A Flue session keeps the `initialData` of its create. The operator session outlives the mention that
started it, so a mention prompt carries its own MR context (`operatorMentionPrompt`): project, title,
URL, author, note, and the `glab mr note -R <project>` reminder. The MR being mentioned need not be
the directory the session is working in.

The session's env comes from the create call (`operatorCreateEnv` in `src/runtime/operator-env.ts`),
which returns `undefined` when it would be empty so callers can omit `env`:

| Input | Becomes | Why |
|---|---|---|
| `KIT_TOKEN_OPERATOR` | `GITLAB_TOKEN` | The operator PAT. Without it every GitLab tool fails with "No GitLab token". |
| `KIT_MEMORY_GROUP` (or `CI_PROJECT_NAMESPACE`) | `KIT_MEMORY_GROUP` | The kit-memory wiki target. Rig sessions do not inherit the CI job env, so `memory_*` has no target without it. |
| `FLUE_DATABASE_URL` | `FLUE_DATABASE_URL` | The transcripts DSN, so transcripts do not need a kubectl tunnel. It travels only in this create payload. The operator composes no flue layer, and the operator-kit secretspec must not declare it. |
| `GITLAB_HOST` | `GITLAB_HOST` | Always set last, defaulting to `gitlab.techtailors.net`, so resolvers do not fall back to an inherited `CI_API_V4_URL`. |

The workdir URL has one named home, `OPERATOR_REPO_URL_DEFAULT` in
`src/runtime/operator-env.ts`. `KIT_OPERATOR_REPO_URL` overrides it, and both entry points read it
through `operatorChatStackUrl` (`relay/dispatch.ts`) or inline (`src/cli/operator-start.ts`).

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
