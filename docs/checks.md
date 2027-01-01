# Checks: lint and typecheck

Both static checks run through oxlint. There is no `tsc` step and no ESLint config.

| Command | What it runs | What it covers |
| --- | --- | --- |
| `npm run lint` | `oxlint --type-aware` | Correctness rules plus the rules in `.oxlintrc.json` |
| `npm run check:types` | `oxlint --type-aware --type-check` | The same lint plus type-sensitive rules from `oxlint-tsgolint` |
| `npm test` | `vitest run` | Unit tests |

`check:types` is the superset, so run it before pushing. `lint` is the faster inner loop.

CI runs both in the `test-node` job of `.gitlab-ci.yml`, along with `npm ci` and `npm test`. A
finding on either command fails that job.

On a merge request, `test-node` merges its target branch into the checkout before it installs
anything (`scripts/ci-merge-target.sh`), so the checks run on the tree the merge would produce rather
than the branch tip. That is what catches a change that is green alone and duplicates a block from
`main` — the merge GitLab would make without a conflict and nobody's pipeline would examine. A real
conflict fails the job and names the paths; nothing is resolved. On a default-branch or scheduled
pipeline there is no target, and the step prints `gate: merge=skipped` and returns.

On the default branch the gate runs on every non-schedule push, whatever the push touched. On a
branch pipeline `changes:` compares the push with the previous commit on the branch, so a
markdown-only merge tested nothing: pipeline `17412` went green five minutes after `17411` had caught
`main` failing to typecheck, and the green one is the pipeline a reader sees. Only this check runs
unconditionally: `flake-checks`, `test-integration-main`, `publish-agents` and `publish-chromium` keep
their path gates, because they are expensive and a break in a type lives in this one. The jobs that
do run on every non-schedule `main` push beside it are not checks — `deploy`, `pipeline-scope` and
`kit:assert-secrets`. `deploy` needs this job, so a docs-only push to `main` waits roughly 40 to 150
seconds for the gate, and a typecheck failure on `main` blocks that pipeline's deploy instead of
shipping.

A merge request from a fork names its upstream with `CI_MERGE_REQUEST_TARGET_REMOTE` (default
`origin`). A shallow checkout that shares no history with the target is unshallowed once, and a
branch with no common history fails the job instead of falling back to the branch tip.

Every line the step writes starts with `gate:`: `merge=ok target=… target_sha=… base=…` on success,
`merge=skipped source=… (not a merge request pipeline)` on the default branch, and `ERROR …` before a
non-zero exit. A conflict lists its paths as `gate:   conflict <path>` under the `ERROR` line. The
step's own git commands — `git status --short` on a refusal that names no conflict, and the
`git merge --abort` that follows — print as git prints them, without the prefix.

## Rules that carry a decision

`.oxlintrc.json` holds the whole config. Defaults do the rest.

Constructor parameter properties are an error. The CLIs run
under `node --experimental-strip-types`, which erases types without transforming them, so a
parameter property would never assign the field. Write the field and the assignment out.

An async callback nobody awaits fails the build. `no-floating-promises`, `require-await`,
`no-misused-promises` and `unbound-method` are all on. Test files turn off `require-await` and
`unbound-method` for async Vitest mocks.

`no-base-to-string` is off. GitLab webhook payloads arrive as `Record<string, unknown>` and
`String()` coercion is the normalizer we want there, so `escape` and template interpolation need no
casts. `no-explicit-any` and `ban-ts-comment` are off as well. `no-empty` allows an empty `catch`,
for probes where failing is the answer.

`ignorePatterns` skips `node_modules/`, `dist/` and the built `gitlab-overlay/overlay/`.

## Rules the linter cannot check

Some duplicates pass every rule, so they are kept in one file by hand rather than by CI.

