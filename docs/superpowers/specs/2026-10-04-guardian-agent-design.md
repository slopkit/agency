# Guardian Agent — Design

- **Date:** 2026-10-04
- **Status:** Draft (awaiting review)
- **Kind:** new agent role + per-project daily job + protector fix lifecycle

## Summary

Add a **guardian** agent ("House", `kit-guardian`) that runs once a day per
enrolled project and drives down the project's **protector "expected" backlog**.
Protector stores suppressed violations in a data-only Nix file
(`.protector/expect.nix`, falling back to `protector.expect.nix`); these are
code-quality findings that are allowed to not block merges, i.e. acknowledged
tech debt. The guardian samples that list, ranks the entries by guessed
consequence (security-relevant first), and turns the most impactful 1–5 into a
single draft `kit::spec` MR — which it then **merges itself** (no human).

The normal agency flow implements the spec (scaffolder split → planner →
developer). Because the guardian owns the outcome, it is also the final merge
authority for its fixes: at `status::deploy-approved` a `kit::protector` MR is
routed to the guardian (not the developer), which verifies the fix actually
resolves the violation and only then merges — requesting changes if it does not.

The guardian never writes implementation code. It writes specs and it
verifies/merges fixes.

## Goals

- A scheduled per-project job (`kit:guardian-review`) that creates/prompts a
  guardian Rig session (`agency-<projectId>-<date>-guardian`).
- Read each enrolled project's `.protector/expect.nix` and turn the most
  impactful suppressed violations into a draft `kit::spec` MR (marker
  `kit::protector`).
- The guardian merges its own spec MR (pipeline green, no human).
- Downstream, the guardian is the final merge gate for `kit::protector` fixes:
  verify (fix resolved + reviews/tests green) → merge, else requests-changes.
- Fixes are refactors / code improvements only; they must not change user
  experience, and silencing a violation (keeping the expect entry) is out of
  scope — the fix must delete the entry.

## Non-goals

- Implementing the fixes (the scaffolder/planner/developer flow does that).
- Reviewing non-protector issues, human-filed issues, or protector "unexpected"
  (new, unwaived) violations — the subject is the **expected** backlog only.
- Research (Brave) or transcript inspection — those are steward concerns.
- `@kit-guardian` mention routing — daily-only, no interactive mention path.
- Any change that alters user-visible behavior.

## Decisions (settled during brainstorming)

| # | Decision |
|---|----------|
| Scope | Every enrolled agency project that also runs protector — i.e. has a `.protector/expect.nix`. Skip projects without one. |
| Role type | **`AgentRole`** (7th), not a steward-style `KitRole`: it merges and requests-changes through the status machine, which is `AgentRole`-typed. |
| Identity | `kit-guardian`, display **House (guardian)**, Micah avatar `house.png`, `tokenVar: KIT_TOKEN_GUARDIAN`. |
| Ranking | Sample the expected list; guess consequence severity (typo = minor, missing types = medium, race/memory = high); security-relevant findings first; best-practices rubric, extensible for future security scanners. |
| Volume | 1–5 issues per project per day, scaled to backlog size. One spec MR per project per day. |
| Spec MR | Draft `kit::spec` + `kit::protector`; SPEC.md lists each fix (refactor-only, no UX change, "testers check for regressions", acceptance = fix code + delete expect entry). |
| Spec merge | The guardian merges its own spec (pipeline green, no human). |
| Downstream merge | At `deploy-approved`, `kit::protector` routes to guardian (not developer); guardian verifies + merges, or `deploy-approved → changes-requested`. |
| Verify | Read the MR's `protector check` CI job result first; only on failure/absence run `protector` itself (binary shipped in the guardian image). Merge requires: expect entry removed, no new `unexpected` violations, reviews+tests green. |
| Daily dispatch | `kit:guardian-review` job in `agentic.yml` (`rules: if $CI_PIPELINE_SOURCE == "schedule"`); `kit:ensure-guardian-schedule` creates the per-project cron. |
| Permissions | Guardian = group **Maintainer** (default), granted Maintainer on each enrolled project by the existing `kit:ensure-agent-members` (it is an `AgentRole`). No special access map. |

## Architecture

### 1. Identity and role model

- `AgentRole` gains `"guardian"` (`src/gitlab/labels.ts`), so
  `ALL_AGENT_ROLES` (and therefore `ALL_KIT_ROLES`, `RUNTIME_AGENT_ROLES`, the
  status-machine block edges, and `scripts/ci-publish-agents.sh`) include it
  with no special-casing. `src/roles.ts` is unchanged.
