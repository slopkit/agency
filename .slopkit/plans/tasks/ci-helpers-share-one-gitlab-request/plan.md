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

**Outcome:** a CI helper that lists or writes GitLab imports one shape for the credential, the auth header, the failure line, an abortable request and the page walk, instead of copying a neighbour. Changing a credential, timeout or stop rule is one edit that every job follows, and a new helper that skips the shape fails a check instead of relying on a reviewer.
**Spec:** `.slopkit/specs/janitor-one-gitlab-request-shape/SPEC.md` (spec MR !253, merged).

## Problem and evidence

`docs/checks.md` names two homes for talking to GitLab — `src/gitlab/env.ts` for the endpoint and credential, `src/gitlab/http.ts` for the REST call shape — and both rows say the enforcement is "Review" (lines 70–72, with the prose at 124–129). A review cannot see the call site a new helper adds, and there is nothing to import:

- `gitlabRequest` has one caller in the whole repository, its own test (`src/gitlab/http.test.ts`). No script or job reaches it.
- `gitlabHeaders` is called by the client, preflight, the relay and the console, and by no CI helper. Ten TypeScript helpers under `scripts/` build the header by hand (`assert-steward-page`, `check-agent-access`, `cleanup-group`, `ensure-agent-identities`, `ensure-agent-members`, `ensure-labels`, `pipeline-schedule`, `reconcile-project-hooks`, `report-default-branch`, `report-pipeline-scope`); `ensure-agent-identities.ts:80` varies it for a multipart avatar upload. An eleventh caller spells the same header in `scripts/wait-relay-ready.sh`'s `curl` config — shell, so it cannot import TypeScript.
- `grep 'GITLAB_TOKEN ||' scripts/` returns nine helpers; `gitlabToken` is called by exactly one of them, `scripts/link-plan-mrs.ts:81`. Two more carry a private variable list for an admin override (`GITLAB_CLEANUP_TOKEN` in the cleanup pair, `KIT_ADMIN_TOKEN` in the identity bootstrap).
- Three freeze the token in a module-level constant (`scripts/check-agent-access.ts:32`, `scripts/ensure-agent-members.ts:63`, `scripts/reconcile-project-hooks.ts:22`), so no test can vary it through the environment.
- Three declare `REQUEST_TIMEOUT_MS = 30_000`, spent at seven request call sites: `scripts/cleanup-group.ts:28`, consumed by `cleanup-projects.ts:99` and `remove-archived-projects.ts:91`; `scripts/report-default-branch.ts:51` (twice); `scripts/report-pipeline-scope.ts:39` (twice). A fourth writes the same literal unnamed at `scripts/assert-steward-page.ts:207`. (`assert-publish-freshness.ts` spends 15 s on a probe, a different budget.) `gitlabRequest` accepts no signal, so the three helpers that reach GitLab through `GitLabClient` cannot abort at all.
- Three hand-roll a `page=` walk with two stop rules: `check-agent-access.ts:127` and `cleanup-group.ts:147` stop on a short batch, `reconcile-project-hooks.ts:130` only on an empty page. The package's cursor walk (`x-next-page`) is `private` and bound to a project path (`src/gitlab/client.ts`), so a group-level listing cannot reach it.
- Each walk writes its own `"<verb>: <status> <body>"` line and decides for itself which statuses mean "nothing here".

Two facts constrain the shape rather than the diff:

- The request as written answers a parsed body, so it cannot serve the walk (which must read `x-next-page` off the response), the trace read (`report-default-branch.ts` asks with a `Range` header and bounds a stream by `content-range`), the steward-page probe (`assert-steward-page.ts` classifies by status and cancels the body), or `ensure-labels.ts`, which reads a tolerated `409` body to tell "already exists" from a real error. Four call sites need the raw `Response`.
- The failure lines do not match. The shape prints `"<prefix>: <status> <body>"`; the two report helpers print `"<status> <statusText>"`, and their tests pin it (`report-pipeline-scope.test.ts:140` expects `compare failed: 403`, `report-default-branch.test.ts:310` expects `no count: trace 404`).

The cost is the next change: a new job starts by copying a neighbour, a credential rule change is nine edits plus two lists, a stop-rule fix is three scripts and a review that has to remember the other two.

## In scope