| Concern | One home | Enforced by |
| --- | --- | --- |
| Caught-value text | `src/errors.ts` — `errorMessage` | Review |
| GitLab endpoint and token rules | `src/gitlab/env.ts` — `gitlabApiUrl`, `gitlabToken` | Review |
| Which forge an environment names (`KIT_FORGE`) | `src/forge/from-env.ts` — `forgeKindFromEnv`, `forgeFromEnv`, `forgeTokenFromEnv` | Review |
| GitLab REST call shape | `src/gitlab/http.ts` — `gitlabFetch`, `gitlabRead`, `gitlabRequest`, `GitLabCall`, `GitLabApiCall`, `GITLAB_REQUEST_TIMEOUT_MS` | `scripts/request-shape.test.ts`, `src/gitlab/client.test.ts` |
| GitLab listing pagination | `src/gitlab/http.ts` — `gitlabPages` | `scripts/request-shape.test.ts` |
| Retrying a transient GitLab read in a nightly report | `src/gitlab/report-read.ts` — `createReportReadRetry`, `isReportRetryableStatus` | `src/gitlab/report-read.test.ts` |
| Whether an error is a request the shared budget cut off | `src/gitlab/retry.ts` — `isAbortedRequest`, `isTransientGitLabError` | Review |
| Label names and namespace tests | `src/gitlab/labels.ts` — `KIT`, `STATUS`, `HUMAN`, `isKitLabel`, `isStatusLabel`, `isHumanLabel` | Review |
| Whether a `kit::docs` MR is in the documenter's merge window | `src/gitlab/labels.ts` — `docsMergeReady` | Review |
| What counts as a `bot-*` identity | `src/agents/identities.ts` — `isAgentUsername` | Review |
| What counts as a machine account rather than a person | `src/agents/machine-username.ts` — `MACHINE_USERNAME`, `MACHINE_USERNAME_SOURCE`, `RELAY_USERNAME` | Review |
| The forge username a role acts as | `src/agents/role-username.ts` — `agentUsernameForRole` | Review |
| Reading one merge request's context (label events with their actor, snapshot, notes with diff locations, recent commits) | `src/gitlab/mr-context.ts` — `readMrContext` | Review |
| Mapping a merge request's context rows, including the actor on a label event | `src/gitlab/mr-context-rows.ts` — `mapLabelEvents`, `mapDiscussionNotes`, `mapMrSnapshot`, `mapCommits` | Review |
| Note and label-event time order | `src/gitlab/mr-context-rows.ts` — `byCreatedAt` | Review |
| The lane label-event shape | `src/gitlab/mr-history.ts` — `LabelEvent` | Review |
| The shape of a query against the transcript stream | `src/tools/core/transcript-window.ts` — `QueryFn` | Review |
| Session name derivation and shape | `src/runtime/session.ts` — `agencySessionNameFor`, `agencyStewardSessionDay`, `mentionConversationKey`, `agencySessionName`, `agencySessionPrefix`, `parseAgencySessionName` | Review |
| A session's live, working, and resumable status | `src/runtime/session.ts` — `isLiveStatus`, `isWorkingStatus`, `isResumableStatus` | Review |
| Running a child process | `src/util/process.ts` — `runProcess` | Review |
| The shape of an injected `fetch` | `src/util/fetch.ts` — `FetchImpl` | Review |
| A file-system answer: whether an error means "missing", whether a path is there | `src/util/fs.ts` — `isMissingFile`, `pathExists` | Review |
| The test for "this module is the process entrypoint" | the runtime's `import.meta.main` | Review |
| The UTC day a run belongs to | `src/util/day.ts` — `utcDay` | Review |
| Daily role dispatch order | `src/runtime/daily-session.ts` — `dispatchDailySession` | Review |
| The run a daily lane reads off its CI job | `src/runtime/daily-session.ts` — `ciRunFromEnv` | Review |
| A daily lane's CLI entrypoint and failure exit | `src/runtime/daily-session.ts` — `runDailyEntrypoint` | Review |
| Create-time session env, relay trigger and daily lanes | `src/runtime/role-env.ts` — `roleCreateEnv` | Review |
| The four MR prompt lines | `relay/prompts.ts` — `mrHeadLines` | Review |
| A conversation session's mention-wake create-or-prompt flow | `relay/session-lifecycle.ts` — `dispatchConversationSession` | Review |
| Registry tag-card address and bare HEAD probe | `src/ci/registry.ts` — `DEFAULT_HOST`, `cardUrl`, `imageUrl`, `layerImageUrl`, `workspaceRoles`, `readRegistryTag` | Review |
| Rig supervisor admin REST calls (tokens, secrets, session file upload) | `src/runtime/rig-admin.ts` — `rigAdminFetch`, `rigAdminJson`, `listRigTokens`, `mintRigToken`, `deleteRigToken`, `setRigTokenSecret` | Review |
| The relay's environment-bound side effects | `relay/env-deps.ts` — the defaults behind `RelayDeps` fields that `createRelayHandler` wires from this module | Review |
| Whether a failed CI run is a real CI failure | `src/forge/ci-failure.ts` — `judgeFailedRun`, `judgeRunFromForge`, `CiFailureJudgement` | Review |
| The relay's reader contracts (merge-request read, pipelines, run jobs, label writes, label events, project path, previous note, lane issue reads, dependency scan) | `src/relay/types.ts` — `ReadMrFn`, `ReadMrPipelinesFn`, `ReadRunJobsFn`, `WriteMrLabelsFn`, `ReadMrLabelEventsFn`, `ReadProjectPathFn`, `FetchPreviousNoteFn`, `OpenIssueLaneFn`, `CloseIssueLaneFn`, `MarkColdStartHintFn`, `ListDraftTasksFn`, `ListChangeFilesFn`, `ReadFileAtRefFn` | Review |
| The task plan `blocked_by` header parser and handoff decision | `src/gitlab/blocked-by.ts` — `parseBlockedBy`, `decideBlockedHandoff`, `setBlockedBy` | Review |
| The dependency wake scan and its delivery | `relay/agent-dispatch/dependent-wake.ts` — `wakeDependentTasks`, `wakeDependents`, `isTaskPlanPath` | Review |
| Console origin, cookies, HTML escaping and console-headed replies | `relay/console/http.ts` — `requestOrigin`, `originAllowed`, `readCookie`, `cookie`, `escapeHtml`, `sendJson`, `sendHtml` | Review |
| Relay HTTP replies (JSON, plain text, HTML, empty 204) | `relay/reply.ts` — `sendBody`, `sendJson`, `sendText`, `sendHtml`, `ackOnce` | Review |
| Tool names, descriptions, enums | `src/tools/metadata.ts` | Review |
| A cleanup sweep's options and group walk | `scripts/cleanup-group.ts` — `CleanupRunOptions`, `readCleanupRun`, `listGroupProjects`, `probeCleanupAccess` | Review |
| Overlay pane rules | `gitlab-overlay/overlay/app/views/kit/kit-logic.js` — `window.__kitLogic` | `src/overlay/shipped-rules.test.ts` |