- `AGENT_IDENTITIES` gains a `guardian` entry (`House`, `kit-guardian`,
  `house.png`). `ensure-agent-identities.ts` provisions it automatically;
  `ensure-agent-members.ts` grants it Maintainer on the current project because
  `isAgentRole("guardian")` is true.
- `KIT` gains `protector = "kit::protector"` — the marker carried from the
  guardian's spec through its split tasks.

### 2. Status machine and dispatch

- `STATUS_TRANSITIONS` gains one guardian edge:
  `deploy-approved → changes-requested` (roles `["guardian"]`, side effect
  `gitlab_request_changes`). The guardian does **not** transition into
  `deploy-approved` — the tester still does (original flow preserved).
- `roleFromLabels` gains two rules, ordered before the generic ones:
  - `kit::spec` + `kit::protector` → `null` (the guardian self-manages its spec;
    no scaffolder refine).
  - `status::deploy-approved` + `kit::protector` → `"guardian"` (guardian
    merges, not the developer).
- `mr_merge` gains a guardian **spec-merge** branch: `role === "guardian"` +
  `kit::spec` + pipeline green → undraft + merge (the existing `deploy-approved`
  path already covers the final-fix merge; the guardian needs `mr.merge` in its
  ACL).

### 3. Daily job and session lifecycle

- `agentic.yml` gains `kit:guardian-review` (schedule-only) running
  `src/cli/guardian-daily.ts`, which dispatches
  `agency-<projectId>-<date>-guardian` via `@slopkit/runtime-client`:
  - agent `repo.slopkit.dev/agency-guardian:latest`, backend `nix`;
  - conversation id `kit-cron-guardian-<projectId>-<date>`;
  - workdir `{ kind: "clone", url: <this project>, ref: <default branch> }` so
    the guardian reads `.protector/expect.nix` and pushes its spec branch;
  - event `{ projectId, projectPath, role: "guardian", date, mode: "daily" }`.
- The CLI prunes guardian sessions older than 7 days.
- `kit:ensure-guardian-schedule` (manual, default branch) runs
  `scripts/ensure-guardian-schedule.ts`, which creates a daily pipeline schedule
  (`cron "0 6 * * *"`, ref default branch) on the current project via the GitLab
  API. The cron itself is a project API resource, not YAML.

### 4. Ranking and spec output

- The guardian methodology lives in `src/skills/guardian/SKILL.md`: read
  `.protector/expect.nix`; sample the entries; classify each by guessed
  consequence (minor/medium/high) and security relevance; pick 1–5 (security +
  high first); write the SPEC.
- Output via `mr_open_draft` `kind: "spec"` (already supports spec), branch
  `spec/guardian-<slug>`, commit `.slopkit/specs/<slug>/SPEC.md`, labels
  `[kit::spec, kit::protector, status::draft]`, draft MR. The tool's spec
  description is generalized to name the opening role (guardian), not hardcoded
  "steward".
- Each SPEC item records: the expect entry (policy, subject, line), the guessed
  consequence and why, the proposed refactor (exact files), and the acceptance
  test (violation gone, expect entry deleted, no UX change).

### 5. Verification and merge

- At `deploy-approved` the guardian (dispatched via the `kit::protector` rule):
  1. reads the MR's `protector check` CI job result (via `glab` or the GitLab
     client) — first choice;
  2. on failure/absence, runs `protector check` itself (binary shipped in the
     image; see §7) — fallback;
  3. merges only if the expect entry is removed, no new `unexpected` violations,
     and the MR is reviews+tests green; otherwise
     `mr_set_status` `deploy-approved → changes-requested` with a comment.

### 6. Layers and secrets

- **`layers/protector/` (new, this repo):** ships the `protector` binary
  (pinned from `slopkit/protector`) and a `protector` SKILL.md documenting the
  commands (`protector check --dir <project> --map <sources.json> --gate ci`,
  reading `expect.nix`). Guardian-only today; publishable if a second consumer
  appears. No secrets.
- The guardian does **not** compose `brave-search` or `gitlab` layers (no
  research, no cross-project glab reads — it is per-project).

### 7. Permissions

- No `accessForRole` change: the guardian uses the default group Maintainer
  (`access_level: 40`) and gets Maintainer on each enrolled project via the
  existing `ensure-agent-members` job. PAT scope stays `api`.

## Components and files

New:

- `src/agents/guardian.ts` — agent module; mounts base runtime + guardian tools,
  initial-data schema, instructions.
