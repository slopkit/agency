---
mr_iid: 253
---
# One request shape for the CI helpers' GitLab calls

## Problem Statement

[docs/checks.md](../../../docs/checks.md) names two homes for how this repository
talks to GitLab: [env.ts](../../../src/gitlab/env.ts) for the endpoint and the
credential, [http.ts](../../../src/gitlab/http.ts) for the REST call shape. Both
rows say the enforcement is "Review", and a review cannot see the call sites a
new helper adds. The previous janitor spec
([janitor-one-gitlab-endpoint-rule](../janitor-one-gitlab-endpoint-rule/SPEC.md))
moved the endpoint and then wrote this down as its own successor: "The helpers'
hand-rolled request, error, and pagination code. This spec moves the base URL
only; a later spec may move request shape."

Twelve CI helpers now resolve their endpoint through that one rule. Everything
after the endpoint is still their own:

- Ten build the auth header by hand. Four also spell `Accept`, four spell
  `Content-Type` beside a JSON body, and one varies it on a multipart avatar
  upload. `gitlabHeaders` is the home for it and knows the bearer scheme the
  console needs; no CI helper calls it.
- Nine spell the credential precedence as `GITLAB_TOKEN ||`
  `GITLAB_GROUP_ACCESS_TOKEN`. Two more carry a private variable list because
  they take an admin override (`KIT_ADMIN_TOKEN` in the identity bootstrap,
  `GITLAB_CLEANUP_TOKEN` in the cleanup run). `gitlabToken` is the rule, with a
  named `preferGroupToken` for the memory wiki, and one helper uses it.
- Three declare `REQUEST_TIMEOUT_MS = 30_000` and pass
  `AbortSignal.timeout(...)`. The shared request takes no signal, so the three
  helpers that reach it through `GitLabClient` have no abort today, and a helper
  that adopted the shared request would lose the one it has.
- Three hand-roll a `page=` walk and disagree about where the list ends: two stop
  on a short batch, one stops only on an empty page. The package's cursor walk
  (`x-next-page`) is private to the client class and bound to a project id, so a
  group-level listing cannot reach it.
- Each writes its own `"<verb>: <status> <body>"` failure line and decides which
  statuses mean "nothing here" instead of a failure.

The cost is the next change. A new CI job that reads or writes GitLab starts by
copying one of these helpers, because there is nothing smaller to import — the
documented home is either class-private or written for a session rather than a
pipeline. Changing the credential rule is nine edits plus two lists. Fixing a
walk is one edit in one script and a review that has to remember the other two.
The cleanup pair has already drifted once for this reason, which is why
[cleanup-group.ts](../../../scripts/cleanup-group.ts) exists.

## Solution

One module answers how this process talks to GitLab, past the endpoint: the
credential, the auth header, a request that can carry a timeout, name a failure
and tolerate a status, and a page walk over an absolute path. The CI helpers ask
it, and the client class uses the same walk instead of a private copy. A new
helper imports the shape rather than copying a neighbour. A credential, timeout
or stop-rule decision is one edit that reaches every job.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one shape and twelve call sites, no new dependency, no interface
  outside this package, and every step of the migration ships green inside the
  same merge request, so a second plan would buy nothing.

## User Stories

1. As the next person writing a CI job that calls GitLab, I want to import the
   request shape, so a new job cannot invent a fourth spelling of the credential,
   the header or the walk.
2. As a maintainer changing a credential or timeout rule, I want one edit to
   reach every helper, so two nightly jobs cannot disagree about which token they
   used or whether they abort.
3. As a reviewer, I want a listing's stop rule stated once, so two jobs that page
   the same group cannot end the list in different places.

## Implementation Decisions

- The request home stays [http.ts](../../../src/gitlab/http.ts), the row
  `docs/checks.md` already names, and the helpers use none of what it already
  takes: the caller's failure text, the statuses to tolerate, the parse mode and
  an injected fetch. It gains one thing, an optional timeout with a single named
  default, which replaces the three 30-second constants. The endpoint and
  credential rule stay in [env.ts](../../../src/gitlab/env.ts) and are called,
  not copied.
- Nothing new becomes a package export. A CI helper imports these modules by
  relative path, which is what it already does for the endpoint rule.
- The page walk leaves the client class for a function that takes an absolute
  path and the caller's page-query convention, so a group-level listing, a group
  member list and a project listing can share it. The class keeps its
  `{ items, pages }` answer and the methods that use it keep their signatures.
- One stop rule wins: a short or empty batch ends the walk, and so does an
  absent `x-next-page`. Two helpers already stop on a short batch and one stops
  only on an empty page, so the third pays one fewer request and no listing gains
  or loses rows.
