---
title: refactor: give the relay's environment-bound dependencies their own module
kind: task
mr_iid: 237
---
`relay/server.ts` answers GitLab webhooks and also held every production side effect the handler can inject: the nineteen exports that back `RelayDeps` — seventeen functions, one process-lifetime `Set` (`ciCapNotified`), and the missing-runtime string. This MR moves them into `relay/env-deps.ts` unchanged.

## Problem

`relay/server.ts` was 2293 lines and the most-edited file in the repository (78 commits in the last three months). Two unrelated reasons to edit it shared one diff: a route or webhook stage changes, and a GitLab endpoint, token rule or runtime call changes. The `RelayDeps` interface already says which side effects exist; its implementations sat in the HTTP module, 200 lines below the request reader. `RelayDeps` is also the only seam tests use, so the boundary already existed — only its home was wrong.

## What changes

- New `relay/env-deps.ts`: `MISSING_RUNTIME`, `resolveClient`, `makeTrigger`, `defaultEnsureWebhook`, `defaultReadSubscriptions`, `defaultPromptOperator`, `defaultSyncPushFromRef`, `defaultPostRelayNote`, `gitlabForProject`, `ciCapNotified`, `ciCapKey`, `defaultReadMr`, `defaultReadProjectPath`, `defaultReadMrLabelEvents`, `defaultWriteMrLabels`, `defaultRecordSession`, `defaultReadMrPipelines`, `defaultReadOpenJanitorMrs`, `defaultPreflight` — moved verbatim. Four of them are not `RelayDeps` fields: `MISSING_RUNTIME` is a string, `ciCapNotified` is a process-lifetime `Set`, `ciCapKey` is a pure key formatter, and the rest are helpers.
- `relay/server.ts` imports them. The move, plus the main-branch work the merge carries (prompts, the silence detector, the re-drive path, the janitor sweep), leaves the file at 2294 lines and 15 exports, all of them its own. The wiring (`deps.x ?? defaultX`), `ensureWebhookOnce`, `maybeSweepJanitorAfterRefactorMerge`, `wipeWork` and `handleAgentWebhook`, request reading and route bodies stay.
- Two defaults that arrived with main's work joined the module in the same pass — `defaultReadProjectPath` and `defaultReadMrLabelEvents` — and two older ones left because main removed their callers: `defaultFindMergedMrByCommit` and `defaultPostCommitNote`.
- The temporary re-export of `makeTrigger` and `defaultRecordSession` from `relay/server.ts` was dropped: `relay/server.test.ts` imports both from `./env-deps.ts` now, and nothing else in the repository reached them by the old address.
- The one internal signature change: `resolveClient` and `defaultPromptOperator` take `{ client?: RuntimeApi }` instead of `RelayDeps`. They only read `deps.client`; every existing call site still type-checks because `RelayDeps` is assignable to it. No runtime effect.
- `relay/Dockerfile` copies the new module; `docs/checks.md` gains the row naming this home. `relay/dockerfile.test.ts` walks `server.ts`'s local imports into `env-deps.ts` and fails when the image is missing a module either one loads.

## Behavior deltas

None from this MR. The moved bodies are byte-identical to their `main` versions apart from added `export` keywords and the narrowed parameter type above; the relay's routes, replies, log lines, GitLab calls and runtime requests are unchanged. `ciCapNotified` is still one process-lifetime set — it moved with the code that reads it. Everything else in the branch is main's own work, merged in.

## Acceptance criteria

- `relay/env-deps.ts` holds every environment-bound `RelayDeps` default that `createRelayHandler` wires from it; `relay/server.ts` holds the handler, routes, and the composition that needs them. Defaults that live outside this module — `notifyFailure`, `transcripts`, `resolveClone`, `consumeColdStart`, `markColdStartHint`, `isOperatorActor`, `createProjectPipeline`, `eventLog`, `consoleHandler`, `sleep` — keep their current homes.
- No import path outside `relay/` moves; the only in-repo import sites, `relay/server.ts` and `relay/server.test.ts`, were updated in this MR.
- `npm run check:types`, `npm run lint`, `npm test` pass in `devenv shell`, and the relay image's copy list covers every module `server.ts` loads (`relay/dockerfile.test.ts`).

## Proof

Ran in the project's dev shell (`devenv shell -- …`) on the merged tree:

- `npm run check:types` — 0 warnings / 0 errors; `npm run lint` — 0 / 0.
- `npx vitest run` — 159 files / 2070 tests passed.
- `relay/dockerfile.test.ts` failed until `relay/env-deps.ts` was added to the `COPY` list, then passed; it also fails on an import added to `env-deps.ts` for a module the image does not copy.
- every moved function compares identical to its `main` version apart from the added `export` and the narrowed seam; `env-deps` exports 19 names (17 functions, one `Set`, one string) and `server` exports 15.

## Deliberately left alone

- The relay route/webhook handler seams: already specced in `relay-handler-seams` (!171), which keeps these defaults in place; this move is what leaves that spec one job instead of two.
- `fetchPreviousNoteAuthor` and `createProjectPipeline`: not environment-bound (they take the URL and token explicitly), and !229 already touches the first one.
- `templates/child/` vs `project-template/`, and the three `scripts/*` admin helpers with their own `setApiFetch` seam: recorded, not worth a second MR this run.
