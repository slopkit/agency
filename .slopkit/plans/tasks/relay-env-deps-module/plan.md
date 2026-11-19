---
title: refactor: give the relay's environment-bound dependencies their own module
kind: task
mr_iid: 237
---
`relay/server.ts` answers GitLab webhooks and also held every production side effect the handler can inject: the nineteen exports that back `RelayDeps` — seventeen functions, one process-lifetime `Set` (`ciCapNotified`), and the missing-runtime string. This MR moves them into `relay/env-deps.ts` unchanged.

## Problem

`relay/server.ts` was 2293 lines and the most-edited file in the repository (78 commits in the last three months). Two unrelated reasons to edit it shared one diff: a route or webhook stage changes, and a GitLab endpoint, token rule or runtime call changes. The `RelayDeps` interface already says which side effects exist; its implementations sat in the HTTP module, 200 lines below the request reader. `RelayDeps` is also the only seam tests use, so the boundary already existed — only its home was wrong.

## What changes

- New `relay/env-deps.ts`: `MISSING_RUNTIME`, `resolveClient`, `makeTrigger`, `defaultEnsureWebhook`, `defaultReadSubscriptions`, `defaultPromptOperator`, `defaultSyncPushFromRef`, `defaultFindMergedMrByCommit`, `defaultPostCommitNote`, `defaultPostRelayNote`, `gitlabForProject`, `ciCapNotified`, `ciCapKey`, `defaultReadMr`, `defaultWriteMrLabels`, `defaultRecordSession`, `defaultReadMrPipelines`, `defaultReadOpenJanitorMrs`, `defaultPreflight` — moved verbatim. Four of them are not `RelayDeps` fields: `MISSING_RUNTIME` is a string, `ciCapNotified` is a process-lifetime `Set`, `ciCapKey` is a pure key formatter, and the rest are helpers.
- `relay/server.ts` imports them. The move, plus the main branch's janitor-sweep work that the merge carries, leaves the file at 2031 lines and 15 exports, all of them its own. The wiring (`deps.x ?? defaultX`), `dispatchDocumenterForDirectPush`, `wipeWork`, `handleAgentWebhook`, request reading and route bodies stay.
- The merge with `main` brings the post-merge janitor sweep: `maybeSweepJanitorAfterRefactorMerge`, `janitorSweepsDispatched` and `resetJanitorSweeps` stay in `relay/server.ts` because they decide what the handler does, while the GitLab read they added, `defaultReadOpenJanitorMrs`, joins the other defaults in `relay/env-deps.ts`. Main's `gitlabHeaders` change to the two call sites left in `server.ts` is carried as-is.
- The temporary re-export of `makeTrigger` and `defaultRecordSession` from `relay/server.ts` was dropped: `relay/server.test.ts` imports both from `./env-deps.ts` now, and nothing else in the repository reached them by the old address.
- The one internal signature change: `resolveClient` and `defaultPromptOperator` take `{ client?: RuntimeApi }` instead of `RelayDeps`. They only read `deps.client`; every existing call site still type-checks because `RelayDeps` is assignable to it. No runtime effect.
- `relay/Dockerfile` copies the new module; `docs/checks.md` gains the row naming this home. `relay/dockerfile.test.ts` scans the imports of both startup modules, so a module either one loads and the image forgets fails the test instead of the pod.

## Behavior deltas

None from this MR. The moved bodies are byte-identical apart from added `export` keywords and the narrowed parameter type above; the relay's routes, replies, log lines, GitLab calls and runtime requests are unchanged. `ciCapNotified` is still one process-lifetime set — it moved with the code that reads it. The janitor sweep is main's behaviour, merged in, not a change this branch makes.

## Acceptance criteria

- `relay/env-deps.ts` holds every environment-bound `RelayDeps` default that `createRelayHandler` wires; `relay/server.ts` holds the handler, routes, and the composition that needs them. Defaults that live outside this module — `notifyFailure`, `transcripts`, `resolveClone`, `consumeColdStart`, `markColdStartHint`, `isOperatorActor`, `createProjectPipeline`, `eventLog`, `consoleHandler`, `sleep` — keep their current homes.
- No import path outside `relay/` moves; the only in-repo import sites, `relay/server.ts` and `relay/server.test.ts`, were updated in this MR.
- `npm run check:types`, `npm run lint`, `npm test` pass in `devenv shell`, and the relay image's copy list covers every module `server.ts` and `env-deps.ts` import (`relay/dockerfile.test.ts`).

## Proof

Ran in the project's dev shell (`devenv shell -- …`):

- before the merge: `npm ci`; `npm run check:types` 0 warnings / 0 errors (316 files); `npm test` 139 files / 1737 tests passed.
- after the merge: `npm run check:types` 0 / 0 (321 files); `npx vitest run` 141 files / 1766 tests passed.
- `relay/dockerfile.test.ts` failed until `relay/env-deps.ts` was added to the `COPY` list, then passed; it now also fails on an import added to `env-deps.ts` for a module the image does not copy.
- both modules load under `node --experimental-strip-types`: `env-deps` exports 19 names (17 functions, one `Set`, one string), `server` exports 15, and within `relay/` `env-deps` imports only `./dispatch.ts` and `./observability.ts`, so no cycle.

## Deliberately left alone

- The relay route/webhook handler seams: already specced in `relay-handler-seams` (!171), which keeps these defaults in place; this move is what leaves that spec one job instead of two.
- `fetchPreviousNoteAuthor` and `createProjectPipeline`: not environment-bound (they take the URL and token explicitly), and !229 already touches the first one.
- `templates/child/` vs `project-template/`, and the three `scripts/*` admin helpers with their own `setApiFetch` seam: recorded, not worth a second MR this run.