- A cursor that is present but unusable, meaning not a number or below 1, is not
  a page-out. The walk throws with the call's own error text instead of ending on
  a guess, because ending there would drop rows from a report without saying so.
  This is the one deliberate behaviour change in the move: the client class stops
  quietly on such a cursor today.
- The listing row in `docs/checks.md` moves with the walk. It names the client
  class today, and after the move it must name the module a new helper imports,
  or the table sends the next helper back to the wrong place.
- An admin override keeps its own priority and is resolved by the helper that
  owns it: the shape accepts an already-resolved credential and does not rank
  variables.
- No job variable, exit code or trace line changes. A failure line keeps the
  verb of the call it came from, because that is how a red job is read.

## Testing Decisions

Observe the shape where it lives, and the helpers where their seam already is.

- The request home is the place to prove headers per scheme, a tolerated status,
  a body-less response, a timeout turn, and the walk's endings: a short batch, an
  empty batch, an absent cursor, and a cursor the walk cannot use, which fails
  rather than ending. Two of those behaviours already work and no test pins them
  (a tolerated status, a body-less response), so they gain their proof beside the
  timeout the module is about to grow.
- The client's existing tests that pin two joined pages keep asserting the same
  rows and the same page count through the moved walk. They are the contract that
  says the extraction changed no address.
- The helpers keep the seam they have — the shared fetch default, stubbed via
  `vi.stubGlobal("fetch", …)`, or an injected `fetch` where a helper takes one —
  and keep asserting the path they call. No helper gains a second seam.
- One case per helper family sets two different credentials and asserts the
  header that reached the stub, so a helper with its own precedence fails instead
  of quietly agreeing with itself.

Proof for the work: `npm run check:types`, `npm run lint` and `npm test` pass in
`devenv shell`; the client's paging tests are unchanged apart from their import;
and the one-home row in `docs/checks.md` names the test that now sees a new call
site.

## Migration order

Each step ships green, and no job's output changes mid-way.

1. Teach the request home the timeout, move the client's cursor walk out of the
   class with its tests, and pin the two request behaviours that already work and
   nothing checks: a tolerated status and a body-less response. Nothing else
   moves.
2. Move the three hand-rolled walks onto it, one helper per change, resolving
   their stop-rule difference at the first. Each keeps its error text.
3. Move the credential read in the helpers that spell the pair by hand, one
   helper per change. The two override lists move last and keep their order.
4. Move header construction and per-call response handling script by script,
   deleting each helper's local header function and timeout constant in the same
   change as its last call site, so no helper carries two credential reads.
5. Update `docs/checks.md` with what a new CI helper imports, what a review
   should now never see hand-built, and the pagination row's new home beside the
   request shape.

## Risks

- Three helpers resolve their token in a module-level constant that runs at
  import, so no test can vary it. Reading it at call time from the injected
  environment is part of the move, not a refactor to postpone.
- A job's failure line is what a person greps in a red pipeline. The shape must
  carry each helper's own verb and prefix, so no line loses the name of the thing
  it failed on; any wording that does change is named in the task MR.
- The cleanup pair takes a different credential, a read probe and its own
  timeout. Folding those into the shape must not make `--dry-run` green on a
  token that would fail the real run.
- Aborting a request is how a job avoids hanging a pipeline for the runner's
  limit. A shape without a timeout is a regression a stubbed test cannot see, so
  the timeout needs its own test at the home before any helper adopts it.
- A listing that answers a cursor the walk cannot use now fails its job where
  the copy it replaces ended quietly. That is deliberate, and it is the one place
  a shared walk can be worse than the copy: the step that adopts it runs the
  caller's own tests, and the failure line must name the call so a red pipeline
  says which listing stopped.

## Out of Scope

- The endpoint rule and its two modes, settled by the previous spec.
- The relay's own `/api/v4` appending and the console's OAuth requests: the
  console holds a bearer token no CI helper has, and the relay is a process, not
  a job.
- The `GitLabClient` interface: method names, arguments and return shapes stay
  as they are; only the private walk's home changes.
- Job variable blocks, schedules, cron definitions and the CI template's job
  list. The credential variables are read where they are read today.
- Retrying a failed request, and any change to which status means "nothing
  here" per endpoint.

## Further Notes

Measured on the default branch at 2026-11-24: twelve helpers resolve their
endpoint through the shared rule, ten build their own auth header, nine spell the
credential pair, three declare the same 30-second timeout, three hand-roll a page
walk with two stop rules between them, and three reach the shared request only
through the client class, one of which also hand-rolls a walk.

Rejected: a small wrapper per helper inside `scripts/`. It would still carry
twelve copies of the credential order and the page rule, which is the thing that
drifts.
