---
title: Every CI helper asks one rule which GitLab API it talks to
status: "status::draft"
kind: task
spec: janitor-one-gitlab-endpoint-rule
source_mr_iid: 192
split_from_mr_iid: 192
mr_iid: 193
---
# Every CI helper asks one rule which GitLab API it talks to

**Outcome:** one function in the package decides which GitLab API this process calls, with the choice named as a mode instead of left to whichever string a script's first author typed. A pipeline job follows the instance that dispatched it. A session follows the configured instance. Eleven helpers ask it, so a new script, a mirror, or an endpoint variable change is one edit.

**Spec:** `.slopkit/specs/janitor-one-gitlab-endpoint-rule/SPEC.md` (spec MR !192, merged).

## Problem and evidence

Read on this branch, the scripts answer "which GitLab?" three ways.

Six prefer `CI_API_V4_URL` and fall back to a host literal: `check-agent-access.ts:29-30`, `ensure-agent-identities.ts:16-17`, `ensure-agent-members.ts:59-60`, `ensure-labels.ts:12-13`, `reconcile-project-hooks.ts:18-19`, and `pipeline-schedule.ts:53-55` (inside `scheduleApi`). Five of those resolve the URL once at import, in a module-level constant.

Five build `https://${host}/api/v4` from `GITLAB_HOST` and never read `CI_API_V4_URL`: `cleanup-projects.ts:69`, `remove-archived-projects.ts:67`, `report-pipeline-scope.ts:279`, `report-stalled-merges.ts:283`, `assert-steward-page.ts:176`. Each falls back to the literal `gitlab.techtailors.net`.

The shared rule, `src/gitlab/env.ts:11`, prefers `GITLAB_HOST` and reads `CI_API_V4_URL` only when the host is missing.

Two consequences, not one. On a mirror or behind a proxy whose predefined URL names another host, the nightly scan and the deletions it justifies can name two instances, so the report describes a GitLab the pipeline never touched. Separately, those five helpers are already wrong off-instance: a child project that leaves `GITLAB_HOST` unset falls back to the agency host rather than the instance running the job, and `templates/gitlab-ci/agentic.yml` sets no `GITLAB_HOST`. The first is a live divergence waiting for a mirror. The second is happening today on any child project that runs on another host.

The suite cannot see either. `reconcile-project-hooks.test.ts:109-111` and `assert-steward-page.test.ts:220` assert a whole endpoint. `ensure-agent-members.test.ts` asserts HTTP methods only, `calls.map((c) => c.method)`, so any host passes. `cleanup-projects.test.ts`, `report-pipeline-scope.test.ts`, `report-stalled-merges.test.ts` and `remove-archived-projects.test.ts` assert path fragments. `ensure-labels.test.ts` never leaves `labelPayload`. `pipeline-schedule.ts` has no test file, and the three schedule scripts that import it never call `scheduleApi`. A fourth spelling would land with the build green.

`docs/checks.md:60-61` records the cost in the present tense: an endpoint precedence change in the scripts is "a second edit".

## In scope

- One function decides the API endpoint, with two named modes. Pipeline mode gives `CI_API_V4_URL` the win and `GITLAB_HOST` the fallback. Session mode gives `GITLAB_HOST` the win and `CI_API_V4_URL` the fallback. Session is the default.
- Both modes trim a trailing slash and share the current default instance.
- All eleven helpers ask the rule. A helper that already accepts an injected environment keeps that parameter and passes it through. The five module-level reads move to request time.
- A helper that builds a URL by hand from a host string receives the API base instead, so `/api/v4` is appended once, inside the rule.
- Each helper's own host constant and fallback string goes away in the same change as its call site, so no helper carries two endpoints.
- The endpoint rows in `docs/checks.md` stop describing a second edit and name the two modes.
- The test cases named in the spec's Testing Decisions, including the one that points the two variables at different instances.

## Out of scope

- The helpers' request, error, and pagination code. Only the base URL moves.
- The relay's own `/api/v4` appending and the console's OAuth base URL.
- Token precedence, the admin-token override pattern, and which job assigns `GITLAB_TOKEN`.
- Pipeline schedule payloads, cron strings, job variable blocks, and the GitLab view overlay.
- A new "this run read instance X" log line for the nightly reports. None exists today, and adding one is a separate decision (see Risks).
- `tests/workflow.integration.ts`, which names `GITLAB_HOST` for its own live API calls and does not import the script helpers.

## Risks and unknowns

**A module-level read cannot be observed.** Five helpers resolve the endpoint at import. A test that changes the environment after import proves nothing, so the new per-helper case has to fail against today's code before its call site moves. For two of them, `check-agent-access.ts` and `ensure-labels.ts`, every request goes through the global `fetch` with no seam, so the instance is not observable at all yet. Expect to give them the seam their siblings already have, an injected fetch or an exported URL builder, and say in the MR which one and why. Fallback: none, the spec requires an observable read, and a test that only inspects `process.env` would prove the string is read rather than the request aimed.

**The session default guards credentials, not convenience.** Relay dispatch, the GitLab tools, the memory wiki, and both operator env builders read this same rule. If the default ever followed the pipeline, a relay pod would send each role's PAT to whichever host an inherited `CI_API_V4_URL` named, which is the opposite of what `src/runtime/role-env.ts:20` and `src/runtime/operator-env.ts:21` set out to prevent. Check: the four existing cases named "prefers GITLAB_HOST over an inherited CI_API_V4_URL" (`src/gitlab/env.test.ts:5`, `src/memory/gitlab-api.test.ts:43`, `src/agents/shared.test.ts:100`, `relay/dispatch.test.ts:1908`) keep passing with no mode argument.