The merge request's context is the one read a wake makes four times, and it has three homes on
purpose. `src/gitlab/mr-context.ts` builds the paths and the four reads; `src/gitlab/http.ts` owns
the header, the request budget and the page walk, so the reader passes a page size and a bound and
never builds a request; `src/gitlab/mr-context-rows.ts` owns the row shapes and the one mapping from
GitLab's payload, which the client projects down to `LabelEvent` for the tools. The wake's patience
— sixty attempts inside ten minutes — is written once, in `src/agent-ci/wake-context.ts`, beside the
read that spends it; `src/agent-ci/preflight.ts` decides and imports the shapes, never the reader.

One row above has no module to point at, only the runtime's own answer. The entrypoint test is
`import.meta.main`; the older `` import.meta.url === `file://${process.argv[1]}` `` spelling compares
an encoded URL with a raw path, so a checkout under a path that needs encoding made the lane exit 0
having run nothing (`/tmp/probe dir/…` reproduces it), and three spellings of one question is two too
many. The run's UTC day is `utcDay`, because that string keys a daily session's name: a job and its
retry must compute the same one for the same day, or that day gets two sessions and two clones.

The call shape has one gate with three readers. `scripts/request-shape.test.ts` reads the helpers
under `scripts/`, the client's sources under `src/gitlab/` (skipping `http.ts`, which is the shape,
and the `*.test.ts` files, which inject `fetch` as a fixture), and the relay's callers —
`src/relay/`, `relay/` and `relay/console/`. Each set fails on the tells of a hand-built request: an
auth header, a local timeout, a `JSON.stringify` body, a path spliced from the endpoint the module
resolved, a direct `fetchFn` call. The relay rule names the tells that fit it — a credential header
spelled by hand (`PRIVATE-TOKEN`, `Authorization: Bearer`) or `gitlabHeaders(`, a `/api/v4` the
shape did not build, and a path that starts at
`apiUrl`/`gitlabApiUrl`/`gitlabBaseUrl`/`gitlabApiUrlForBase`. One file is exempt from the header
rule: `src/relay/wake-markers.ts` spells both names to redact them out of log text, not to send
them. `gitlabApiUrlForBase` exists so a caller holding a base URL — the relay's clone URL is built
from one, and the console's sign-in holds the instance it configured — does not respell `/api/v4` to
avoid the rule. The console's OAuth form post to `/oauth/token` and its `/oauth/authorize` link stay
outside, because neither is a REST call.

