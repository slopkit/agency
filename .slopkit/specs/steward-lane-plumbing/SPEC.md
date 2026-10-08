# Steward review 2026-10-08: unstrand agent-opened MRs, repair the wiki env, fix the steward's evidence query

Daily steward review of 2026-10-08. Window reviewed: 2026-10-01 → 2026-10-08 plus every
open `kit::*` MR in the `slopkit` group. Findings below are ordered by impact.

Resolved since the 2026-10-04 review (no action needed):

- The daily dispatch is fixed. `278eddd` (`fix(agency): repair daily dispatch…`, 2026-10-08)
  sends `work.context` instead of `work.event`, so the steward and guardian sessions accept
  their prompt. The 02:03/06:03 maintenance pipelines were red on 2026-10-06, -07 and -08
  (`steward-review`, `cleanup-projects`, `kit:guardian-review` all `stuck_or_timeout_failure`);
  the 08:09 pipelines after the push are green.
- `web_search` works in the steward session (`BRAVE_API_KEY` reaches the session now).

## Item 1 — agent-opened MRs never dispatch, so the planner/reviewer lanes stay empty

**Observation.** The relay handles `note` and `merge_request update` (label change) events, and
treats `merge_request open` as a no-op for everything except `kit::protector`
(`relay/server.ts`, the `action === "open"` branch: "Non-protector MRs stay human-driven").
An MR created *by an agent* arrives already labelled and produces no label-change event, so no
role is ever woken. That contradicts the documented flow: "Staged split on merge: `kit::spec`
merge → scaffolder `split` … then planners/developers on the task MRs", and the documenter's
own instruction "merge `kit::docs` only from `status::approved`".

**Evidence.**

- Open `kit::docs` MRs with zero agent notes and no pipeline: `slopkit/agency!6`–`!10`,
  `slopkit/rig!21`–`!23`, `slopkit/protector!6`, `!8`, `slopkit/cram!6`,
  `slopkit/dev-agency/test-muu7gu79-3q5rj4!3` — 12 MRs, oldest 2026-10-04, every one
  `user_notes_count: 0`, `head_pipeline: null`. `roleFromLabels` maps
  `kit::docs,status::ready-for-review` to `reviewer` (`src/agents/identities.ts:258`), so a
  dispatch would have worked; nothing ever asked.
- Five agent-created drafts untouched for 19 days: `slopkit/analytics!3`, `slopkit/ui!1`,
  `slopkit/roast!1`, `slopkit/push!1`, `slopkit/rig-analytics!1` (all `kit::epic`/`kit::task` +
  `status::draft`, last updated 2026-09-19). The planner should have deepened them.
- Fresh test projects show the same shape: `test-muy0jlpz-pz3zee!2` (`kit::task,status::draft`,
  since 2026-10-07), `test-mutv3kiw-boih2j!1` (`kit::spec,status::draft`, since 2026-10-04).
- The integration test works around it by hand: `tests/workflow.integration.ts` comment
  "kicking label dispatch (relay ignores MR open)" and its `kickKitStatusDispatch()` calls after
  the spec MR, the split MR and each task MR.

**Proposed change.** In `relay/server.ts`, extend the `open` branch: dispatch when the actor is
an agent (`isKitAgentUsername(user?.username)`, already exported from `src/agents/identities.ts`)
and `resolveDispatchRoles({ labels })` is non-empty. Human-created MRs keep today's gate.

```ts
    if (action === "open") {
      // Agent-created work items arrive labelled, so no label-change event follows.
      // Self-advance only for those; human-created MRs stay human-driven.
      const actor = (event.user as { username?: string } | undefined)?.username;
      if (!isKitAgentUsername(actor)) return null;
      if (!ctx.dispatchDeps) return missingRuntime();
      const roles = resolveDispatchRoles({ labels });
      if (roles.length === 0) return { dispatched: 0 };
      for (const role of roles) {
        await run({ projectId: ctx.projectId, mrIid, mrId, role, mode: "agent",
          message: `MR !${mrIid} opened by ${actor}`, reason: "mr_opened" });
      }
    }
```

