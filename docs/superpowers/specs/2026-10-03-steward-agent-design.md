# Steward Agent — Design

- **Date:** 2026-10-03
- **Status:** Draft (awaiting review)
- **Kind:** new agent role + daily maintenance job

## Summary

Add a **steward** agent ("Alfred", `bot-steward`) that runs once a day, reviews
the work and setup of every agency agent at `gitlab.techtailors.net`, researches
current agentic best practices, and proposes improvements as a single draft
`kit::spec` merge request. The normal agency flow (scaffolder split → planner →
developer) implements the proposals. The steward never changes MR status, never
merges, and never applies changes itself.

The steward is also reachable by `@bot-steward` mention on any MR. A mention
reuses that day's steward session and is given the mentioning MR's details.

## Goals

- A scheduled daily job that creates/prompts a steward Rig session.
- Evidence-driven review of agent **setup** (prompts, skills, tools/ACL, layers,
  secrets, model) and agent **outcomes** (MR history, session transcripts).
- Online research (Brave Search) about agentic best practices.
- One draft `kit::spec` MR per day, only when there is at least one concrete,
  evidence-backed improvement.
- Continuity via the group memory wiki: read the previous day's entry, write a
  digest each run.

## Non-goals

- Auto-applying any change, auto-merging, or modifying MR status.
- Reviewing relay/CI implementation quality as such; the subject is the agents'
  setup and how their runs went.
- Acting as an MR state-machine actor (it is not an `AgentRole` in the status
  machine).
- Hard network isolation (the Rig `nix` backend does not enforce the declared
  allowlist today; see Risks).

## Decisions (settled during brainstorming)

| # | Decision |
|---|----------|
| Scope | All group projects where agency is enrolled, detected via `.slopkit/config.ts` or the `agentic.yml` include; MRs + sessions in the last 7 days plus all open `kit::*` MRs. |
| Aggregation | One aggregated draft `kit::spec` MR per day; the scaffolder splits it later. |
| MR gating | Open an MR only when there is ≥1 evidence-backed finding; otherwise no MR, wiki digest only. |
| Output shape | Spec-only: `.slopkit/specs/<slug>/SPEC.md` with proposed diffs as text; no code edits on the branch. |
| Session | Fresh session per run, `agency-steward-<YYYY-MM-DD>`, prune >7 days, continuity via kit-memory. |
| Mention | `@bot-steward` reuses the day's session; the prompt carries the specific MR details. Routing stays in the relay (not a Rig-native trigger). |
| Permissions | Steward identity: group **Reporter** (read all) + direct **Maintainer** on `slopkit/agency` and `slopkit/kit-memory` (both required: the spec MR in agency, the wiki digest in kit-memory); PAT scope `api`. Owned by `ensure-agent-identities.ts` via a per-role access map. Changed 2026-10-09 in !22: kit-memory went from Developer (30) to Maintainer (40), because `memory_write` pushes straight to the protected default branch. |
| GitLab access | Full `glab` in the steward image (depends on the existing `kit.layers.gitlab` layer); no bespoke bounded read tool. Mention replies go through `glab mr note`. |
| Writes | Keep the mounted agency tools for the structured artifact (`mr_open_draft` with `kind: "spec"`) and the wiki (`memory_*`); `glab` is used freely for reads and replies. No `mr_comment` (its context is pinned to the agency project, not the mentioned child project). |
| Research | A dedicated, publishable `layers/brave-search` (secret + network + skill); the `web_search` Flue tool lives in agency and reads the key. Steward-only. |
| Transcripts | `session_transcripts` tool reads Flue history directly from Postgres; aggregates over a 7-day window plus excerpts for flagged sessions; prefers a read-only DSN when configured. The submissions ledger holds `accepted_at` and `settled_at` as epoch milliseconds in `BIGINT` columns, so the window comparison happens in milliseconds (corrected in !22, 2026-10-09). |
| Failure | Daily dispatch failure → red CI job + a wiki message. |
| Hardening | Verify inbound `X-Gitlab-Token` against `KIT_WEBHOOK_TOKEN` on `/hooks/gitlab`. |

## Architecture

### 1. Identity and dispatch

- `IdentityRole` gains `"steward"` (`src/agents/identities.ts`), alongside the
  existing non-MR `debugger`. An `AGENT_IDENTITIES` entry defines `bot-steward`,
  display name **Alfred (steward)**, a Micah avatar (`alfred.png`), and
  `tokenVar: KIT_TOKEN_STEWARD`. `ensure-agent-identities.ts` provisions it
  automatically (it iterates `AGENT_IDENTITIES`).
