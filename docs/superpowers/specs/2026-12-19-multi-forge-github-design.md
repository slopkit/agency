# Agency on GitHub, and on any GitLab

Date: 2026-12-19
Status: agreed in a grilling session, ready for planning

Related: `slopkit/mem` !14 (memory sources, expiry and promotion), a separate piece of work.

## Problem

Agency works merge requests only on `gitlab.techtailors.net`, for SlopKit's own groups. GitLab is
wired in everywhere:

- About 61 modules hold the concrete `GitLabClient` (`src/gitlab/client.ts`). `ToolContext.gitlab`
  is that class, and about 25 scripts build `/api/v4` URLs themselves.
- Each role is a GitLab user that `scripts/ensure-agent-identities.ts` creates with an admin token.
  Its PAT is kept in group CI variables. Mentions (`@bot-*`), wake-marker reactions
  (`src/relay/wake-markers.ts`) and bot detection all depend on those users.
- The status machine relies on GitLab scoped labels (`status::*`) for exclusivity.
- The webhook route is `POST /hooks/gitlab`. It authenticates with the `x-gitlab-token` header and
  parses `object_kind` payloads.
- CI does three jobs: relay-triggered pipelines sync issues, pipeline schedules start the daily
  roles, and the merge gate reads MR pipelines. `agentic.yml` installs the package from the GitLab
  npm registry.
- The console signs people in with GitLab OAuth and reads through `GitLabClient`. It assumes
  numeric `projectId` + `iid`.
- Memory lives in GitLab projects (`src/memory/gitlab-api.ts`).
- Prompts, skills and tool names (`mr_*`) mention GitLab, MRs, `!iid` and `glab` several hundred
  times.

Outside teams can't use it: not on GitHub, and not on GitLab instances where we aren't admin.

## Goals

- Projects hosted on GitHub get the same agent team, with every role and feature at parity with
  GitLab, the scheduled roles and console sign-in included.
- Outside GitLab projects work too: gitlab.com and self-managed GitLab 17 or newer, Free tier
  included.
- One relay serves both forges. The same code runs self-hosted or as SlopKit's hosted
  multi-tenant service.

## Non-goals

- Moving Agency's own CI, releases or deploys off GitLab.
- Running agents inside GitHub Actions or GitLab CI. Agents run on the Rig runtime the tenant
  configures.
- SlopKit paying for models. Tenants bring their own model keys.
- Testing on GitHub Enterprise Server in v1. The design leaves room for it.
- A GitHub counterpart to `gitlab-overlay/`. The console replaces it.

## Model

### Tenants and forge connections

The relay holds tenants. Each tenant has one or more **forge connections**, made of a forge
(`github` or `gitlab`), an API base URL, an identity mode and its credentials. The API base URL is
set per connection, so GitHub Enterprise Server needs no new code. Self-hosted is a deployment with
one tenant, and it is built first. Hosted adds onboarding and isolation between tenants on top.

`.slopkit/config.ts` keeps only behaviour: agents, model, sync, and a Rig runtime **by name**.
Hosts, identities and secrets never live in the repository.

### Secrets

Secrets sit behind a `SecretStore` interface: GitHub App private keys, PATs, webhook secrets,
model API keys and Rig runtime credentials. The first implementation is **OpenBao/Vault**: KV v2
per tenant, with the relay authenticating through Kubernetes auth. The relay's database stores
only references (`bao://tenant/<id>/...`). Secrets are fetched when a session starts or a call is
made, and are never written to disk or put into CI variables.

### Rig runtimes

Runtimes are registered per tenant, and their credentials go in the secret store. A project picks
one by name in `.slopkit/config.ts` and can't name a URL. If it names none, the tenant's default
is used.

### Identity modes

Each forge connection chooses one of three modes. The same three exist on both forges.