The existing preflight latch (`src/agent-ci/preflight.ts`) already suppresses a second run when
the same role posted the latest `kit-*` note, so the integration test's explicit kicks become
redundant rather than harmful; drop the two "relay ignores MR open" comments and keep one test
that asserts the kick path still works. Add a `relay/server.test.ts` case: `open` by `kit-scaffolder`
on `kit::task,status::draft` dispatches the planner; `open` by a human on the same labels does not.

**Priority:** P1. This is the main reason agent work stalls after the first hop.

## Item 2 — the daily steward and guardian sessions cannot use the group memory wiki

**Observation.** This run's `memory_list` and `memory_read` both fail with
"No GitLab token or memory group configured … (need GITLAB_GROUP_ACCESS_TOKEN or GITLAB_TOKEN,
and CI_PROJECT_NAMESPACE or KIT_MEMORY_GROUP)". The session process env has no
`CI_PROJECT_PATH`, no `CI_PROJECT_NAMESPACE` and no `KIT_MEMORY_GROUP`, even though the trigger
context carries `projectPath: slopkit/agency` (`/home/agent/context.json`). It also has
`GITLAB_HOST=gitlab.com` and `CI_API_V4_URL=https://gitlab.com/api/v4`, so anything that resolves
the forge from those two variables targets gitlab.com, not this instance. `memoryConfigFromEnv()`
needs both a group and a host (`src/memory/gitlab-api.ts:29-48`), so it returns `null`.

The daily lanes are the only dispatchers that create sessions through `RuntimeClient.create`
(`src/cli/steward-daily.ts`, `src/cli/guardian-daily.ts`) instead of the runtime trigger route.
`stewardCreateEnv()` forwards only `BRAVE_API_KEY` and `GITLAB_TOKEN`, `guardianCreateEnv()` only
the PAT, and `relay/dispatch.ts:roleSessionEnv()` only `GITLAB_TOKEN` — none forward the wiki
group. The layer's `contextEnv` mapping (`layers/agency/default.nix`) is not visible in that
process env either. Separately, the steward agent composes `layers.gitlab` *after*
`layers.agency` (`agents/agency-steward/default.nix`), so the kit gitlab layer's
`GITLAB_HOST` default (`gitlab.com`) beats the agency layer's `gitlab.techtailors.net`.

**Evidence.**

- This run: `memory_list` → the error above; session env dump
  (`/proc/<flue pid>/environ`): `GITLAB_HOST=gitlab.com`, `CI_API_V4_URL=https://gitlab.com/api/v4`,
  no `CI_PROJECT_*`, no `KIT_MEMORY_GROUP`.
- The same resolution takes out the mounted tools. `mr_open_draft` failed with
  `401 Unauthorized` (create branch) in this session: `toolContextFromEnv()`
  (`src/agents/shared.ts:192`) reads `apiUrl` from `CI_API_V4_URL` first, so the tool posted to
  gitlab.com. The same PAT returns `401` against `https://gitlab.com/api/v4/user` and `200`
  against `https://gitlab.techtailors.net/api/v4/user`. This MR therefore went up through the
  API rather than the mounted tool — the steward lane's one write path is currently broken.
- `slopkit/kit-memory` git log: the last tool-written page is
  `memory: update roles/documenter/doc-drift/cram-repo.md` at 2026-10-05T15:25Z. Nothing since.
- `roles/steward/daily/` has only `2026-10-04.md`; there is no entry for 2026-10-05, -06 or -07
  (the dispatch bug), and today's entry cannot be written with the tool.
- `roles/steward/timeline.md`, `roles/guardian/timeline.md` and `roles/documenter/timeline.md`
  are still the bare `# Timeline` stub, so the automatic per-run timeline never lands for the
  roles that run mostly on this path.

**Proposed change.** Four edits, then tests.