- One request home a CI helper imports, in layers, so a caller takes the level it needs and none of them keeps a private copy: the credential rule called from where it lives, the auth header per scheme, one fetch that carries the named default timeout, a request that names the failure, tolerates statuses and picks the parse mode, and the page walk.
- The request's failure carries the status as a field as well as its text, so a caller that reports rather than throws keeps its own line.
- One optional timeout with a single named default, replacing the three 30-second constants and the unnamed literal, applied only where the fetch init is built.
- The page walk out of the client class, over an absolute path and the caller's page-query convention (page size included, because "short batch" cannot be judged without it), ending on a short or empty batch or an absent `x-next-page`, and failing on a cursor it cannot use.
- All the helpers' calls moved onto the shape: their hand-built headers, hand-spelled credential pairs, local timeouts, hand-rolled walks and per-call response handling land in the same change as their last call site, and each helper's local function and constant dies beside it.
- The three callers that need a raw `Response` (avatar upload, trace read, page probe) and the one that reads a tolerated body (`ensure-labels`) use the lower level of the same home, and write neither a header nor `AbortSignal`.
- The two admin overrides keep their priority, resolved in the helper that owns them, and move last.
- A check that fails when a new `scripts/` helper hand-builds an auth header or its own timeout, so the doc row can name a check instead of "Review".
- The `docs/checks.md` rows: what a new CI helper imports, what a review should no longer see hand-built, and the pagination row's new home.

## Out of scope

- The endpoint rule, its two modes and which helper names which mode — settled by spec !253.
- The relay's own `/api/v4` appending, the console's OAuth requests, and `src/integration/stall-redrive.ts`'s timeout: processes, not jobs.
- `scripts/wait-relay-ready.sh`: shell, and it cannot import TypeScript. Its header stays hand-spelled and the doc row says why.
- `assert-publish-freshness.ts`'s 15-second probe budget: a different number for a different job.
- The `GitLabClient` interface: method names, arguments and return shapes stay; only the private walk's home changes.
- Job variable blocks, schedules, cron definitions and the CI template's job list.
- Retrying a failed request, and any change to which status means "nothing here" per endpoint.
- The timeout's value, exposing it as a job variable, or overriding it per call beyond the one optional parameter.

## Risks and unknowns

**A token read at import cannot be observed.** Three helpers resolve theirs in a module-level constant, so a test that changes the environment after import passes for the wrong reason. Check: each of the three sets a second credential after import and asserts the header its stub actually received. Fallback: none — a test that only inspects `process.env` proves the string was read, not that the request used it.

**The cleanest shared line is not the line every job prints.** The two report helpers print `"<status> <statusText>"` and their tests pin it; the shape prints prefix, status and body. Check: their existing assertions (`compare failed: 403`, `no count: trace 404`) still hold after adopting the shape, which requires the failure to carry the status. Fallback: if a line does change, the MR body names the before and after verbatim, and no other line changes with it.

**"Short batch" needs a page size the walk does not have today.** The client's paging tests answer one-row pages with `x-next-page: "2"` and expect the walk to continue (`src/gitlab/client.test.ts`, the `listOpenMergeRequests`, `listMrNotesSince`, `listMrNotesByLabels` and `listTree` cases). With a short-batch end, those fixtures would stop after page one. Check: the client's paging tests keep asserting the same rows and page counts, with the fixtures restated at the page size they actually ask for, and that restatement is visible in the MR. Fallback: if restating the fixtures cannot preserve a case's intent, the page size is not the walk's business and the cursor alone ends the client's walk — then say so, and the three hand-rolled walks keep the batch rule.

**A short page that announces more rows now ends the walk.** On a real GitLab the header and the row count agree, so nothing is lost; on a proxy or an aggregating host a short page can claim a next one, and today the copy would keep reading. Check: the step that adopts the walk for each listing compares its page-one output with the copy's for the same fixture set. Fallback: keep the cursor-only end for that listing and name it.

**An abort that disappears is invisible to a stubbed test.** A shape without a turned timeout is a regression no helper test can see. Check: a fetch stub that never resolves, and the call rejects rather than hanging.

**One behaviour change is deliberate: the unusable cursor.** A cursor present but not a number, or below 1, ends quietly in the client class today and throws after the move. Check: no existing client test pins the quiet end (the fixtures use `""` and numbers only, so empty stays "absent" and does not throw), the client's paging tests keep their rows, and the new case asserts the throw with the call's own text.

**The tolerated-status answer is `null`, which is not enough for one caller.** `ensure-labels.ts` decides `409`/`400`-with-a-body from a real failure. Check: `ensure-labels` keeps its current `409`-vs-error branch and its test, at the level of the shape that hands it a status. Fallback: it stays on the raw level and the MR body says why.

**The cleanup pair is not a plain call site.** It takes a different credential, runs a read probe, has its own timeout, returns `null` where others throw (so the exit code and the `archived=… failed=…` trace line survive), and `--dry-run` must stay honest. Check: the dry-run case with a token the probe `403`s still fails the run after the move, and both sweeps' summary lines are unchanged. Fallback: leave the probe where it is and move only the listing and the writes, saying so.

**A multipart body must not take a `Content-Type`.** The avatar upload's body is `FormData`, so `fetch` sets its own boundary; a JSON-shaped request would break it. Check: the upload still sends no `Content-Type` and the identity bootstrap's test asserts the request it makes. Fallback: none needed — the header builder without the JSON flag already has the right shape.

