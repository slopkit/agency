---
title: One reader for a merge request's context
status: "status::draft"
kind: task
spec: janitor-one-mr-context-reader
source_mr_iid: 260
split_from_mr_iid: 260
mr_iid: 266
---
# One reader for a merge request's context

**Outcome:** a wake's four reads of one merge request — label events with the actor that wrote each one, the snapshot, the discussions with their diff locations, the recent commits — are one call to one reader that builds no request of its own. The preflight that consumes them contains no HTTP, no page size and no retry policy. The actor on a label event is defined once, so the wake, the tools, the console and the round budget cannot disagree about it, and the wake's ten minutes of patience are an argument sitting beside the read where they are spent.
**Spec:** `.slopkit/specs/janitor-one-mr-context-reader/SPEC.md` (spec MR !260, merged).

## Problem and evidence

`src/agent-ci/preflight.ts` is 618 lines today and holds both halves of a wake: the decision table (role resolution, the latch, the note filter, the prompt block) and the transport that feeds it. The transport is `apiJson` at line 463 — a URL builder, a header, and a 60-attempt / ten-minute retry policy — reached by four exported fetchers below it. Nothing in the decision half touches `fetch`.

The same endpoint is mapped twice. `src/gitlab/client.ts:201` `fetchMrLabelEvents` and `src/agent-ci/preflight.ts:486` `fetchMrLabelEventsWithUsers` carry the same filter and the same projection, and only the second adds `user`. The narrow row feeds `getLabelEvents` in `src/tools/context.ts:46`, so the round budget (`src/gitlab/mr-history.ts` `countReviewTestRounds`, called from `src/tools/core/set-status.ts:118`, the console collector and the relay's task listing) sees label events without an actor, while the wake sees them with one. A new field is two edits and two consumers that can already differ.

`src/gitlab/retry.ts` `withRetry` has exactly one production caller, `preflight.ts:467`. The client never retries; every tool read answers on its first attempt. The difference is deliberate — a tool fails fast, a wake outlasts an instance hiccup — and it is written down nowhere.

`docs/checks.md` lines 70–72 name `src/gitlab/http.ts` as the one home for the REST call shape (`gitlabRequest`) and for pagination (`gitlabPages`). The wake's reads bypass both: they spell `per_page` at each call site and have no way to say "one page only". `gitlabPages` today has a single caller, the client's private `pages` — an unbounded walk with no page cap. A third spelling of the same read is one convenience away.

## In scope

- A reader, beside the GitLab client, that answers one merge request's context in one call: label events with their actor, the snapshot, the notes with their diff locations, the recent commits. It builds paths, never a request: the shared call shape and the shared page walk do the HTTP, the header, the timeout and the paging.
- The reader's transport seam is an injected fetch, the same one the client's tests use.
- Patience is an explicit argument with no default of its own: a caller that passes none gets a single attempt. The wake passes its current policy — sixty attempts, a ten-minute cap, the transient set the retry module already holds. No call site's timing changes.
- One label-event row, with the actor optional, one filter and one mapping for it. The tool-facing read projects the row down to `LabelEvent`, which keeps its shape, so the round budget's input is untouched.
- The four reads stay as bounded as they are today: label events one page of a hundred, discussions one page of a hundred, commits eight, the snapshot one read. If the shared walk cannot carry a bound, the walk gains an optional page cap; the reader does not gain a second walk.
- The preflight keeps only what it alone decides and imports the reader's shapes, never the reader.
- The wake's tests hand their stub to the reader instead of replacing the global fetch.
- Every failed read names what it read and carries the status and body, so the transient matcher still classifies a retry from the error's text.
- The checks map names where a merge request's context is read, so the next field's mapping has a stated home.

## Out of scope

- Which of `KIT_WEBHOOK_TOKEN` and `GITLAB_WEBHOOK_TOKEN` wins, and the four spellings of that gate — a config precedence plus a relay edit, not this reader.
- Reading more than one page of label events or discussions. Both stop at one page today and this work keeps that; raising it belongs to whoever owns the round budget.
- Prompt text and where it lives — a relay task is in flight on that. This work moves no prompt line.
- The CI helpers' request shape and the console's per-user bearer client: their own rules, already on the shared shape.
- Giving the client's methods a retry. Patience is the reader's argument; the tools keep failing fast.
- Renaming tool-facing methods, changing their arguments or their answers.

## Risks and unknowns

**A shared walk silently reads more than the wake did.** `gitlabPages` follows `x-next-page` until a short page, and a reader that passes no bound turns a one-page wake read into an unbounded one. Check: a stub answers a full hundred rows and `x-next-page: 2`, and the gather still makes exactly one request to that path. Fallback: the bound is a required argument on the three list reads, not an optional convenience.

**"No patience" is not the absence of options.** `withRetry` already defaults to five attempts, so a reader that forwards an empty options object still retries. Check: a stub that fails once then succeeds, with no policy passed, shows one attempt and the failure surfaced. Fallback: the reader's policy type requires the attempt count, so the quiet default cannot be inherited.

**The failure's text is what decides a retry.** `gitlabRequest` throws `"<name>: <status> <body>"` and carries the status as a field, which `isTransientGitLabError` matches by number; a network blip arrives as `fetch failed` and matches the network pattern instead. Check: under the wake's policy, a `503` and a `fetch failed` are both retried, and neither is retried when the caller passes no policy. Fallback: if the new failure line drops the status number from its text, the classification is done from the error's field in the same place the policy lives.

**The bound and the walk's short-batch rule must agree.** A page cap that still asks page two when the first page is short-served would both waste a request and change the answer's size. Check: a stub serving fewer rows than `per_page` with a next cursor set yields one request and the rows it served. Fallback: none — the cap stops before the next request is built.

**The projection the tools get is invisible to today's tests.** `LabelEvent` carries no actor, so dropping the actor from the tool-facing read changes nothing any assertion can see — which is also why a wrong projection would survive. Check: the client's label-event tests keep asserting the same rows after the mapping moves, and one case shows the wake's row carrying an actor the client's row does not. Fallback: if the moved mapping cannot reproduce the narrow rows exactly, the narrow answer keeps its own projection at the client and the plan says why.

**Type imports cross the seam.** `LabelEventWithUser` and the snapshot/note/commit shapes are imported by the decision, the relay's `defaultPreflight` and several tests. Moving their home must leave them importable, or the change becomes a rename with no behaviour gain. Check: `npm run check:types` over `src` and `relay` after the move, with every existing import path still resolving. Fallback: the old module re-exports the shapes it used to define.

## Dependencies

None. Spec !260 is merged and no other plan gates this. The relay task in flight on prompt text touches a different function inside the same module; this work changes no prompt line, so the two can land in either order.

## Approach

The reader lives beside `src/gitlab/client.ts` and composes the two homes `docs/checks.md` names: `gitlabRequest`/`gitlabFetch` for the call, `gitlabPages` for the walk. It takes the endpoint, the credential, the project and merge request, an injected fetch and an optional patience policy, and answers the four shapes together — the same four the gather step already fans out, so moving them changes nobody's answer.

The page walk gains an optional cap rather than a second implementation: the client's walk passes none and keeps reading to the end, the reader passes one for each list read. Rejected: a bounded copy inside the reader, which is the third spelling the checks map exists to prevent.

The row type with the optional actor becomes the one mapping for that endpoint; the client's tool-facing method maps the same row down, so the actor is dropped once, in one place, and a new field is added once. Rejected: giving the client a patience option and having the preflight build a client — that makes the wake's read depend on the tools' client, and three of the four wake reads are not tool reads at all (diff locations, the actor, the recent commits).

The decision half does not move. It imports the shapes and keeps its current seam, so its table gains no fixture. Ship the reader with its mappings and its bound, then move the gather and its tests onto it, then delete the local helpers and the private retry policy, then the checks row — each step green on its own. The developer owns the split into commits.

## Acceptance criteria

- A wake reads one merge request's context in one call, and everything it decides on is unchanged: the same label events with the actor that wrote each one, the same snapshot, the same notes with their diff locations newest-first, the same eight commits.
- A wake makes four reads and no more: one request for label events at a hundred, one for discussions at a hundred, one for commits at eight, one for the merge request — and none of them follows a next cursor.
- A person changing a wake decision reads that decision in a module with no fetch, no header, no page size and no retry policy in it.
- A transient failure during a wake (a 5xx, a 429, a connection blip) is still waited on under the same ten-minute policy, and the wake's reads still see the same answers when GitLab recovers; a read made by any other caller fails on its first attempt.
- A caller that passes no patience waits once, even though the retry helper has its own default.
- A failed read names what it read and carries the status and body, and the wake retries a read exactly when that failure is transient.
- The actor on a label event has one definition: the wake, the tools, the console and the round budget read the same filter and the same mapping, and a new field on that row is one edit.
- The tool-facing label-event answer keeps today's shape and rows, so a merge request's round count is the same number before and after, from both readers.
- The checks map names where a merge request's context is read and where a new field on it is mapped.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass in `devenv shell`, with each tail in the MR.
- Reader cases at the injected fetch: one per row mapping; the bounded case (a full page announcing a next cursor yields exactly one request for label events, discussions and commits); the patience pair (a `503` retried under the wake's policy with injected sleep and clock, and the same `503` surfaced at once with no policy); the network blip (`fetch failed`) retried under the policy; a failure line naming the read with its status and body.
- The wake's cases assert the four requests by URL and query (`per_page=100`, `per_page=100`, `per_page=8`, none on the snapshot), and the resolved prompt rows, at the injected seam; the diff shows the cases no longer set `globalThis.fetch`.
- `grep -rn 'withRetry\|gitlabHeaders' src/agent-ci/preflight.ts` returns nothing, and the ten-minute policy is written in one place: the step that wires the wake's gather.
- The client's label-event tests pass unchanged, and one new case shows the wake's row carrying an actor while the tool-facing row does not.
- A round-count case reads the same stubbed label events through the tool-facing path and through the wake's reader and reports the same count, so the projection is proven, not assumed.
- The `docs/checks.md` diff, so a reader sees the row that names where a merge request's context is read.

## Open decisions

None. The spec settles the home, patience as an argument, one mapping rather than two, the bounds, and that the decision does not move; the names and the commit split are the developer's.