| Mode | GitHub | GitLab |
|---|---|---|
| single | one GitHub App; every role acts as `<app>[bot]` | one project or group access token |
| per-role | one GitHub App per role (`agency-planner[bot]`, …) | one access token or pre-created user per role |
| machine users | one account per role with a PAT, which the tenant supplies | one user per role with a PAT, which the tenant supplies (today's model, without requiring admin) |

Today's admin path, where `ensure-agent-identities` creates users, stays as one way to provision
the per-role or machine-user modes on instances where we are admin.

The role is always recorded in the relay and shown in each comment's header. Bot detection uses
the identities configured for the connection, not username regular expressions.

### Summoning and mentions

Every mode accepts `@<identity> <role> …` and `/agency <role> …`. The per-role and machine-user
modes also accept `@<role-bot>`. One parser handles all three spellings, and the docs show the
forms that work in every mode.

### Wake state

Which role saw which note or event is recorded in the relay, the same way in every mode. Emoji
reactions are still posted, but only as a display. In single mode, one identity can't post a
reaction per role.

### Status labels

Status is plain labels with one prefix. GitLab keeps `status::*`. GitHub uses `status:*`, and the
relay and `mr_set_status` remove the other status labels on every change. `kit:*` and
`human:question` follow the same rule. The relay creates the labels when a repo is enrolled
(`ensure-labels`).

### Checks and merging

- Reviewer and Tester publish their verdicts as checks named `agency/review` and `agency/test`:
  check runs on GitHub, commit statuses (or external status checks where available) on GitLab.
  Branch protection can require them.
- Merging uses each forge's own gates:
  - **GitHub:** the agent enables auto-merge once the change is approved, and the repo's ruleset
    and required checks decide.
  - **GitLab:** merge-when-pipeline-succeeds plus approval rules. On Free, which has no approval
    rules, the gate is the `status::deploy-approved` label, the required checks and
    merge-when-pipeline-succeeds.
- The status labels track progress. The merge decision belongs to the forge, so the repo owner's
  existing protections always hold.

### Webhooks

The relay's routes are `POST /hooks/github` and `POST /hooks/gitlab`. GitHub deliveries are
checked against `X-Hub-Signature-256` (HMAC). GitLab keeps its token header. Each adapter turns
payloads into one forge-neutral event model: change opened, closed, merged or labelled, note
added, check finished, push, installation changed. The rest of the relay and dispatch see only
those events. The ack still comes before dispatch.

Where events come from:

- GitHub App modes: the App's webhook.
- Machine-user mode and GitLab: repo or project webhooks that the relay creates and keeps in sync
  (`reconcile-project-hooks`).

### Enrolment

A repo is enrolled when its forge connection can see it and `.slopkit/config.ts` exists on the
default branch.

- **GitHub:** install the App on the repo.
- **GitLab:** add the identity to the project.

Without the config file the relay ignores the repo. Enrolment creates labels and webhooks. No CI
include or workflow is needed.

### Sync and scheduling

- The relay syncs `.slopkit/` specs and plans with issues and merge requests through the API. The
  relay-triggered `kit:sync-webhook` pipeline goes away.
- The relay runs a scheduler for the daily roles: Guardian, Janitor, Indexer, Steward and the
  Documenter sweep. It replaces the GitLab pipeline schedules and their `ensure-*-schedule` jobs.
  The schedule is part of the tenant and project settings.
- GitHub Actions (or GitLab CI) run only the project's own tests. Their results feed the merge
  gate through checks.
- `templates/gitlab-ci/agentic.yml` is retired once the relay does its work. Enrolled projects
  drop the include.

### Memory

There is one memory repo per tenant on the tenant's forge, with today's layout: `kit-memory` on
GitLab, `<org>/agency-memory` on GitHub. Tenant onboarding creates it with the installing person's
sign-in, so the App needs no Administration permission. A `doctor` check reports a missing repo
and prints the command that creates it. The `memory/gitlab-api.ts` code becomes a forge adapter
with two jobs: finding the repo, and building an authenticated clone URL. GitHub installation
tokens are refreshed every hour. `repo.ts` stays the same. Project wikis aren't used, because
GitHub wikis have no API, need a first page created by hand, and need a paid plan on private
repos.

### Agent vocabulary and tools

Tools are implemented once against neutral operations (`change.comment`, `change.merge`,
`change.setStatus`, …) and exposed with forge names: `mr_*` on GitLab, `pr_*` on GitHub. Prompts,
skills and `AGENTS.md` fragments get forge terms filled in at session start:

- merge request or pull request;
- `!12` or `#12`;
- `glab` or `gh`;
- pipeline or workflow run.

The relevant layers install `gh` as well as `glab`.

### Console

- Sign-in uses the tenant's forge: the GitHub App's user OAuth flow, or GitLab OAuth for each
  host. Each person's own forge token limits what they see, as it does today.
- A tenant with both a GitHub and a GitLab connection can link the two logins.
- Everything the console reads goes through the `Forge` interface. Changes are identified by
  `{connection, repo, number}`, replacing numeric `projectId` + `iid`.
- Links and references follow the forge. Round counting uses GitHub's timeline API where GitLab
  uses resource label events.

The console also gains what `gitlab-overlay/` has and it lacks, plus the actions its prototype
designs:

- **Status actions:** approve the design (draft → ready), request changes (a note, then
  ready-for-review → changes-requested), unblock (blocked → draft).
- **Panel:** the status and `kit` labels, and a view for issues.
- **Session links:** a link from each task to its Rig session log.
- **Designed but not built:** stop session, merge, diff view.

`gitlab-overlay/` then becomes optional for SlopKit's own GitLab.

### Package

`@slopkit/agency` is published to npmjs.org. Anything a project or self-hoster installs must not
need access to `gitlab.techtailors.net`.

## The `Forge` interface

This is a sketch. Planning fixes the exact shape.

- **Repos and changes:** get, list, create (draft), update description, list by label or source
  branch, merged since.
- **Notes:** list, create, react.
- **Labels:** ensure, set the one status, add, remove.
- **Branches and files:** create a branch, commit several files, read files, list the tree,
  compare.
- **Checks:** publish `agency/*`, read required checks and their state.
- **Merge:** enable auto-merge or merge-when-pipeline-succeeds, and read the merge state.
- **Webhooks:** verify, parse to neutral events, ensure repo hooks (where the mode needs them).
- **Identities:** the actor for a role, whether an author is one of ours, mention syntax.
- **Tokens:** a token provider per connection and role. It refreshes GitHub installation tokens
  and reads PATs from the `SecretStore`.

Scripts that call `/api/v4` directly move onto the interface. Admin-only GitLab work (creating
users) stays GitLab-specific, behind the identity provisioning for that mode.

## Order of work

Each step ships and is usable on its own.

1. **Forge interface.** Extract `Forge`. GitLab is its only adapter, with no behaviour change.
   Tools, relay, console and scripts move onto it.
2. **Tenants, secrets and identity modes on GitLab.** Forge connections, the OpenBao
   `SecretStore`, the runtime registry, the three identity modes, wake state in the relay, the
   relay scheduler and relay-side sync. Outside GitLab tenants can be onboarded from here.
3. **Console write actions.** Status actions, unblock, stop session, merge and diff, built against
   `Forge`.
4. **GitHub adapter.** Webhooks with HMAC, the three identity modes, labels, checks, auto-merge,
   the memory repo, forge-specific tool names and prompt terms, `gh` in the layers.
5. **Console for both forges.** GitHub sign-in, `{connection, repo, number}` identifiers, and the
   overlay's views moved into the console.
6. **Hosted.** Multi-tenant onboarding and isolation, and the npm publish under `@slopkit`.

## Testing

- Recorded webhook fixtures for each forge and event, and a mocked API for each adapter, in
  `vitest`.
- A `slopkit-e2e` org on github.com with one test App per identity mode. A nightly e2e job runs
  from Agency's own GitLab CI, alongside the existing `agency-e2e-*` GitLab projects.
- Step 1 must leave the existing GitLab integration and e2e suites green, with no changes to
  them.

## Open for planning

- The exact `Forge` interface, and how GitLab and GitHub numbers map to one change id in the
  relay's stores and session names.
- The schema for tenants and forge connections, and where it is stored (the relay already has
  `db.ts`).
- Whether an OpenBao instance is shared by self-hosters or the deployment ships one.
- What happens to running GitLab pipeline schedules when the relay scheduler takes over (a
  migration job that deletes them).
- Whether the GitHub App's requested permissions can be reduced further per identity mode.
- Rate limits: GitHub's limits per installation and per hour, against today's call volume per
  merge request.