Both gaps were live. The client had drifted behind the first scan: ten methods built their own
request, each with the auth header, the JSON body and the failure line, and none with a timeout. The
relay was behind every scan: the pipeline trigger and the previous-note read, on the dispatch path,
built their own headers and paths with no timeout, so a stalled GitLab could hang a wake. Every
GitLab request the scan owns now comes from `http.ts`; three client call sites keep the raw
`Response` — an award's `400` body, a commit fallback's status, and the notes walk, which ends on a
time boundary — so each keeps only the status handling it needs.
`src/gitlab/client.test.ts` asks five of those methods for a signal, so the conversion is proven on
the wire as well as by the scan.

Three of these rules break silently when copied. `isAgentUsername` decides whether an event came
from a person, so a second copy of the `bot-` username test lets an agent answer its own note.
`byCreatedAt` takes the sort direction as an argument beside the comparator, because "the latest
note" and "a replay" differ only in that argument. `agencySessionName` and `agencySessionPrefix`
write the name that `parseAgencySessionName` and the console read back, so the shape keeps one
writer and one reader per direction, and `agencySessionNameFor` is the one branch that picks which
shape a dispatch asks for.

The overlay row is the one here that a check owns rather than a reviewer. Its rules ship as a
classic script, so `src/overlay/shipped-rules.test.ts` evaluates the file GitLab inlines in a
`node:vm` sandbox whose only global is `window`. Before that, five `describe` blocks asserted a
TypeScript module nothing loaded, so a green run said nothing about the deployed pane. The same test
reads the boot partial, so inlining `kit-ui.js` before `kit-logic.js`, or naming a file that is not
in the overlay tree, fails the build. It also asserts the shipped status table equals `STATUS` in
`src/gitlab/labels.ts`, so a new `status::*` label goes into both files in one commit.

Caught-value text has one home, `errorMessage` in `src/errors.ts`: an `Error` contributes its own
`message`, so a subclass name stays out of the line, anything else is `String()`-ed, and a nullish
value answers an empty string rather than `undefined` or `null`. `src/errors.test.ts` pins those four
answers, so a change to the nullish case is a decision with a test to change rather than a behaviour
that drifts. The row still says Review because the test cannot see a new call site that spells the
expression out by hand.