1. `src/agents/shared.ts` `toolContextFromEnv()` and `src/memory/gitlab-api.ts`
   `memoryConfigFromEnv()` — let the agency-owned `GITLAB_HOST` win over an inherited
   `CI_API_V4_URL` (in CI both name the same instance, so the swap is safe):

```ts
  const apiUrl = process.env.GITLAB_HOST
    ? `https://${process.env.GITLAB_HOST}/api/v4`
    : (process.env.CI_API_V4_URL || "https://gitlab.techtailors.net/api/v4");
```

2. `src/runtime/steward-env.ts` and `src/runtime/guardian-env.ts` — forward the wiki group and
   the forge host next to the existing PAT forwarding:

```ts
  const group = (env.KIT_MEMORY_GROUP || env.CI_PROJECT_NAMESPACE || "").trim();
  if (group) out.KIT_MEMORY_GROUP = group;
  const host = (env.GITLAB_HOST || "").trim();
  if (host) {
    out.GITLAB_HOST = host;
    out.CI_API_V4_URL = `https://${host}/api/v4`;
  }
```

   Set `KIT_MEMORY_GROUP: slopkit` with the other variables in the `steward-review` job
   (`.gitlab-ci.yml`) and in `kit:guardian-review` (`templates/gitlab-ci/agentic.yml`).
3. `layers/agency/default.nix` — `KIT_MEMORY_GROUP = { description = "Group path for the
   kit-memory wiki"; required = false; default = "slopkit"; };` (same shape as the existing
   `GITLAB_HOST` default; no `secret = true`).
4. `agents/agency-steward/default.nix` — `agent.compose = [ layers.gitlab layers.brave-search ];`
   so the agency layer's forge host wins over the kit gitlab layer's `gitlab.com` default, and add
   the same two keys to `roleSessionEnv()` in `relay/dispatch.ts` so trigger-path sessions stop
   depending on `contextEnv`.
5. Tests: new `src/runtime/steward-env.test.ts` (there is none today), a case in
   `guardian-env.test.ts` for the forwarded keys, a `memoryConfigFromEnv` case for the forwarded
   group, and a `toolContextFromEnv` case asserting a session env of
   `{GITLAB_HOST: "gitlab.techtailors.net", CI_API_V4_URL: "https://gitlab.com/api/v4"}` resolves
   to the self-hosted API URL.

**Priority:** P1 — and the first bullet is what let this run deliver anything at all.

## Item 3 — `session_transcripts` still cannot read the Flue database

**Observation.** `session_transcripts` returns
`operator does not exist: bigint >= timestamp with time zone`. `SUBMISSIONS_SQL` in
`src/tools/session-transcripts.ts` compares the submissions ledger to a timestamp:
`coalesce(settled_at, accepted_at) >= now() - ($1 || ' days')::interval`. In the installed Flue
schema both columns are `BIGINT` (epoch milliseconds) — see `@flue/postgres`
`ensureTables()`: `accepted_at BIGINT NOT NULL`, `settled_at BIGINT`. The row also carries the
epoch milliseconds into JS, where `new Date(String(row.last_at))` yields an invalid date and the
sort key becomes `NaN`.

**Evidence.**

- This run: the query error above, so the steward reviews with no per-session evidence.
- Yesterday's entry (`roles/steward/daily/2026-10-04.md`) reports the same error and says it
  "could not read any other agent's session history". This is the second consecutive report.
- `src/tools/session-transcripts.test.ts` fakes `last_at` as ISO strings
  (`"2026-10-02T00:00:00.000Z"`), so the unit tests pass while the production SQL cannot run.
- The 2026-10-04 spec MR that proposed this (`!5`) was closed on 2026-10-04T11:16Z with no note,
  so nothing has changed.

**Proposed change.**

- Compare in milliseconds and convert the epoch once:

```sql
  WHERE coalesce(settled_at, accepted_at) >= (extract(epoch from now()) * 1000)::bigint
                                            - $1::bigint * 86400000
```

- In `collectTranscriptSummary`: `const at = row.last_at == null ? 0 : Number(row.last_at);`
  (drop the `new Date(...)` wrap; the value is epoch ms).
