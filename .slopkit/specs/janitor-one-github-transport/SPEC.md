---
title: One GitHub request shape for the hosted ownership check
kind: spec
mr_iid: 372
---
# One GitHub request shape for the hosted ownership check

Survey finding, 2026-12-21, on main `b0483307`. Rescoped 2026-12-23 from the Octokit SDK adoption to the shared-module fix, per the note on !372.

## Problem Statement

The GitHub side of this package has two request shapes. The shared [GitHub request module](../../../src/github/http.ts) builds the auth header, the API version, the thirty-second timeout, the error line, the `Link` page walk capped at fifty pages and the GraphQL call. The hosted account ownership check in [ownership.ts](../../../src/tenants/ownership.ts) spells its own auth headers, its own `Link` parser, its own paginated walk and its own rate-limit rule. It was written that way because a failed shared request carries only a status and no response headers, so the shared module cannot say whether a 403 was a rate limit.

That second copy is a cost already paid. A plain 403 or 404 means "not an owner", and a 429 or a rate-limited 403 must throw so the route answers 503; the rule that tells them apart lives in the ownership check only. The same `Link` parser now exists twice in the package. A change to the GitHub header, failure line or pagination rule reaches one copy and misses the other.

## Solution

The shared GitHub request module owns the one rate-limit rule and keeps the failed answer's headers on its error. The hosted account ownership check makes its membership read through the shared request shape and deletes its own headers, `Link` parser, page walk and rate-limit rule. No new dependency, lockfile change or layer hash refresh.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: two modules behind an existing seam and their tests, no new dependency, one coherent change; the janitor's direct refactor lane can carry it if the spec is closed instead.

## User Stories

1. As a maintainer of the hosted account check, I want its membership reads to use the shared GitHub request shape, so headers, pagination and the failure line exist once.
2. As whoever changes how a rate-limited GitHub answer is handled, I want the one rule in the shared request module, so a rate-limited 403 reaches every GitHub caller and not only the ownership check.
3. As a maintainer adding a GitHub call, I want a failed request to carry its response headers, so I can read a GitHub header without building my own request.
4. As a reviewer, I want the duplicate `Link` parser gone and no new packages in the lockfile, so the change removes code instead of adding a transport.

## Implementation Decisions

- Keep the hand-written GitHub request shape in the shared module. No package is added to the manifest or lockfile, and neither layer's `npmDepsHash` changes. The App auth module and the rest of the request module are untouched.
- The status-carrying error keeps its class, `status` and constructor arguments, and carries the failed response's headers. Header names resolve case-insensitively, so the rule can read `x-ratelimit-remaining` and `retry-after` as GitHub sends them. A caller constructing or reading the error with only a message and a status keeps working.
- The shared module gains one rate-limit rule over a failed answer: a 429, or a 403 with `x-ratelimit-remaining` at zero or a `retry-after` header, is a rate limit. Any other 403 is not. Every GitHub caller asks that rule instead of reading response headers itself.
- The shared page walk gains one way to end on a tolerated status and return the items already collected, because the membership listing treats a 403 or 404 on any page as "no more orgs", first page or later. A rate-limited 403 throws before the tolerated-status check. The walk keeps its fifty-page cap, `per_page=100` default and explicit page size, and it still parses `Link` in one place.
- The membership listing shares the fifty-page cap for the first time; it was unbounded before. The second declared behaviour delta is a 200 answer whose body is not JSON: the ownership check used to throw its own JSON parse error, and through the shared module it counts as an empty page, as any non-array page body already did. No account in a real organization list reaches fifty pages of a hundred, and the alternative to both is a second walk.
- `ownedAccounts` keeps its arguments, its injected fetch and its answer: a map by numeric id of the signed-in person's own account, from the lowercased username when the user id is a positive safe integer, and every organization membership whose state is active and whose role is admin, keyed by the organization's numeric id with its lowercased login. It makes one shared page walk over the membership path with the tolerated statuses 403 and 404, so a first- or later-page 403 or 404 keeps the accounts already found, an id-less membership is skipped, and no call is made for the user's own account. A rate-limited 403 or 429 throws `GitHub membership check: rate limit (HTTP <status>)`, and any other failed answer throws `GitHub membership check: HTTP <status>`. Both failure texts stay as they are today.
- The duplicate auth header builder, the duplicate `Link` parser and the duplicate walk in the ownership check are deleted. The ownership module's comment points at the shared rule for the "not an owner" versus "try again later" split instead of restating the headers.

## Testing Decisions

- The ownership tests keep their injected fetch seam and their answers: the user's own account mapped by id from the lowercased username without a call, an active admin org, a member-only org and a pending admin dropped, an id-less membership dropped, a plain 403 or 404 on the first page leaving only the user, a 502 carrying `HTTP 502`, a 429, a 403 with the remaining limit at zero, a 403 with `retry-after`, a plain 403 with remaining 4999 staying "no orgs", and a two-page listing. One case is added: a later page answering 403 or 404 keeps the orgs from the earlier page.
- The shared module's rate-limit rule is tested at its home, with 429, 403 remaining 0, 403 retry-after, plain 403 and 403 remaining 4999. Its error test asserts the status, the message line and the headers on a failed answer.
- The shared page walk is tested for ending on a tolerated status after an earlier page and for still throwing on a rate-limited 403. The existing pagination and GraphQL tests stay as they are.
- The forge tests and fake fetch stay unchanged, because the hand-written module keeps its header set, JSON parsing and error line.
- Proof for the work: `npm run check:types`, `npm run lint` and `npm test` in `devenv shell`; the diff has no change to the package manifest, lockfile or either layer's `npmDepsHash`; and a search for a `Link` parser or GitHub auth header outside the shared request module and the webhook HMAC finds nothing in the ownership check.

## Out of Scope

- Adopting the Octokit SDK (`@octokit/core`, `@octokit/plugin-paginate-rest`, `@octokit/auth-app`), the package manifest, the lockfile and both layer hashes. The App auth module stays as it is.
- The GitHub OAuth code and refresh exchange, which posts form-encoded to the web host outside the API base, and webhook signature verification, which keeps its HMAC check.
- The Forge port, GitHub label mapping and webhook event conversion.
- The GitLab client and its request shape. This change adds no scan rule for GitHub; a scan can follow once the second copy is gone.
- No new GitHub endpoint, permission, token scope or retry policy.
- The other survey findings (the duplicated conversation create path, the scheduler's day and token expressions, the report script's hand-written YAML and glob scan) are separate work.

## Further Notes

Rejected: adopting the official Octokit SDK behind the existing helper interface. The package code was read on 2026-12-21 (`@octokit/core` 7.0.8, `@octokit/plugin-paginate-rest` 16.0.0, `@octokit/auth-app` 8.3.1) and the adapter would still own almost everything: the `Bearer`, accept and API-version headers (core ignores constructor headers and sends its own token scheme), a fresh per-request timeout (no package has one), the fifty-page cap and page-size default (the pagination plugin follows `Link` unbounded), the error line, the installation lookup (auth-app requires an installation id), the token refresh window and shared mint (auth-app's default cache is 59 minutes from mint and has no injectable clock), and the enterprise GraphQL URL. The SDK would replace about fifteen lines of JWT signing, the `Link` parser and a thin wrapper, in exchange for 21 new packages, two layer hash refreshes and rewritten forge and auth tests. The actual defect was the second request shape in the ownership check, fixed here with no dependency.