A new `src/` module starts from the shared one: read `src/errors.ts` before writing the
`instanceof Error ? x.message : String(x)` chain, `src/gitlab/env.ts` before a
`CI_API_V4_URL || https://${GITLAB_HOST}/api/v4` fallback, `src/gitlab/labels.ts` before a
`"kit::"` or `"status::"` literal or a prefix test of your own, `src/tools/metadata.ts` before a
copy of a tool description, `src/runtime/daily-session.ts` before a fourth `src/cli/*-daily.ts`
writes its own find → prune → prompt-or-replace, and `src/gitlab/http.ts` before a listing grows a
second `x-next-page` walk: `gitlabPages` appends the page parameter, reads the batch, allows a
status that means "nothing here", and stops on an empty or absent cursor, on a batch shorter
than the page the host served (`x-per-page` when it sends one), or on the page cap the caller
named. A caller differs only in its path, its page-query convention, its error text, its
`allowStatus` and that cap — one page for a batch read, none for a listing that means "every" —
and a bounded batch is the same walk stopped rather than a walk of its own; the client's
`listTree` passes `[404]` because a branch with no `.slopkit/` yet is an ordinary empty answer, and
`listTree`'s tests pin that alongside two joined pages and a surfaced 500. Tool text in two
frameworks is the common case: the Flue wrappers and the OpenCode adapters build their own schemas
but import the same strings, and the OpenCode side reaches them through the
`@slopkit/agency/tools/metadata.ts` export.

Not everything reaches these files. A `scripts/` CI helper does not build its own endpoint: the
access, identity, label, hook, schedule, cleanup, and report scripts ask `gitlabApiUrl` in pipeline
mode. The relay holds a base URL because its clone URL is built from one, so the two calls that need
REST convert it with `gitlabApiUrlForBase` rather than spelling `/api/v4` a second time.

A CI helper that lists or writes GitLab asks `src/gitlab/http.ts` for the rest, and writes none of
it: `gitlabFetch` returns the raw `Response` to a call that classifies by status, reads a response
header, or sends a body that is not JSON, `gitlabRequest` returns the parsed body or throws
`GitLabRequestError` with the call's prefix and the status, and `gitlabPages` walks a listing. Every
level builds the auth header from `gitlabHeaders`, applies the named `GITLAB_REQUEST_TIMEOUT_MS`
unless the caller names its own, and reads an already-resolved credential: `gitlabToken` stays the
one rule, and the two admin overrides (`KIT_ADMIN_TOKEN`, `GITLAB_CLEANUP_TOKEN`) are resolved by
the helper that owns them. A review should no longer accept a helper that spells `PRIVATE-TOKEN`, a
`GITLAB_TOKEN ||` chain, `AbortSignal.timeout`, or its own `page=` walk reading `x-next-page`; a new
one that does fails `scripts/request-shape.test.ts`, which reads every helper's source. The only
`AbortSignal.timeout` the publish helpers reach is the registry tag-card probe's 15 seconds, which
sends no GitLab request and lives in `src/ci/registry.ts`, outside the `scripts/` scan.
`scripts/wait-relay-ready.sh` is shell and cannot import TypeScript, so its `curl` config keeps its
own header.

`src/gitlab/env.ts` holds two rules, and the endpoint rule has two named modes. In `pipeline` mode
`CI_API_V4_URL` wins and `GITLAB_HOST` is the fallback, because that is the instance which
dispatched the job. In `session` mode — the default, used by relay dispatch, the GitLab tools, the
memory wiki, and the operator — `GITLAB_HOST` wins and an inherited `CI_API_V4_URL` is only the
fallback, so a role's PAT cannot follow a host someone else exported. Both modes trim a trailing
slash and fall back to the default instance. `GITLAB_TOKEN` wins over
`GITLAB_GROUP_ACCESS_TOKEN` unless the caller passes `preferGroupToken`, which the memory wiki does
so every role can read the shared store with a project-scoped PAT.

