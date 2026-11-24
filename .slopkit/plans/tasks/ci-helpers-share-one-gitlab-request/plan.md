---
title: Every CI helper asks one GitLab request shape
status: "status::draft"
kind: task
spec: janitor-one-gitlab-request-shape
source_mr_iid: 253
split_from_mr_iid: 253
mr_iid: 254
---
# Every CI helper asks one GitLab request shape

**Outcome:** a CI helper that lists or writes GitLab imports one shape for the credential, the auth header, the failure line, an abortable request and the page walk, instead of copying a neighbour. Changing a credential, timeout or stop rule is one edit that every job follows.
**Spec:** `.slopkit/specs/janitor-one-gitlab-request-shape/SPEC.md` (spec MR !253, merged).

## Problem and evidence

`docs/checks.md` names two homes for talking to GitLab — `src/gitlab/env.ts` for the endpoint and credential, `src/gitlab/http.ts` for the REST call shape — and both rows say the enforcement is "Review". A review cannot see the call site a new helper adds, and today there is nothing to import:

- `gitlabRequest` has one caller in the whole repository, its own test (`src/gitlab/http.test.ts`). No script or job reaches it.
- `gitlabHeaders` is called by the client, preflight, the relay and the console, and by no CI helper. Ten helpers build the header by hand, four of them beside a JSON body (`scripts/ensure-agent-identities.ts:80` varies it for the avatar upload).
- `grep 'GITLAB_TOKEN ||' scripts/` returns nine helpers; `gitlabToken` is called by exactly one of them, `scripts/link-plan-mrs.ts:81`. Two more carry a private variable list for an admin override.
- Three helpers freeze the token in a module-level constant (`scripts/check-agent-access.ts:32`, `scripts/ensure-agent-members.ts:63`, `scripts/reconcile-project-hooks.ts:22`), so no test can vary it.
- Three declare `REQUEST_TIMEOUT_MS = 30_000` (`scripts/report-default-branch.ts:51`, `scripts/report-pipeline-scope.ts:39`, `scripts/cleanup-group.ts:28`, the last consumed by both cleanup scripts), and `gitlabRequest` accepts no signal — the three helpers that reach it through `GitLabClient` have no abort today.
- Three hand-roll a `page=` walk with two stop rules: `check-agent-access.ts:127` and `cleanup-group.ts:147` stop on a short batch, `reconcile-project-hooks.ts:130` only on an empty page. The one cursor walk is `private` in the client and bound to a project path (`src/gitlab/client.ts:172`), so a group listing cannot use it.
- Each walk writes its own `"<verb>: <status> <body>"` line and decides for itself which statuses mean "nothing here".

The cost is the next change: a new job starts by copying a neighbour, a credential rule change is nine edits plus two lists, a stop-rule fix is three scripts and a review that has to remember the other two.

## In scope

- One request shape that a CI helper imports: the credential from the existing rule, the auth header per scheme, the caller's failure text, the statuses it tolerates, the parse mode, an injected fetch, and an abort.
- One optional timeout on that shape, with a single named default replacing the three 30-second constants.
- The page walk out of the client class, over an absolute path and the caller's page-query convention, ending on a short or empty batch, an absent `x-next-page`, and failing on a cursor it cannot use.
- All twelve helpers' calls moved onto the shape: their hand-built headers, hand-spelled credential pairs, local timeout constants, hand-rolled walks and per-call response handling go in the same change as their last call site.
- The two admin overrides (`KIT_ADMIN_TOKEN`, `GITLAB_CLEANUP_TOKEN`) keep their priority, resolved in the helper that owns them, and move last.
- The endpoint handler and the credential rule stay where they are, called rather than copied.
- The `docs/checks.md` rows: what a new CI helper imports, what a review should no longer see hand-built, and the pagination row's new home.

## Out of scope

- The endpoint rule, its two modes and which helper names which mode — settled by the previous spec.
- The relay's own `/api/v4` appending and the console's OAuth requests.
- The `GitLabClient` interface: method names, arguments and return shapes stay; only the private walk's home changes.
- Job variable blocks, schedules, cron definitions and the CI template's job list.
- Retrying a failed request, and any change to which status means "nothing here" per endpoint.
- The request-shape timeout's value, exposed as a job variable, or overridable per call beyond the one optional parameter.

## Risks and unknowns

**A token read at import cannot be observed.** Three helpers resolve theirs in a module-level constant, so a test that changes the environment after import passes for the wrong reason. Reading the credential at call time from the injected environment is part of the move. Check: the helper's existing test sets a second credential after import and asserts the header the stub actually received. Fallback: none — a test that only inspects `process.env` proves the string is read, not that the request used it.

