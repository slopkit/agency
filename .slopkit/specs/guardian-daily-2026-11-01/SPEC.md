---
title: "guardian 2026-11-01: the project sweep dies before it runs, and protector is gone from this repo"
kind: spec
---

# Guardian review, 2026-11-01

## What this run found first

Two facts change the shape of today's review.

1. **No protector backlog exists to rank.** `slopkit/agency` has no `.protector/stack.nix`,
   no legacy root `protector.stack.nix`, and no `.protector/` directory in the default branch
   tree at all. `git log -- .protector` is empty. The guardian skill's "no stack file means this
   project does not consume protector" branch applies: there is no expect backlog, so nothing to
   suppress, rank, or fix.
2. **A daily scheduled job is red.** `main` at `37be9ac` fails the 05:00 schedule pipeline
   (`16531`) in `kit:refresh-webhooks`, before it reaches a single project:

   ```text
   Error: list projects: 500 {"message":"500 Internal Server Error"}
       at listGroupProjects (scripts/reconcile-project-hooks.ts:96:13)
       at main (scripts/reconcile-project-hooks.ts:122:15)
   ```

   The sibling sweeps (`scripts/cleanup-projects.ts`, `scripts/remove-archived-projects.ts`)
   resolve the group to its numeric id first and page `/groups/<id>/projects`. This one pages
   `/groups/<group-path>/projects` by encoded path, which this instance's group listing does not
   serve. Every other enrolled project's hook refresh depends on this job, so the red is not
   cosmetic.

Per the guardian skill the layout branch ends at "no protector consumer: stop, no MR". Because I
am opening the day's one spec anyway, a protector stack for this repo is the item that would make
the next run have real work. It stays a proposal: if it is not wanted, item 2 alone is the spec.

## Item 1: the daily project sweep resolves the group by path and dies on a 500

**Where.** `scripts/reconcile-project-hooks.ts:87-103` (`listGroupProjects`).

**Guessed consequence: high.** This is the job that keeps every enrolled project's relay hook on
the current event set (`pipeline_events` included). It fails before fetching any project, so a
hook drift fix never lands and the failure is reported as a job error on `main` rather than as
`refresh-webhooks … hook refresh FAILED project=…` per project.

**Proposed change.**

- Resolve the group once with `GET /groups/:id` (encoded path is accepted there) and page
  `GET /groups/<numeric id>/projects?include_subgroups=true` — the shape
  `scripts/cleanup-projects.ts:85-115` already uses and which returns `200` on this instance.
- Throw a named error on a failed group resolve (`resolve group slopkit: 404 …`) instead of
  folding it into `list projects`.
- Keep `selectEnrollableProjects`, `refreshHooks`, the `due=… failed=…` accounting line, the
  `--dry-run` output, and the job's `script:` line unchanged.

**Tests.** `scripts/reconcile-project-hooks.test.ts` gains cases with a stubbed `fetch`: the path
form is never requested, the numeric-id pages are, and a non-200 on either call surfaces as a
named error. Existing selection and accounting tests stay as they are.

## Item 2: this repo reads as a protector consumer but ships no stack

**Where.** absent `.protector/`.

**Guessed consequence: medium.** The guardian runs daily against a project with no protector
policy set. It correctly reports "no protector consumer" and stops, so the repo gets a daily
no-op review of its code quality, and the one guardian obligation that would apply — a refactor
backlog with waivers — never exists.

**Proposed change.** Add a minimal `.protector/stack.nix` for the Node/TypeScript tree (sources
`src`, `relay`, `scripts`, `agents`, `layers`, `templates`), an empty `.protector/expect.nix`, and
the generated `.protector/flake.nix` + `.protector/flake.lock` from `protector sync`, plus the
`.protector/{build,cache,reports}/` gitignore entry. Generated files are produced by the CLI, not
hand-written. If the initial `protector check` surfaces findings, they land in the next guardian
round as real backlog rather than being waived now.

**Decision needed.** This changes what CI proves for a repo that publishes agent images, so say
so on this MR if protector should not enroll `slopkit/agency`; the spec can drop item 2 and keep
the sweep fix.

## Acceptance

- `kit:refresh-webhooks` exits 0 on the next `KIT_RUN_WEBHOOK_REFRESH=1` schedule and logs
  `refresh-webhooks group=slopkit projects=<n>/<all>` followed by one line per project.
- `npm test`, `npm run lint`, and `npm run check:types` pass; no user-visible behavior changes —
  the job touches hooks exactly as before, only the lookup that finds the projects changes.
- If item 2 lands: `protector sync --check` is clean, and the next guardian run reads
  `.protector/expect.nix` instead of stopping at "no consumer".