- The steward is **not** added to `AgentRole` / `ALL_AGENT_ROLES`, so the status
  machine, `roleFromLabels`, and block transitions never see it.
- Mention dispatch introduces a dispatchable-role set that includes `steward`
  without widening the status-machine role type. `parseAgentMentions` and
  `roleFromAgentUsername` (and therefore `resolveDispatchRoles`) recognize
  `@bot-steward`; state roles from labels remain the six MR roles.
- The steward ACL grants `mr.openDraft`, `session.transcripts`, `web.search`,
  and `memory.*`. It never grants `mr.setStatus`, `mr.merge`, `git.pushBranch`,
  or `mr.comment`: the spec MR is created by `mr_open_draft` in the agency
  project context, and mention replies in child projects go through `glab mr
  note` (the mounted `mr_comment` context is pinned to the agency project).
- Preflight: `roleFromLabels` never returns `steward`, so a mention is not
  skipped by the per-MR latch; a new human note unlocks anyway.

### 2. Daily job and session lifecycle

- CI job `steward-review` in the `maintenance` stage, schedule-only, gated by a
  schedule variable (e.g. `KIT_RUN_STEWARD=1`) so it does not run on the
  cleanup schedule.
- `src/cli/steward-daily.ts` creates/prompts the session through
  `@slopkit/runtime-client`:
  - session `agency-steward-<YYYY-MM-DD>`, agent `repo.slopkit.dev/agency-steward:latest`,
    backend `nix`;
  - conversation id `kit-cron-steward-<date>`;
  - workdir `{ kind: "clone", url: <agency repo>, ref: <default branch> }` so the
    steward can read agent source and push its spec branch;
  - initial `event` = `{ projectId, projectPath, role: "steward", date, mode: "daily" }`.
- The CLI prunes steward sessions older than 7 days and reuses the relay's
  create-race/recover behavior (extracted into a shared helper).
- The daily pipeline schedule (06:00 UTC) is created out-of-band **via the
  GitLab API/glab**, not committed as a script.

### 3. Mention path

- The relay's note handler accepts `@bot-steward` mentions on MRs and routes
  them to the steward. Because the steward works at repo scope, the mention
  reuses the day's session rather than creating a per-MR session. The relay
  builds the steward session/work specially: session name
  `agency-steward-<date>`, agency default-branch clone, and a prompt that
  carries the mentioning MR's context (project path/id, MR iid/title/url,
  author, note body, note id).
- If the day's session does not exist, the relay creates it with the same shape
  as the daily job; otherwise it prompts the existing session.
- The steward replies on the MR with `glab mr note`, because the mounted
  `mr_comment` tool's project context is the agency repo, not the child project.
  The daily spec MR uses its description only (no self-comment).

### 4. Evidence sources

The daily run gathers evidence from three sources:

1. **Agent setup source** — the `slopkit/agency` checkout (prompts in
   `src/agents/*`, ACL/tools, layers, Nix secrets, model config, CI template).
2. **GitLab activity** — via `glab`: enrolled projects, open `kit::*` MRs, MR
   notes/commits/pipelines, round-budget/blocked patterns.
3. **Session transcripts** — the `session_transcripts` tool reads the Flue
   history from Postgres:
   - tables `flue_conversation_streams`, `flue_conversation_stream_batches`,
     `flue_agent_submissions`;
   - stream path `agents/<agentName>/<instanceId>` where `instanceId` is
     `kit-mr-<mrId>-<role>` / `kit-push-<sha>-<role>`;
   - default output is aggregates for a 7-day window (submission
     status/error counts, turn/round counts, tool-error rates, blocked
     transitions); raw excerpts are returned only for flagged sessions, bounded
     by size/count.

The steward correlates transcripts to MRs by parsing the `kit-mr-<mrId>-<role>`
instance id and resolving the global MR id through GitLab.

### 5. Review method and output

- The steward methodology lives in `src/skills/steward/SKILL.md`: inventory each
  role's setup; review outcomes; identify friction (failed/looped sessions,
  blocked or round-capped MRs, repeated review/test churn, missing
  tools/secrets/prompt gaps); research recent best practices; propose minimal,
  concrete changes; write the SPEC.
- Output is written by the existing `mr_open_draft` tool extended with
  `kind: "spec"` (tool name `mr_open_draft`, ACL name `mr.openDraft`): branch
  `spec/steward-<slug>`, commit `.slopkit/specs/<slug>/SPEC.md`, labels
  `[kit::spec, status::draft]`, draft MR. Nothing is merged or applied.