The cleanup pair is the same rule one level up. `cleanup-projects` archives test projects and
`remove-archived-projects` deletes archived ones, and both start from `scripts/cleanup-group.ts`:
`readCleanupRun` resolves the endpoint, token, `CLEANUP_GROUP`, the age cutoff and `--dry-run`,
`listGroupProjects` pages the group, and `probeCleanupAccess` answers a dry run by reading one
target's access level. A sweep keeps only what it selects and what it does to that selection; a
second copy of the walk means a fix made to one nightly job and not the other. The two copies have
already drifted once, which is why `scripts/cleanup-access.ts` exists.

The steward, the operator and the indexer are the relay's conversation-scoped roles, and none can
use the trigger route: a create carries create-time env, and there is no MR session to clone for.
`dispatchConversationSession` writes the mention wake's flow once — look the session up, create it
when missing and schedule the stuck-create recovery, otherwise wake a parked session on its home
first and prompt it, and delete plus recreate only when a prompt fails on a dead session. Each role
supplies a `ConversationRoleSpec` bound to its own session: its create function, its mention prompt,
and the log suffix that names it. Those are the only places the roles' flows differ, so a change to
the order or the failure handling would otherwise be written three times and drift. Its test holds
the recovery task and starts it after the first assertion, so the proof that a create does not wait
on the recovery no longer rests on microtask ordering.

The start route — the dashboard's Start button and the `operator-start` CLI — keeps a second copy of
that ladder in `dispatchOperatorStart` (`src/cli/operator-start.ts`), which `startOperatorSession` in
`relay/dispatch.ts` delegates to. It is deliberately smaller than the mention wake: no stuck-create
recovery, no wake marker or relay event, because a person pressed Start rather than a webhook waking
the role, and the prompt travels inside the create's `work` rather than as a separate `prompt` call.

The operator's OpenCode process loads a copied tree rather than `src/`, so
`layers/operator-kit/default.nix` lists each file the adapters and the ACL row in
`src/tools/acl.ts` reach under `.opencode/kit/…`. The `flake-checks` loop asserts that fixed list, so
it cannot notice a new file. The gate is the `test-node` unit test "mirrors every file an adapter
reaches into the operator kit", which walks the real import graph: a shared module imported by an
adapter needs its layer entry in the same commit or that test fails.

`runProcess` rejects on a spawn failure, so a missing binary surfaces as a rejected promise instead
of an unhandled `error` event. Callers see the rejection; nothing crashes the process.

## Typecheck scope

oxlint's type-aware mode resolves the project through `tsconfig.json`. Its `include` list is the
typecheck boundary: `src/**`, `relay/**`, `scripts/**`, `db.ts`, `flue.config.ts`,
`vitest.config.ts` and `tests/**`. A file outside the list is linted for syntax rules but not
typechecked, so a new top-level TypeScript entrypoint goes into `include` in the same commit.
`tsconfig.json` still sets `strict` and `noEmit`; nothing runs `tsc`, but the file defines the
scope.

## Changing the gate

Edit `.oxlintrc.json`, not a flag list in `package.json`. Both scripts read the same config, so a
rule added there applies to `lint` and `check:types` together.

A dependency change that touches `package-lock.json` needs a matching `npmDepsHash` refresh in
`layers/agency/default.nix` and `layers/operator-kit/default.nix`, in the same commit. Get that
wrong and the Nix build of the agent images fails long before a check runs.

## Why oxlint

The native binary replaces ESLint plus `typescript-eslint`, and `oxlint-tsgolint` adds the
type-sensitive half. Locally, lint and typecheck went from about three seconds combined to under
one. `node_modules` has fewer files but takes more disk, because both tools ship native binaries.

## Checks outside this loop

Four checks on `main` name a condition that `lint`, `check:types` and `test` cannot see: the
scheduled `stalled-merges` report, the daily maintenance jobs, the `agency-layer-npm` flake check
that fails by name on a stale `npmDepsHash` before an agent image build does, and the
`agency-devenv-layers` check that fails when a role's dev-shell image loses its `nix` engine or the
package registry an install dials. See
[`maintenance-checks.md`](maintenance-checks.md) for what each one runs on, what it reports, and why a
finding does not turn the job red.