- `src/skills/guardian/SKILL.md` — ranking rubric + verify procedure.
- `src/cli/guardian-daily.ts` — scheduled per-project dispatcher.
- `layers/protector/{default.nix,flake.nix,SKILL.md}` — protector binary + skill.
- `agents/agency-guardian/{default.nix,flake.nix}` — guardian image.
- `scripts/ensure-guardian-schedule.ts` — create the per-project cron.
- `src/identities/avatars/house.png` — avatar (`scripts/fetch-agent-avatars.ts`).

Changed:

- `src/gitlab/labels.ts` — `AgentRole` + `ALL_AGENT_ROLES` gain `guardian`;
  `KIT` gains `protector`.
- `src/agents/identities.ts` — guardian identity + `RUNTIME_AGENT_ROLES`.
- `src/gitlab/status-machine.ts` — guardian `deploy-approved → changes-requested`.
- `src/agents/identities.ts` `roleFromLabels` — `kit::protector` routing.
- `src/tools/acl.ts` — guardian allowlist.
- `src/tools/gitlab-actions.ts` — `mr_merge` guardian spec branch; `mr_open_draft`
  spec description by role.
- `src/runtime/session.ts` — guardian session name/prefix.
- `src/agent-ci/conversation-id.ts` — guardian cron conversation id.
- `templates/gitlab-ci/agentic.yml` — `kit:guardian-review` + ensure job.
- `flake.nix` — expose the `protector` layer, guardian role, checks.
- `scripts/ci-publish-agents.sh` — add guardian.
- `package.json` — `./agents/guardian` export, `guardian:daily` script.
- `src/index.ts` — export guardian.
- `AGENTS.md` — document the guardian, schedule, and permissions.

## Data flow

**Daily:** per-project schedule → `kit:guardian-review` → `guardian-daily.ts` →
create/prompt `agency-<projectId>-<date>-guardian` → guardian reads
`.protector/expect.nix` → ranks → writes `.slopkit/specs/<slug>/SPEC.md` →
`mr_open_draft` (`kit::spec` + `kit::protector`) → `mr_merge` (spec branch) →
prune old sessions.

**Downstream:** spec merge → scaffolder `split` → tasks inherit `kit::protector`
→ planner → developer → reviewer → tester `deploy-approved` →
`roleFromLabels` routes to guardian → guardian verifies → merge or
`deploy-approved → changes-requested`.

## Error handling

- Session create/prompt failure → non-zero CLI exit → red CI job.
- No `.protector/expect.nix` → guardian opens nothing and exits cleanly.
- `protector check` unavailable (no binary, no CI job) → guardian does not
  merge; it comments and leaves the MR at `deploy-approved` for a human.
- Verification failures degrade to requesting changes, never to an unverified
  merge.

## Testing

- Unit: `guardian` in `ALL_AGENT_ROLES` and not the steward; identity + avatar;
  `KIT.protector` constant; status-machine `deploy-approved → changes-requested`
  for guardian only; `roleFromLabels` routes `deploy-approved`+`kit::protector`
  → guardian and `kit::spec`+`kit::protector` → null; ACL (guardian can
  `mr.merge`/`mr.setStatus`/`mr.openDraft`/`mr.comment`, cannot `web.search` or
  `session.transcripts`); `mr_merge` guardian spec branch; guardian session +
  conversation naming; guardian-daily create/prompt/prune; CI template job
  rule; ensure-schedule payload.
- Flake checks: `agency-guardian` composes `protector`; no other role does.
- `npm run check:types`, `npm run lint`, `npm test`.

## Risks and open items

- **Scaffolder refine race:** a `kit::spec` + `kit::protector` MR is guarded to
  `null` in `roleFromLabels`, but the guardian still merges it in the same run;
  the merge webhook then fires the scaffolder `split` (correct).
- **Binary provisioning:** the exact `slopkit/protector` flake output path is
  confirmed at rollout (the protector repo publishes a static musl binary; the
  layer pins `slopkit/protector?ref=main`).
- **"Security" is inferred**, not a first-class field; the rubric is a guess and
  must be revisited once dedicated security scanners ship.
- **Self-merge loop:** the guardian merges specs and fixes it verifies; the
  verification (CI result + protector re-run) is the guardrail. A bad guess in
  ranking is bounded by the 5-issue cap and the reviewer/tester stages.

## Rollout (high level)

1. Land role model, identity, status machine, dispatch, ACL, tools, agent
   module, skill, protector layer, image, daily CLI, template job, and ensure
   script in the agency repo.
2. Publish the `agency-guardian` image (and the `protector` layer if published).
3. Run `kit:ensure-agent-identities` then `kit:ensure-agent-members` on each
   enrolled project to create `kit-guardian` and grant write.
4. Run `kit:ensure-guardian-schedule` on each enrolled project to create the
   daily cron.