**The five host-only helpers change behaviour, and the change is wider than the mirror story.** Once they honour `CI_API_V4_URL`, a job on any instance whose predefined URL is not `gitlab.techtailors.net` reaches its own instance, which is a correction for child projects that set no `GITLAB_HOST`. Nothing needs a fallback, but the MR body has to say it beside the CI variables instead of calling the diff a refactor. Check: a case that sets only `CI_API_V4_URL` to a foreign host and asserts the request origin.

**Trailing-slash handling drifts.** Some helpers append `/<path>` to the base, some append a suffix, and one builds from a host. A double slash or a lost path segment is the visible failure. Check: the two whole-endpoint tests keep the exact strings they assert today, apart from the argument `pageUrl` now takes. `assert-steward-page.test.ts:220` currently asserts `pageUrl("gitlab.example", …)`, so it moves with the signature and asserts the base it is handed.

**One premise in the spec is false.** It says cleanup and report helpers print the endpoint they used and that the line must be kept. No log line in `cleanup-projects`, `remove-archived-projects`, `report-pipeline-scope`, or `report-stalled-merges` names a host; they print counts, group paths, and cutoffs. There is nothing to preserve. The plan drops that requirement rather than inventing a line, and the MR body names the correction so a reader does not go looking for it.

## Dependencies

None. The spec merged as !192 and no other plan or MR gates this. The doc row and the code move together, because the row is what a future script author reads instead of copying a fallback.

## Approach

Give the rule the module already owns a named mode, passed explicitly, with session as the default. Keep `gitlabBaseUrl` deriving from it so the split between base and `/api/v4` stays one decision rather than a second spelling in the scripts. Rejected: pointing all eleven helpers at today's rule unchanged. That is right for a session and wrong for a pipeline on a mirror, and it would ship a behaviour change dressed as a refactor. Rejected: two separately named functions, one per mode, which lets a new helper pick the wrong one by its name alone with nothing at the call site to notice.

Helpers receive the endpoint as a value rather than resolving it themselves, which is the shape the code already half has: the four cleanup and report helpers take `fetchImpl`, `ensure-agent-identities` and `ensure-agent-members` have a fetch seam, and `listGroupProjects` already accepts `opts.api`. Pipeline mode is the mode every script names, because every script in `scripts/` runs as a CI job. `scheduleApi(env)` is where the guardian, janitor, and webhook schedule scripts get their endpoint, so one case there settles four call sites that have no test of their own.

Order the work so each step is green on its own, but leave the commit split to the developer: teach the rule both modes and prove both precedences first, then move the six `CI_API_V4_URL`-first helpers whose endpoint does not change, then the five host-only helpers whose endpoint does, deleting each constant beside its call site.

## Acceptance criteria

- A pipeline job whose `CI_API_V4_URL` and `GITLAB_HOST` name two different instances has every helper it runs call the `CI_API_V4_URL` instance.
- A session, meaning relay dispatch, a GitLab tool call, a memory read, or an operator panel start, with the same two variables calls the `GITLAB_HOST` instance.
- A caller that names no mode gets the session answer, so nothing outside a pipeline changes behaviour.
- With neither variable set, every helper calls the same default instance as today.
- A helper handed an environment uses that environment, and one that reads the process environment responds to a change made after import.
- When the two variables agree, every URL a helper builds has the shape it has today.
- On an instance other than the default whose job sets only `CI_API_V4_URL`, the five previously host-only helpers reach that instance rather than `gitlab.techtailors.net`.
- No helper resolves the endpoint from its own host constant or fallback string.
- `docs/checks.md` no longer calls an endpoint change in the scripts a second edit, and names the two modes and their defaults.

## Proof

- `npm run check:types`, `npm test`, and `npm run lint` pass, with the tail of each in the MR.
- The mode case: both variables pointed at different hosts, each mode's answer shown, and the no-argument answer shown to equal session mode.
- For each of the eleven helpers, the case that pins the instance it called, and whether that case failed before the call site moved. The ones that passed before are where only the path or the method was observed, and those are exactly the cases this work adds:
  - `reconcile-project-hooks` and `assert-steward-page` already assert a whole endpoint, so they must fail on a wrong base once the call site moves.
  - `cleanup-projects`, `remove-archived-projects`, `report-pipeline-scope`, and `report-stalled-merges` record the URLs they request, so one case each asserts the origin of the first request.
  - `ensure-agent-identities` and `ensure-agent-members` have a fetch seam. `ensure-agent-members.test.ts` currently asserts methods only, so its new case asserts the URL the seam received, not the method.
  - `ensure-labels` and `check-agent-access` need the seam described in Risks before their case can exist.
  - `pipeline-schedule`: one `scheduleApi` case, which covers the guardian, janitor, and webhook schedule jobs.
- `grep -rn 'GITLAB_HOST' scripts/*.ts` after the change: only doc-comment `Env:` lines and reads of an injected environment, no host literal and no fallback string.
- The `docs/checks.md` diff, so a reader can see the row that replaces "a second edit".

## Open decisions

None. The spec settles both precedences and the default, and the behaviour change for the five host-only helpers is decided. It only has to be disclosed in the MR body, next to the correction about the log line that does not exist.