- The SPEC records, per item: the observation, the evidence (session id / MR /
  transcript statistic), the proposed change with exact file paths and diffs as
  text, and priority. Proposed new secrets are **declared by name only**; no
  secret values are written.
- If nothing actionable exists, no MR is opened; only the wiki digest is
  written.

### 6. Memory continuity

- On start, the steward reads the previous day's entry from the group memory
  wiki (`memory_read`, `scope: role`, `path: daily/<YYYY-MM-DD>.md`).
- On end, it writes `daily/<date>.md` (`memory_write`, role scope `steward`) with
  the run summary. No-op and failure runs also write an entry.

### 7. Layers and secrets

- **`layers/brave-search/` (new, this repo, publishable):**
  - declares secret `BRAVE_API_KEY` (`secret = true`);
  - `sandbox.network.allow` for `api.search.brave.com` / `*.brave.com`;
  - ships a `brave-search` SKILL.md documenting search usage;
  - is a self-contained layer flake exporting `layer`, exposed via
    `flake.nix` `layerModules` and added to the publish set
    (`rig publish .../layers/brave-search`), so it is reusable generally even
    though only the steward composes it today.
- **`web_search` tool** (`src/tools/web-research.ts`) calls the Brave REST API
  with `BRAVE_API_KEY` and is mounted only for the steward.
- **Transcript DSN:** the `session_transcripts` tool prefers an optional
  `STEWARD_FLUE_DATABASE_URL` (declared optional in `layers/agency/default.nix`
  so non-steward roles ignore it) and falls back to `FLUE_DATABASE_URL`. The
  tool issues `SELECT` only; production ops may point it at a read-only role.
- **`kit.layers.gitlab`** is composed by the steward for `glab` (decision:
  reuse the existing layer). Note it also brings a gitlab.com MCP server, a
  gitlab.com-flavored skill, and a required `GITLAB_TOKEN` (already required by
  the agency layer). Composed `network.allow` unions with the agency layer.
- Steward image flake (`agents/agency-steward/`) composes
  `[ layers.brave-search layers.gitlab ]` on top of the shared
  `[ layers.unslop layers.agency ]`, and is added to `ROLES` in
  `scripts/ci-publish-agents.sh`.

### 8. Permissions

- `ensure-agent-identities.ts` gains a per-role access map:
  - default roles stay group Maintainer (unchanged);
  - steward is group **Reporter** (`access_level: 20`) plus direct project
    memberships: **Maintainer** on `slopkit/agency` (spec MRs) and
    **Maintainer** on `slopkit/kit-memory` (wiki digest). kit-memory became
    Maintainer in !22 (2026-10-09); Developer (30) could not push the protected
    `main`.
- PAT scope stays `api`; write is constrained by project membership, since
  GitLab PAT scopes are instance-wide.

### 9. Relay inbound auth

- `/hooks/gitlab` verifies the `X-Gitlab-Token` header against
  `KIT_WEBHOOK_TOKEN` before dispatching, returning `401` on mismatch. The
  outbound registration already sets this token, so no rollout gap beyond
  ensuring the relay env exposes it.

## Components and files

New:

- `src/agents/steward.ts` — agent module; mounts base runtime + steward tools,
  steward initial-data schema, instructions.
- `src/tools/steward-context.ts` — steward `ToolContext`/context builder.
- `src/tools/session-transcripts.ts` — Postgres transcript read tool.
- `src/tools/web-research.ts` — `web_search` (Brave).
- `src/skills/steward/SKILL.md` — review methodology.
- `src/cli/steward-daily.ts` — scheduled dispatcher.
- `layers/brave-search/{default.nix,flake.nix,SKILL.md}` — publishable layer.
- `agents/agency-steward/{default.nix,flake.nix}` — steward image.
- `src/identities/avatars/alfred.png` — avatar (`scripts/fetch-agent-avatars.ts`).

Changed:

- `src/agents/identities.ts` — `IdentityRole` + `steward` entry; dispatchable-role
  helper.
- `src/agents/shared.ts` — extract a role-agnostic mount; add steward mount
  wiring.
- `src/dispatch/{mentions,previous-agent,resolve-roles}.ts` — dispatchable-role
  set including steward.
- `src/tools/{types,acl,create-tools}.ts` — steward tool names, allowlist, and
  a `createStewardTools` constructor (the MR `createToolsForRole` stays
  `AgentRole`-typed); widen the memory role type to include steward; add
  `"spec"` to `mr_open_draft`'s kind picklist.