**A job's failure line is what a person greps in a red pipeline.** The shape has to carry each helper's own verb and prefix. Check: the error strings each helper can print before and after (grep the script for its failure text, and the test that pins the thrown message where one exists). Any wording that does change is named in the MR body rather than left for a reader to notice.

**The cleanup pair is not a plain call site.** It takes a different credential, runs a read probe and has its own timeout, and `--dry-run` must stay honest: green only when the token could do the real run. Check: the dry-run case with a token the probe 403s still fails the run after the move. Fallback: leave the probe where it is and move only the listing and the request, saying so in the MR.

**An abort that disappears is invisible to a stubbed test.** The timeout needs its own case at the home before any helper adopts the shape, or a later helper silently adopts an unabortable request. Check: a fetch stub that never resolves, and the call rejects rather than hanging.

**One behaviour change is deliberate and it is the walk's cursor rule.** A cursor present but unusable (not a number, or below 1) ends quietly today in the client class and is about to throw with the call's own error text. Check: the adopting step runs the caller's own tests, the client's paging tests still assert the same rows and page counts, and the new case asserts the throw. No existing test may rely on the quiet end; if one does, the MR names it.

## Dependencies

None. The spec merged as !253 and no other plan or MR gates this. The doc rows move in the same change as the code they describe, because the row is what the next helper's author reads instead of copying a fallback.

## Approach

The request home stays the module `docs/checks.md` already names, which the client and the relay already import. Rejected: a small wrapper per helper inside `scripts/`, which would keep twelve copies of the credential order and the page rule and drift the same way.

The shape accepts an already-resolved credential and does not rank variables; the endpoint and credential rules are called from the module that owns them, so the admin overrides stay with the helper that knows why they exist. The walk keeps the caller's page-query convention as a parameter so a project listing, a group listing and a group member list can share it without the walk learning about paths; the class's methods keep their signatures and `{ items, pages }` answers by delegating.

Each step ships green on its own: teach the shape what it lacks and pin the two request behaviours that already work but nothing checks (a tolerated status, a body-less response) with the timeout; move the client's walk out with its tests; move the three hand-rolled walks, resolving their stop-rule difference at the first; move the credential reads, with the two override lists last; move header construction and per-call response handling script by script, deleting each helper's local function and constant beside its last call site; then update the doc rows. The commit split is the developer's to choose.

## Acceptance criteria

- A person writing a new CI helper gets the credential, the auth header, the failure text and the page walk by importing the shape, and writes none of them.
- A maintainer changing the credential precedence edits one function, and every helper's next request carries the new credential — including the three whose token is fixed at import today, which respond to a credential set after import.
- A helper that owns an admin override still prefers it over the shared rule, and no other helper ranks variables.
- Every request a helper makes is abortable at the shape's named default, and no helper declares its own 30-second constant.
- A group listing, a group member list and a project listing page through the same walk, and every one of them ends on a short or empty batch or an absent `x-next-page`; no listing gains or loses rows against its current output.
- A listing that answers a cursor the walk cannot use fails with the call's own error text naming the call, where the copy it replaces ended quietly.
- A red job's failure line keeps the verb and prefix of the call it came from, and no job variable, exit code or other trace line changes.
- The client's methods keep their names, arguments and `{ items, pages }` answers, and its paging tests assert the same rows and page counts through the moved walk.
- `docs/checks.md` names the module a new CI helper imports for the request shape and for pagination, says what a review should no longer accept hand-built, and the one-home row names the test that fails when a new call site skips the shape.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass in `devenv shell`, with the tail of each in the MR.
- The request home's cases: a tolerated status, a body-less response, a timeout that rejects a stub which never resolves, and the walk's four endings — short batch, empty batch, absent cursor, unusable cursor that throws.
- `grep -rn 'PRIVATE-TOKEN' scripts/` after the change returns no hand-built header, and `grep -rn 'GITLAB_TOKEN ||' scripts/` returns none outside a doc comment.
- One case per helper family sets two different credentials and asserts the header that reached the stub, so a helper with its own precedence fails instead of agreeing with itself; for the three module-level readers, the credential is set after import.
- The cleanup pair's dry-run case: a token the read probe 403s still fails the run.
- The client's paging tests, diffed to show only the import moved.
- The `docs/checks.md` diff, so a reader can see the row that replaces "Review" for the request shape and where pagination now lives.

## Open decisions

None. The spec settles the home, the one stop rule, the cursor change and the migration order; the remaining choices are the developer's.