- Tests: one case with `last_at: 1759118400000` asserting session order and window selection,
  and one assertion that `SUBMISSIONS_SQL` no longer contains `now() - (`.

**Priority:** P1 — cheap, and it is the steward's only source of per-run evidence.

## Item 4 — a failed dispatch is invisible, so red integration runs carry no cause

**Observation.** `test-integration-main` failed on four of the last six `main` push pipelines,
each with a 900 000 ms wait and no stated cause. The relay comments on a failed dispatch only in
the merge → documenter branch (`relay/server.ts` `postMrNote`); every other failure is a console
line in a pod whose event ring clears on restart — `/api/state` at 2026-10-08T08:2xZ held a single
event, from 08:16.

**Evidence.**

- 2026-10-07: `Error: scaffolder split MR timed out after 900000ms` (job 71054, pipeline 14979)
  and again in pipeline 14945; `Error: tester resolution on !2 timed out after 900000ms`
  (pipeline 15037). `test-integration-main=success` on 2026-10-05T11:53 and 2026-10-07T14:38, so
  the wait itself works.
- `slopkit/agency!4` has sat at `kit::epic,status::ready` since 2026-09-22 with an automatic merge
  waiting on `ci_must_pass`, because MR pipeline 13998 failed (`publish-agents`, `test-integration`
  `script_failure`). `status::ready` on an epic maps to no role, so no lane can move it.

**Proposed change.** Make the failure self-reporting; do not guess at the stall yet.

1. In `relay/dispatch.ts`, post one MR note when a dispatch cannot be delivered (the `triggerWork`
   throw path and the `recoverIfCreateFails` timeout), reusing the `postMrNote` dependency that
   the documenter path already uses: `Dispatch to <role> failed: <message>`.
2. In `src/integration/workflow-wait.ts`, before throwing on a deadline, `GET
   ${relayUrl}/api/state` (the relay serves it publicly: `commit`, `sessions`, `events`, `logs`)
   and print the events for this project/MR. Derive `relayUrl` from the `KIT_WEBHOOK_URL` the
   test already resolves (`tests/workflow.integration.ts` `kitWebhookUrl()`).

**Priority:** P2. It does not fix the stall, but the next red run will say why.

## Also noted, no change proposed

- `slopkit/agency!4` is a human decision: it carries an auto-merge the human enabled on
  2026-09-22, and its MR pipeline has been red since. Worth a human look, not a spec.
- `kit::spec` MR !5 was closed 28 minutes after it opened, without a comment. The steward cannot
  tell whether the findings were rejected or the timing was wrong; a one-line reason on the next
  close would help more than any code change here.
- The 02:03 and 06:03 maintenance pipelines still ran the three daily jobs to
  `stuck_or_timeout_failure` before `278eddd`; that looks like the runner-tag move (discworld →
  agentix `k8s`) landing in the same push, and is green since.

## Sources

- Anthropic, "How we built our multi-agent research system" —
  https://www.anthropic.com/engineering/multi-agent-research-system — subagents get a bounded,
  self-contained handoff and a fresh context; the orchestrator owns every routing decision. Basis
  for Item 1: the lane handoff belongs in the relay, not in a human's label click.
- HumanLayer, "12 Factor Agents" — https://www.humanlayer.dev/blog/12-factor-agents — own your
  control flow; the application owns the loop, stop conditions, retries and approval gates. Basis
  for Items 1 and 4: make the gate explicit in code rather than implicit in "nobody kicked it".
- Arize, "14 best AI agent observability tools in 2026" —
  https://arize.com/blog/best-ai-observability-tools-for-autonomous-agents-in-2026/ — a useful
  trace covers tool calls, memory operations, handoffs, errors and outcomes. Basis for Item 4
  and the transcript fix.
- Braintrust, "Agent observability: The complete guide for 2026" —
  https://www.braintrust.dev/articles/agent-observability-complete-guide-2026 — capture memory
  reads and writes as first-class spans. Basis for Item 2.
