---
mr_iid: 11
---

# Steward review 2026-10-08: unstrand agent-opened MRs, point sessions at the right GitLab, fix the steward's evidence query

Daily steward review of 2026-10-08. Window reviewed: 2026-10-01 → 2026-10-08 plus every
open `kit::*` MR in the `slopkit` group. Findings below are ordered by impact.

Resolved since the 2026-10-04 review (no action needed):

- The daily dispatch is fixed. `278eddd` (`fix(agency): repair daily dispatch…`, 2026-10-08)
  sends `work.context` instead of `work.event`, so the steward and guardian sessions accept
  their prompt. The 02:03/06:03 maintenance pipelines were red on 2026-10-06, -07 and -08
  (`steward-review`, `cleanup-projects`, `kit:guardian-review` all `stuck_or_timeout_failure`);
  the 08:09 pipelines after the push are green.
- `web_search` works in the steward session (`BRAVE_API_KEY` reaches the session now).
- The memory group reaches the daily lanes. `03d5aa3`
  (`fix(agency): forward the memory group to daily steward/guardian sessions`, 2026-10-08T08:15Z)
  derives `KIT_MEMORY_GROUP` from `KIT_MEMORY_GROUP` or the job's `CI_PROJECT_NAMESPACE` and
  forwards it on create for the steward and guardian, after the guardian's daily run reported
  the same failure this review hit. This run's session started before that push, so its own
  memory tools still fail; what remains is the forge host and the trigger-path sessions (Item 2).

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

## Item 2 — sessions resolve the wrong GitLab instance, so the mounted tools post to gitlab.com

**Observation.** `toolContextFromEnv()` (`src/agents/shared.ts:192`) and `memoryConfigFromEnv()`
(`src/memory/gitlab-api.ts:39`) both take the API base from `CI_API_V4_URL` first. In a Rig
session that variable carries the base layer's default (`CI_API_V4_URL=https://gitlab.com/api/v4`,
`GITLAB_HOST=gitlab.com`), so every GitLab-backed mounted tool in the session posts to gitlab.com
instead of this instance. The steward is also the one role that composes `layers.gitlab` *after*
`layers.agency` (`agents/agency-steward/default.nix`), so the kit gitlab layer's `gitlab.com`
default beats the agency layer's `gitlab.techtailors.net`.

**Evidence.**

- The mounted tool failed in this run:
  `mr_open_draft → create branch spec/steward-lane-plumbing: 401 {"message":"401 Unauthorized"}`.
  The same PAT returns `401` against `https://gitlab.com/api/v4/user` and `200` against
  `https://gitlab.techtailors.net/api/v4/user`. This MR was therefore opened through the API by
  hand; the steward lane's only write path is currently broken in its own sessions.
- Session env dump (`/proc/<flue pid>/environ`): `GITLAB_HOST=gitlab.com`,
  `CI_API_V4_URL=https://gitlab.com/api/v4`, no `CI_PROJECT_*`.
- The same variable feeds `memoryConfigFromEnv()`, so a session would have written wiki pages
  through gitlab.com even with the group set. `kit-memory` shows no tool-written page since
  2026-10-05T15:25Z (`memory: update roles/documenter/doc-drift/cram-repo.md`), and
  `roles/steward/timeline.md`, `roles/guardian/timeline.md`, `roles/documenter/timeline.md` are
  still the bare `# Timeline` stub.

**Proposed change.** Keep `03d5aa3`'s forwarding and close the remaining gaps.

1. Swap the resolution order in `toolContextFromEnv()` and `memoryConfigFromEnv()` so the
   agency-owned `GITLAB_HOST` wins over an inherited `CI_API_V4_URL`. In CI both name the same
   instance (`.gitlab-ci.yml` sets `GITLAB_HOST: gitlab.techtailors.net`), so the swap is safe:

```ts
  const apiUrl = process.env.GITLAB_HOST
    ? `https://${process.env.GITLAB_HOST}/api/v4`
    : (process.env.CI_API_V4_URL || "https://gitlab.techtailors.net/api/v4");
```

2. `agents/agency-steward/default.nix` —
   `agent.compose = [ layers.gitlab layers.brave-search ];` so the agency layer's host default
   is not overridden by the kit gitlab layer.
3. `layers/agency/default.nix` — `KIT_MEMORY_GROUP = { description = "Group path for the
   kit-memory wiki"; required = false; default = "slopkit"; };` (same shape as the existing
   `GITLAB_HOST` default, no `secret = true`), and add the group plus host pair to
   `roleSessionEnv()` (`relay/dispatch.ts`) so trigger-path sessions do not depend on the
   layer's `contextEnv` mapping, which the daily lanes already showed is not visible in the
   session process env.
4. Tests: a `toolContextFromEnv` case with
   `{GITLAB_HOST: "gitlab.techtailors.net", CI_API_V4_URL: "https://gitlab.com/api/v4"}` asserting
   the self-hosted API URL, and a `memoryConfigFromEnv` case for the forwarded group and host.

**Priority:** P1 — it is why this run could not use the mounted spec tools at all.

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

## Item 5 — the steward has no rights to write the wiki it is asked to write

**Observation.** `memory_write` commits and pushes straight to the wiki's default branch
(`src/memory/repo.ts`: `git push origin HEAD:${branch}`), and `slopkit/kit-memory` requires
Maintainer to push `main`. `scripts/ensure-agent-identities.ts` `accessForRole()` gives the
steward `group: 20` and `projects: { "slopkit/agency": 40, "slopkit/kit-memory": 30 }` —
Developer. Every other `kit-*` identity reaches Maintainer (40) on that project through group
membership, which is why their writes land.

**Evidence.**

- `GET /projects/345/protected_branches`: `main` push access is Maintainer (40), force push off.
- `GET /projects/345/members/all`: `kit-guardian` 40, `kit-documenter` 40, `kit-developer` 40, …,
  `kit-steward` 30.
- `git push origin main` from this review: "You are not allowed to push code to protected branches
  on this project" — after the env fix and with a valid PAT.
- The guardian's page landed this morning (`5391796 memory: update roles/guardian/daily/2026-10-08.md`);
  the steward's went up as merge request `slopkit/kit-memory!1` instead, and needs a human merge.

**Proposed change.** `scripts/ensure-agent-identities.ts` `accessForRole()`:
`"slopkit/kit-memory": MAINTAINER` instead of `30`, then rerun `kit:ensure-identities` on the
default branch. The steward keeps group Reporter everywhere else, so nothing else widens. If the
read-only intent is deliberate, the alternative is in `src/memory/repo.ts`: when the push is
rejected as a protected-branch failure, open a branch plus merge request and say so in the tool
output, so a daily page is never silently lost. Pin the steward's kit-memory level in
`scripts/ensure-agent-identities.test.ts`.

**Priority:** P1 — the daily review is asked to write the wiki, and the role cannot.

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
