---
title: Every CI helper asks one rule which GitLab API it talks to
status: "status::draft"
kind: task
spec: janitor-one-gitlab-endpoint-rule
source_mr_iid: 192
split_from_mr_iid: 192
mr_iid: 193
---
**Outcome:** every CI helper asks one function which GitLab API this process uses, and the answer is a named choice instead of whatever its first author typed. A pipeline job talks to the instance that dispatched it; a session talks to the configured instance. A new job, a URL prefix change, or a mirror is one edit.

**Spec:** `.slopkit/specs/janitor-one-gitlab-endpoint-rule/SPEC.md` (spec MR !192).

## Problem and evidence

The scripts answer "which GitLab?" in three spellings. `grep -rn 'CI_API_V4_URL' scripts/` on `main`:

- Six prefer `CI_API_V4_URL`, fall back to `https://${GITLAB_HOST}/api/v4`, and hold that string in a module-level constant — `check-agent-access`, `ensure-agent-identities`, `ensure-agent-members`, `ensure-labels`, `reconcile-project-hooks`, `pipeline-schedule` (the last one inside `scheduleApi(env)`).
- Five build only from `GITLAB_HOST` and ignore `CI_API_V4_URL` entirely — `cleanup-projects`, `remove-archived-projects`, `report-pipeline-scope`, `report-stalled-merges`, `assert-steward-page`.
- The rule the package already owns, `gitlabApiUrl` in `src/gitlab/env.ts`, prefers `GITLAB_HOST` and reads `CI_API_V4_URL` only when the host is absent.

The three agree today because `.gitlab-ci.yml` sets `GITLAB_HOST` to the instance whose `CI_API_V4_URL` GitLab also injects — by configuration, not by construction. On a mirror or behind a proxy, the nightly scan and the deletions it justifies can name two instances. The suite stays green either way because each script's test pins its own string or asserts only a request path.

The cost is already written down: `docs/checks.md` says the scripts' own fallback string makes an endpoint-precedence change "a second edit". And a script author has no rule to import, which is how a fourth spelling gets written.

## In scope

- One function decides the endpoint, with two named modes. Pipeline mode: `CI_API_V4_URL` wins, `GITLAB_HOST` is the fallback. Session mode: `GITLAB_HOST` wins, `CI_API_V4_URL` is the fallback. Session stays the default, so relay, tool, and memory callers keep today's answer.
- Both modes trim a trailing slash and share the same default instance, exactly as `gitlabApiUrl` does now.
- All eleven helpers ask it. A helper that already accepts an injected environment keeps that parameter and passes it through; the rest read the process environment at request time rather than at import.
- A helper that builds a URL by hand from a host string receives the endpoint base instead, so `/api/v4` is appended once and in the rule.
- Each helper's own host constant and fallback string goes away in the same change as its call site. No helper carries two endpoints at once.
- The endpoint facts in `docs/checks.md` stop describing a second edit and point at the rule.
- The test cases named in the spec's Testing Decisions, including the case that sets the two variables to different instances.

## Out of scope

- Request, error, and pagination code in the helpers. Only the base URL moves.
- The relay's own `/api/v4` appending and the console's OAuth base URL — different variable set, different reason.
- Token precedence, the admin-token override pattern, and which job assigns `GITLAB_TOKEN` in its script block.
- Pipeline schedule payloads, cron definitions, job variable blocks, and the GitLab view overlay.
- The overlay's duplicated UI logic. It needs its own spec.

## Risks and unknowns

- **A module-level read cannot be observed.** Four helpers and one `check-agent-access` constant resolve the endpoint at import, so a test that varies the environment proves nothing. Check: the new per-helper case must fail against the current code before the call-site change. If it passes unchanged, the read did not move.
- **The five host-only helpers change behaviour on a mirror.** Once they honour `CI_API_V4_URL`, a job on an instance whose predefined URL names another host aims at the dispatching instance. That is the intent, and the MR body has to say so next to the CI variables rather than present a pure refactor. Fallback: none — reverting it re-opens the divergence.
- **Trailing-slash handling drifts.** Some helpers append `/<path>`, some a suffix; a double slash or a lost segment is the visible failure. Check: the two whole-endpoint helper tests (`reconcile-project-hooks`, `assert-steward-page`) keep the exact strings they assert today.
- **A changed default leaks into sessions.** The relay and tools read the same rule, and a relay pod inherits whatever `CI_API_V4_URL` its runtime has. Check: the existing environment tests keep asserting the session winner with no mode argument.

## Dependencies

None. The spec is merged; no other plan or MR gates this.

## Approach

Two named modes on the function the module already owns, selected by an explicit argument, with session as the default. Rejected: pointing all eleven helpers at today's rule unchanged — right for a session, wrong for a pipeline whose dispatching instance is `CI_API_V4_URL`, and on a mirror it aims a nightly cleanup at the wrong instance. That is a behaviour change wearing a refactor's clothes.

Sequence within one MR, each step green: teach the rule both modes and prove both precedences; move the six `CI_API_V4_URL`-first helpers (their endpoint does not change); move the five host-only helpers; remove each helper's constant and its fallback alongside its call site. `assert-steward-page`'s `pageUrl(host, path)` is the one signature that takes a host string — it takes the base and its test moves with it.

## Acceptance criteria

- A pipeline job with `CI_API_V4_URL` and `GITLAB_HOST` naming two different instances calls the `CI_API_V4_URL` instance from every helper it runs.
- A session — relay dispatch, tool call, or memory read — with the same two variables calls the `GITLAB_HOST` instance.
- A caller that names no mode gets the session answer, so nothing that runs outside a pipeline changes.
- With neither variable set, every helper uses the same default instance as today.
- A helper that accepts an injected environment honours the one it is given; one that reads the process environment responds to a change made after import.
- Every URL a helper builds has the same shape it builds today when the two variables agree, including the report and cleanup lines that print the endpoint.
- No helper resolves the endpoint from its own host constant or fallback string.
- `docs/checks.md` no longer describes an endpoint change in the scripts as a second edit.

## Proof

- `npm run check:types`, `npm test`, `npm run lint` — output in the MR.
- The mode case: both variables disagree, each mode's answer printed.
- For each of the eleven helpers, the case that pins the instance it called. State for each whether it failed before the swap; the ones that passed before are the ones where only the request path was observed, and the spec requires a new case for exactly those.
- `reconcile-project-hooks` and `assert-steward-page` still assert the whole endpoint, unchanged apart from the `pageUrl` argument.
- `grep -rn 'GITLAB_HOST' scripts/*.ts` after the change: no host constant left outside the rule.

## Open decisions

None. The spec settles both precedences and the default; the behaviour change for the five host-only helpers is decided and only has to be disclosed in the MR body.
