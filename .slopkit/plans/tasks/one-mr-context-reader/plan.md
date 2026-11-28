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

The same endpoint is mapped twice. `src/gitlab/client.ts:201` `fetchMrLabelEvents` and `src/agent-ci/preflight.ts:486` `fetchMrLabelEventsWithUsers` carry the same filter and the same projection, and only the second adds `user`. The narrow row feeds `getLabelEvents` in `src/tools/context.ts:46`, so the round budget (`src/gitlab/mr-history.ts` `countReviewTestRounds`, called from `src/tools/core/set-status.ts:118`, the console collector and the relay's task listing) sees label events without an actor, while the wake sees them with one. A new field is two edits and two consumers that can already differ — and neither mapping has a test at the read itself: `src/gitlab/client.test.ts` has no case for `fetchMrLabelEvents`, so the narrow projection is pinned only by its consumers' fixtures.

`src/gitlab/retry.ts` `withRetry` has exactly one production caller, `preflight.ts:467`. The client never retries; every tool read answers on its first attempt. The difference is deliberate — a tool fails fast, a wake outlasts an instance hiccup — and it is written down nowhere.

`docs/checks.md` names the one home for the REST call shape (`gitlabFetch`, `gitlabRequest`, `GITLAB_REQUEST_TIMEOUT_MS`), for pagination (`gitlabPages`), and for note and label-event time order (`byCreatedAt`, today in the preflight). The wake's reads bypass the first two: they spell `per_page` at each call site, use a plain `fetch` with no timeout, and have no way to say "one page only". `gitlabPages` today has a single caller, the client's private `pages` — an unbounded walk with no page cap. A third spelling of the same read is one convenience away.

The ordering rule is the other half of that seam: the notes read returns newest-first by calling `byCreatedAt`, which lives in the decision module the reader must not import. Moving the read without moving that helper either duplicates the comparator or leaves the reader depending on the thing it was split out of.

## In scope

- A reader, beside the GitLab client, that answers one merge request's context in one call: label events with their actor, the snapshot, the notes with their diff locations, the recent commits. It builds paths, never a request: the shared call shape and the shared page walk do the HTTP, the header, the timeout and the paging.
- The reader's interface carries how the credential is presented, not only its value. The console reads the same label-event stream as the signed-in person with an OAuth token that GitLab only accepts as `Authorization: Bearer`; a reader that knows only `PRIVATE-TOKEN` would turn the console's label events into a 401 the moment the client delegates to it. No call site changes the scheme it passes today.
- The reader's transport seam is an injected fetch, the same one the client's tests use.
- Patience is an explicit argument with no default of its own: a caller that passes none gets a single attempt. The wake passes its current policy — sixty attempts, a ten-minute cap, the transient set the retry module already holds. The policy's option set comes with it, so the retry cases inject the sleep and the clock instead of waiting ten real minutes.
- One label-event row, with the actor optional, one filter and one mapping for it, in a home that imports the shared request shape and neither the client nor the preflight. The tool-facing read projects the row down to `LabelEvent`, which keeps its shape, so the round budget's input is untouched. The client's `fetchMrLabelEvents(mrIid)` keeps its arguments and answer and gains its first tests at the read.
- The four reads stay as bounded as they are today: label events one page of a hundred, discussions one page of a hundred, commits eight, the snapshot one read. If the shared walk cannot carry a bound, the walk gains an optional page cap; the reader does not gain a second walk.
- The ordering rule keeps one home that both halves can import, so the notes read does not carry a second comparator and the checks row that names it moves with it.
- The preflight keeps only what it alone decides: the decision takes the four shapes as arguments and never imports the reader. Whatever wires the wake's gather to the reader is the one place that knows the policy and the reader.
- The wake's tests hand their stub to the reader instead of replacing the global fetch.
- Every failed read names what it read and carries the status and body, so the transient matcher still classifies a retry from the error's text.
- The checks map names where a merge request's context is read, so the next field's mapping has a stated home.

## Out of scope

- Which of `KIT_WEBHOOK_TOKEN` and `GITLAB_WEBHOOK_TOKEN` wins, and the four spellings of that gate — a config precedence plus a relay edit, not this reader.
- Reading more than one page of label events or discussions. Both stop at one page today and this work keeps that; raising it belongs to whoever owns the round budget.
- Prompt text and where it lives — a relay task is in flight on that. This work moves no prompt line.
- The CI helpers' request shape and the console's per-user bearer client: their own rules, already on the shared shape.
- Giving the client's methods a retry. Patience is the reader's argument; the tools keep failing fast.
- Renaming tool-facing methods, changing their arguments or their answers, or giving the round budget an actor.

## Behaviour deltas this work declares

- The three list reads now go through the shared walk, so they carry `page=1` explicitly where today they asked the path alone. Same rows; no caller reads the query.
- A failed label-event read through the client reports the article's line ("list label events on !N: 503 …") rather than today's "GitLab label events failed: 503 …". No consumer reads that text: the console and the sweep's caller swallow or discard it, and nothing greps it.
- An attempt that stops answering is aborted by the shared request budget instead of waiting on the HTTP client's own timeout. That is intended, and only if the wake's policy still treats the abort as worth waiting on; see the risk below.

## Risks and unknowns

**The shared request budget brings an abort the old raw fetch did not have.** `apiJson` called plain `fetch` with no signal, so a stalled connection was only ended by the HTTP client's own timeout — which the retry matcher recognises — and then retried. `gitlabFetch` aborts at the named budget, and that abort is a `TimeoutError` carrying no status and no network word, so today's transient set does not match it: the wake would surface a stall in thirty seconds where it used to outlast it. Check: under the wake's policy, a stub that aborts an attempt at the named budget is retried and the read still answers when the next attempt succeeds; with no policy it surfaces at once. Fallback: the classification is made where the policy lives — a status-bearing error by its status, a timeout abort by its kind — rather than by widening a regex in the shared request module.

**A shared walk silently reads more than the wake did.** `gitlabPages` follows `x-next-page` until a short page, and a reader that passes no bound turns a one-page wake read into an unbounded one. Check: a stub answers a full hundred rows and `x-next-page: 2`, and the gather still makes exactly one request to that path. Fallback: the bound is a required argument on the three list reads, not an optional convenience.

**"No patience" is not the absence of options.** `withRetry` already defaults to five attempts, so a reader that forwards an empty options object still retries. Check: a stub that fails once then succeeds, with no policy passed, shows one attempt and the failure surfaced. Fallback: the reader's policy type requires the attempt count, so the quiet default cannot be inherited.

**The failure's text is what decides a retry.** `gitlabRequest` throws `"<name>: <status> <body>"` and carries the status as a field, which `isTransientGitLabError` matches by number; a network blip arrives as `fetch failed` and matches the network pattern instead. Check: under the wake's policy, a `503` and a `fetch failed` are both retried, and neither is retried when the caller passes no policy. Fallback: if the new failure line drops the status number from its text, the classification is done from the error's field in the same place the policy lives.

**The console's read is the one that breaks silently.** The label-event stream is read with a bearer token from `relay/console/live.ts` and `relay/env-deps.ts`, and with a PAT from the tools and the documenter sweep. If the reader assumes one header, the console's column goes empty and the failure looks like an empty label history rather than an auth error. Check: a stub that answers `Authorization: Bearer` and rejects `PRIVATE-TOKEN` with 401 yields the same rows through the console's client path that it yields with a PAT through the tools'. The assertion is on the header the stub received, not on a status.

**The mapping's home can become an import cycle that typechecking accepts.** The client must import the row mapping once it stops owning it, so the mapping cannot live in a module that imports the client — and a type-only cycle still passes `check:types` while ordering the module graph differently at run time. Check: the module that owns the row mapping imports the shared request shape and nothing from the client or the preflight; the reader itself holds no import of the preflight.

**The ordering rule's home is the checks map's, not the preflight's.** The notes read answers newest-first through `byCreatedAt`, and `docs/checks.md` names that helper as the one home while placing it in the module the reader may not import. Either the helper moves and the row moves with it, or the reader writes a second comparator, which is the duplication this work removes. Check: notes arriving out of order are answered newest-first at the reader, the decision's own uses of the ordering are unchanged, and the checks row names the new home in the same diff.

**The projection the tools get is invisible to today's tests.** `LabelEvent` carries no actor, so dropping the actor from the tool-facing read changes nothing any assertion can see — and there is no case at the client read at all to notice a wrong projection. Check: a new case at the client's read pins the narrow rows for a stub that carries actors, and a case at the reader shows the wake's row carrying the actor the narrow row does not.

**Type imports cross the seam.** `LabelEventWithUser` and the snapshot/note/commit shapes are imported by the decision, the relay's `defaultPreflight` and the preflight's tests. They are not re-exported from `src/index.ts`, so the package surface is unaffected, but moving their home must leave every existing import resolving. Check: `npm run check:types` over `src` and `relay` after the move, with every existing import path still resolving. Fallback: the old module re-exports the shapes it used to define.

**The prompt task in flight shares the file.** A relay task on prompt text edits the same module. This work moves no prompt line and the plan keeps the prompt block where it is, so the two land in either order with a textual rebase rather than a semantic conflict. Check: the diff touches no prompt string.

## Dependencies

None. Spec !260 is merged and no other plan gates this. The relay task in flight on prompt text touches a different function inside the same module; this work changes no prompt line, so the two can land in either order.

## Approach

The reader lives beside `src/gitlab/client.ts` and composes the two homes `docs/checks.md` names: `gitlabRequest`/`gitlabFetch` for the call, `gitlabPages` for the walk. It takes the endpoint, the credential and how it is presented, the project and merge request, an injected fetch and an optional patience policy, and answers the four shapes together — the same four the gather step already fans out, so moving them changes nobody's answer.

The page walk gains an optional cap rather than a second implementation: the client's walk passes none and keeps reading to the end, the reader passes one for each list read and the cap is checked before a next page is built. Rejected: a bounded copy inside the reader, which is the third spelling the checks map exists to prevent.

The row type with the optional actor becomes the one mapping for that endpoint, in a module above both readers; the client's tool-facing method maps the same row down, so the actor is dropped once, in one place, and a new field is added once. Rejected: giving the client a patience option and having the preflight build a client — that makes the wake's read depend on the tools' client, and three of the four wake reads are not tool reads at all (diff locations, the actor, the recent commits).

The decision half does not move. It imports the shapes and keeps its current seam, so its table gains no fixture; the notes ordering it depends on keeps one home both halves import. Ship the reader with its mappings, its bound and the ordering home, then move the gather and its tests onto it, then delete the local helpers and the private retry policy, then the checks rows — each step green on its own. The developer owns the split into commits.

## Acceptance criteria

- A wake reads one merge request's context in one call, and everything it decides on is unchanged: the same label events with the actor that wrote each one, the same snapshot, the same notes with their diff locations newest-first, the same eight commits.
- A wake makes four reads and no more: one request for label events at a hundred, one for discussions at a hundred, one for commits at eight, one for the merge request — and none of them follows a next cursor.
- A person changing a wake decision reads that decision in a module with no fetch, no header, no page size and no retry policy in it, and the module that decides imports the reader's shapes, never the reader.
- A transient failure during a wake (a 5xx, a 429, a connection blip, a request that stops answering) is still waited on under the same ten-minute policy, and the wake's reads still see the same answers when GitLab recovers; a read made by any other caller fails on its first attempt.
- A caller that passes no patience waits once, even though the retry helper has its own default.
- A failed read names what it read and carries the status and body, and the wake retries a read exactly when that failure is transient.
- The actor on a label event has one definition: the wake, the tools, the console and the round budget read the same filter and the same mapping, and a new field on that row is one edit.
- The tool-facing label-event answer keeps today's shape and rows and works with the bearer token the console holds, so a merge request's round count is the same number before and after, from both readers and both credentials.
- The notes' newest-first order has one home that both halves import.
- The checks map names where a merge request's context is read, where a new field on it is mapped, and where the time order lives.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` pass in `devenv shell`, with each tail in the MR.
- Reader cases at the injected fetch: one per row mapping; the bounded case (a full page announcing a next cursor yields exactly one request for label events, discussions and commits); the ordering case (out-of-order notes answer newest-first); the patience pair (a `503` retried under the wake's policy with injected sleep and clock, and the same `503` surfaced at once with no policy); the networking pair (`fetch failed` retried under the policy; a stalled attempt aborted at the shared budget retried under the policy and surfaced with no policy); a failure line naming the read with its status and body.
- A case at the client's label-event read: a stub carrying actors answers the narrow rows with no actor, and a stub that accepts only `Authorization: Bearer` answers the same rows through a bearer-configured client — the console's path.
- The wake's cases assert the four requests by URL and query (`per_page=100`, `per_page=100`, `per_page=8`, none on the snapshot), the header each request carried, and the resolved prompt rows, at the injected seam; the diff shows the cases no longer set `globalThis.fetch`.
- `grep -rn 'withRetry\|gitlabHeaders\|fetch(' src/agent-ci/preflight.ts` returns nothing, and the ten-minute policy is written in one place: the gather step that hands the reader its patience.
- A round-count case reads the same stubbed label events through the tool-facing path and through the wake's reader and reports the same count, so the projection is proven, not assumed.
- The `docs/checks.md` diff, so a reader sees the rows that name where a merge request's context is read, where its fields are mapped, and where the time order lives.
- The declared deltas above are visible in the diff: the `page=1` on the three list paths, the failure line's prefix, and the abort budget named once.

## Open decisions

None. The spec settles the home, patience as an argument, one mapping rather than two, the bounds, and that the decision does not move; the names and the commit split are the developer's.
