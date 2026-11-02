---
title: "guardian 2026-11-02: implement the sweep group-lookup fix that only ever shipped as a spec"
kind: spec
mr_iid: 122
---
# Guardian review, 2026-11-02

## Layout check first

`slopkit/agency` has no `.protector/stack.nix`, no legacy root `protector.stack.nix`, and
no `.protector/` entry anywhere in the default branch tree (`git ls-tree -r origin/main`
is empty for both patterns). Per the guardian skill that is "does not consume protector":
no migration to do, no `protector sync` to run, and no `expect.nix` backlog to rank. That
stays true — yesterday's optional proposal to enroll the repo was never implemented, and I
am not repeating it as a proposal.

So today's work is not protector backlog. It is the bug that is still red on `main` right
now, and whose fix was merged as a document without ever being written.

## What yesterday left behind

MR !120 (`spec/guardian-daily-2026-11-01`) merged at `2026-11-01T19:44Z` as `cdd3cec`.
Its diff is:

```text
.slopkit/specs/guardian-daily-2026-11-01/SPEC.md | 86 ++++++++++++++++++++
1 file changed, 86 insertions(+)
```

86 lines of Markdown and nothing else. The spec described a fix for
`scripts/reconcile-project-hooks.ts`; the file it describes is byte-identical before and
after the merge. A spec MR is supposed to be the artifact the scaffolder splits into work,
but this one merged, was labelled `status::blocked` after a failed `mr_merge`, and then went
quiet — no task, no fix. Reading it as "the sweep is fixed" is the trap; the code says
otherwise.

## The bug, re-proven today

Today's 05:04 schedule pipeline `16542` fails in `kit:refresh-webhooks` (job `79334`), one
red job, `allow_failure: false`:

```text
$ node --experimental-strip-types "$KIT_AGENCY_ROOT/scripts/reconcile-project-hooks.ts"
Error: list projects: 500 {"message":"500 Internal Server Error"}
    at listGroupProjects (.../scripts/reconcile-project-hooks.ts:96:13)
    at async main (.../scripts/reconcile-project-hooks.ts:122:15)
```

Identical to yesterday: same call site, same message. `main` at `04d728f` still contains

```text
scripts/reconcile-project-hooks.ts:91
      `${API}/groups/${encodeURIComponent(group)}/projects` +
        `?per_page=100&page=${page}&include_subgroups=true`,
```

## Item 1: the daily project sweep dies before it reaches a single project

**Where.** `scripts/reconcile-project-hooks.ts:87-103` (`listGroupProjects`).

**Guessed consequence: high.** This job keeps every enrolled project's relay hook on the
current event set. It fails during enumeration, before fetching or refreshing anything, so
no hook drift is ever corrected; worse, the failure surfaces as a `list projects: 500`
job error rather than as the per-project `hook refresh FAILED project=…` line the job is
built to report. Every enrolled project's relay depends on this hook being current.

**Why `/groups/<path>/projects` and not the numeric id.** `scripts/cleanup-projects.ts:80-109`
already does the shape that works: resolve the group once via
`GET /groups/:encoded_path` (which returns the numeric `id`), then page
`GET /groups/<id>/projects?include_subgroups=true`. The two scripts enumerate the same
group through two different endpoints, and only one of them succeeds under the schedule
job's token. Asking twice and getting different answers is the drift worth removing, not
patching around.

**Proposed change.**

- `listGroupProjects` resolves the group first:
  `GET /groups/${encodeURIComponent(group)}`, and on non-200 throws a named error
  (`resolve group ${group}: <status> <body>`) instead of folding it into the page loop.
- Page `GET /groups/<numeric id>/projects?per_page=100&page=<n>&include_subgroups=true`.
  On non-200 throw `list projects: <status> <body>` as today, so the job's error text keeps
  its current prefix.
- Keep `selectEnrollableProjects` (archived / `test-*` / `kit-memory` exclusions),
  `refreshHooks`, the `refresh-webhooks group=… projects=<n>/<all> dry-run=…` line, the
  `--dry-run` per-project output, the `KIT_WEBHOOK_URL`/token refuse-partial check, and the
  `script:` line in `templates/gitlab-ci/agentic.yml` unchanged.

This is a refactor of how the project list is obtained. No user-visible behavior changes:
the same projects are selected, in the same order, and refreshed by the same calls.

**Tests.** `listGroupProjects` is currently module-private and untested — the existing
`reconcile-project-hooks.test.ts` covers only the pure `selectEnrollableProjects` and
`refreshHooks`. Export `listGroupProjects` (taking an injectable `fetchImpl` and `api`
defaulted to the module values, matching the style `cleanup-projects.ts` already uses) and
add cases with a stubbed fetch:

- the group is resolved by encoded path exactly once, and the page requests carry the
  numeric id — `/groups/slopkit/projects` is never requested;
- a non-200 on the group resolve surfaces as `resolve group slopkit: …`;
- a non-200 on a project page surfaces as `list projects: …`;
- paging stops on the empty page. The existing selection and accounting tests stay as
  they are.

## Acceptance

- `kit:refresh-webhooks` exits 0 on the next `KIT_RUN_WEBHOOK_REFRESH=1` schedule and logs
  `refresh-webhooks group=slopkit projects=<n>/<all>` followed by one line per refreshed
  project.
- `npm test`, `npm run lint`, and `npm run check:types` pass.
- The only file changed under `scripts/`/`src/` is the lookup described above; the CI job
  definition is untouched.
- No user-visible behavior changes — hooks are refreshed exactly as before, only the lookup
  that finds the projects changes.

## Not in this spec

- Enrolling `slopkit/agency` itself in protector (yesterday's item 2). It is still a
  decision for a human and still not implemented; it does not belong in a bug-fix spec.
- Anything that would make the red schedule pipeline pass by disabling the job or setting
  `allow_failure`.