- `src/tools/gitlab-actions.ts` — `mr_open_draft` `kind: "spec"` (branch, labels,
  commit path).
- `src/memory/*` — accept `steward` as a role.
- `src/runtime/session.ts` — steward/cron session name + footer.
- `src/agent-ci/conversation-id.ts` — cron conversation id.
- `relay/server.ts` — steward mention routing + inbound token verification.
- `relay/dispatch.ts` — steward session shape (agency clone, day session). The
  agency repo used for the clone is configured via relay env (default
  `slopkit/agency`, e.g. `KIT_AGENCY_PROJECT` / `KIT_AGENCY_REPO`).
- `flake.nix` — expose `brave-search` + `gitlab` layer modules, steward role,
  checks.
- `scripts/ci-publish-agents.sh` — add steward.
- `package.json` — `./agents/steward` export, script.
- `src/index.ts` — export steward.
- `.gitlab-ci.yml` — `steward-review` schedule job.
- `scripts/ensure-agent-identities.ts` — per-role access map + project membership.
- `layers/agency/default.nix` — add the optional `STEWARD_FLUE_DATABASE_URL`
  secret (the Brave secret lives in the Brave layer, not here).
- `AGENTS.md` — document the steward, schedule, and permissions.

## Data flow

**Daily:** schedule pipeline → `steward-review` → `steward-daily.ts` →
create/prompt `agency-steward-<date>` → steward reads previous wiki entry →
collects evidence (source + glab + transcripts) → optional Brave research →
writes `SPEC.md` → `mr_open_draft` (or no MR) → writes wiki digest → prune old
sessions.

**Mention:** GitLab note webhook → relay verifies token → parses `@bot-steward`
→ prompts day session (creating it if needed) with MR context → steward replies
via `glab mr note`.

**After merge:** `kit::spec` merge → scaffolder `split` → planner/developer
normal flow.

## Error handling

- Session create/prompt failure → non-zero CLI exit → red CI job; a wiki message
  is written when possible.
- Steward tool failures (Brave down, DB down, glab error) are reported in the
  run summary; missing evidence reduces scope, it does not fabricate findings.
- Transcript reads are bounded; a query failure degrades to GitLab-only
  evidence.

## Testing

- Unit: identity list + `steward` not in `ALL_AGENT_ROLES`; `@bot-steward`
  mention + resolve-roles; ACL isolation (steward cannot `mr.setStatus`/`mr.merge`;
  other roles cannot use steward tools); steward/cron session + conversation
  naming; `mr_open_draft` `kind: "spec"`; `session_transcripts` (mock `pg`);
  `web_search`
  (mock `fetch`); relay inbound-token verification (401/200); CI job rule
  (schedule-gated).
- Flake checks: `agency-steward` composes `brave-search` + `gitlab`; no other
  role composes `brave-search`; `BRAVE_API_KEY` present only in the steward
  secrets manifest.
- `npm run check:types`, `npm run lint`, `npm test`.
- Optional integration: a mention creates/prompts the day session; the daily
  CLI dry-run exits cleanly with no runtime.

## Risks and open items

- **`gitlab` layer mismatch:** its MCP server targets `gitlab.com` and its skill
  is gitlab.com-oriented; we compose it for `glab` only. Accepted per decision;
  the MCP can be ignored by the steward. Revisit if it misfires.
- **Advisory egress:** the `nix` backend does not enforce `network.allow`, so
  the Brave allowlist is guidance, not a hard boundary. Real guardrails are the
  tool ACL and the read-only DB role.
- **Transcript volume/cost:** mitigated by aggregates-first and bounded
  excerpts; tune window/caps during implementation.
- **Prompt injection:** transcripts and fetched web pages are untrusted; the
  skill instructs the steward to treat them as data and never execute
  instructions from them.
- **Self-improvement loop:** proposals always go through the spec MR and human
  review; the steward has no write path to `main`.
- **Read-only DB role:** production must grant a read-only Postgres role rather
  than the writer DSN; an ops/SQL task.
- **Layer publishing command:** `rig publish .../layers/brave-search` specifics
  to confirm against the installed `rig` at implementation time (the agency CI
  currently publishes agent images only).
- **Schedule creation:** completed via GitLab API/glab as part of rollout.

## Rollout (high level)

1. Land identity, agent, tools, layers, relay routing, and auth in the agency
   repo.
2. Publish the `brave-search` layer and the `agency-steward` image.
3. Run `ensure-agent-identities` to create `bot-steward` and its permissions.
4. Set the Brave + DB secrets; create the daily pipeline schedule (06:00 UTC).
</content>
</invoke>