## Dependencies

None. Spec !253 merged and no other plan or MR gates this. The doc rows move in the same change as the code they describe, and the "Review" replacement moves only once the check it names exists — a row that names a check nobody wrote is worse than the row it replaced.

## Approach

The request home stays the module `docs/checks.md` already names, which the client and the relay already import. It grows one fetch beneath the request it already has, so the timeout is applied once and every "raw" caller still imports the home instead of copying `AbortSignal.timeout` and a header. Rejected: a wrapper per helper inside `scripts/`, which would keep twelve copies of the credential order and the page rule; and a single request function extended with a raw mode, which would hand every JSON caller the choice of three return shapes.

The shape accepts an already-resolved credential and does not rank variables; the endpoint and credential rules are called from the module that owns them, so an admin override stays with the helper that knows why it exists. The walk takes the caller's page-query convention — path, page parameter, page size — so a project listing, a group listing and a group member list share it without the walk learning about paths; the class's methods keep their signatures and `{ items, pages }` answers by delegating. The client's `allowStatus` behaviour (end the walk, return what was read) survives the move.

Each step ships green on its own: teach the home the fetch level, the timeout and the two behaviours that already work but nothing checks (a tolerated status, a body-less response); move the client's walk out with its tests; move the three hand-rolled walks one helper per change, resolving the stop-rule difference at the first; move the credential reads, the two override lists last; move header construction and per-call handling script by script, so no helper carries two credential reads; add the guard check; then the doc rows. The commit split is the developer's.

## Acceptance criteria

- A person writing a new CI helper gets the credential, the auth header, the failure text and the page walk by importing the shape, and writes none of them.
- A maintainer changing the credential precedence edits one function, and every helper's next request carries the new credential — including the three whose token is fixed at import today, which respond to a credential set after import.
- A helper that owns an admin override still prefers it over the shared rule, and no other helper ranks variables.
- Every request a helper makes is abortable at the shape's named default, and no helper declares its own 30-second constant or an unnamed copy of it.
- A new helper that hand-builds an auth header or its own timeout under `scripts/` fails a check in this repository, and the check passes on the helpers that adopt the shape.
- A group listing, a group member list and a project listing page through the same walk, and each ends on a short or empty batch or an absent `x-next-page`; no listing gains or loses rows against its current output.
- A listing that answers a cursor the walk cannot use fails with the call's own error text naming the call, where the copy it replaces ended quietly.
- A red job's failure line keeps the verb and prefix of the call it came from, and no job variable, exit code or other trace line changes; the two report helpers keep their `"<status> <statusText>"` form.
- The client's methods keep their names, arguments and `{ items, pages }` answers, and its paging assertions keep the same rows and page counts through the moved walk.
- `docs/checks.md` names the module a new CI helper imports for the request shape and for pagination, says what a review should no longer accept hand-built, names the check that sees a new call site, and names the shell helper that cannot import the shape.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass in `devenv shell`, with the tail of each in the MR.
- The request home's cases: a tolerated status, a body-less response, a timeout that rejects a stub which never resolves, and the walk's four endings — short batch, empty batch, absent cursor, unusable cursor that throws. Before the timeout case exists, none of the helpers adopt the request.
- `grep -rn 'PRIVATE-TOKEN' scripts/ --include='*.ts' | grep -v test` returns only the home; the shell helper is the one named exception, and the MR says so.
- `grep -rn 'AbortSignal.timeout' scripts/ --include='*.ts'` returns only the home and the 15-second probe.
- `grep -rn 'GITLAB_TOKEN ||' scripts/` returns none outside a doc comment.
- One case per helper family sets two different credentials and asserts the header that reached the stub — for the three module-level readers, the second credential is set after import. The families are: the identity bootstrap and reconciler, the cleanup pair, the label and schedule writers, the hook refresher, the two reports, and the access check.
- The cleanup pair's dry-run case: a token the read probe `403`s still fails the run; both sweeps' `archived=… failed=…` / `deleted=… failed=…` lines are unchanged.
- The report helpers' existing assertions (`compare failed: 403`, `no count: trace 404`) pass unchanged, and each report's own `Read` fallback for a network error is still covered.
- The client's paging tests, diffed: the assertions it matters for (rows, `pages`) are untouched, and any fixture restated to the real page size is visible in that diff rather than buried.
- The `docs/checks.md` diff, so a reader can see the row that replaces "Review" for the request shape, where pagination now lives, and why the shell helper is exempt; the guard check goes red in the same MR when one helper's local header is restored.

## Open decisions

None. The spec settles the home, the one stop rule, the cursor change and the migration order; the remaining choices — which level of the home each caller uses, and the names — are the developer's.
