---
mr_iid: 168
---
# A comment nobody asked to deploy, and a silence verdict nobody checks again

The relay acts when it should not and stops when it should check again. Each night its own tracker
comment starts the full `main` pipeline — deploy, publish, integration — four seconds after the
maintenance schedule starts the same work. And when a wake shows no assistant text within two
minutes, it posts a failure note and never looks back: two of the last three such notes were written
while the agent was working, and the third is the last word on a merge request that has had no
review since.

Both are the same shape. A signal exists, the relay converts it into an action with no second look,
and the conversion is invisible in the pipeline or the merge request it lands on.

## Evidence base

Read from `main` = `59e0592f` on 2026-11-10, against pipeline `16930` (the 02:03 schedule) and its
sibling `16931`. Jobs are `https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`.

### 1. The tracker update starts the whole pipeline

- `16930` (`schedule`, 02:03:08) runs seven maintenance jobs and nothing else: `wait`, `deploy`,
  `kit:assert-secrets`, `cleanup-projects`, `stalled-merges`, `steward-review`, `steward-page`.
- `16931` (`api`, 02:03:46, same sha `59e0592f`) runs the full `main` pipeline including
  `deploy` (`81612` equivalent), `publish-agents`, `test-node`, `flake-checks` and
  `test-integration-main`. It is created 38 s after the schedule pipeline.
- The cause is four seconds wide. Issue #5 note `2026-11-10T02:03:42.027Z` (system, "changed the
  description", author `group_365_bot_…`) — the stall report's own bookkeeping — is followed by
  pipeline `16931` at `02:03:46.961Z`. The same pairing holds every night:
  `02:03:46.275 → 16804 @ 02:03:51.708`, `02:03:47.306 → 16779 @ 02:03:52.059`,
  `02:03:38.231 → 16695 @ 02:03:47.200`, `02:03:20.582 → 16660`, `02:03:23.093 → 16631`,
  `02:03:30.480 → 16585`, `02:03:36.464 → 16695`'s predecessor (`2026-11-07`). Nothing else on
  `main` moves at 02:03; there is no commit and no push.
- Code: `relay/server.ts:349-365` maps **every** `object_kind: "issue"` event to
  `KIT_EVENT=issue` with no actor check. The `note` branch directly below (`:367`) does check
  (`isBotUsername`). `relay/server.ts:1482-1500` then posts `/projects/:id/pipeline` on the default
  branch. `scripts/report-stalled-merges.ts:206` wires `updateIssue` into `src/integration/stall-issue.ts`
  (`:299`, `:333`, `:346`), so the report writes the issue and the issue writes the pipeline.
- Cost: of the 11 nightly `api` pipelines since 2026-10-26 (`16136`, `16145`, `16213`, `16233`,
  `16585`, `16631`, `16660`, `16695`, `16779`, `16804`, `16931`), **ten are red** and one is green.
  `16631` spent 1460 s in `test-integration-main` before failing; `16779` failed `publish-agents`
  after 78 s; `16136` and `16213` failed `deploy` in 5.6 s and 5.4 s (`node: not found`, since
  fixed). `main` therefore reads as red most mornings for work nobody asked for. On 2026-11-04 the
  ghost is absent (`16599` schedule only) — the one night the relay was mid-restart, which is why a
  filter, not a schedule fix, is the durable answer.

### 2. The silence verdict is written mid-run and never revisited

`relay/dispatch.ts:485` sets `SILENT_WAKE_WINDOW_MS = 120_000` and `:520-563` waits for
`transcripts.textDeltasSince(path, dispatchedAt) > 0`. The reader counts `assistant_text_delta`
rows only (`src/tools/core/session-transcripts.ts:167`; the same file's `:113` already counts
`tool_outcome` for the steward's digest). When the window closes with zero deltas, the relay posts
one note and returns — no retry, no status read.

Three notes exist in the last seven days, all authored as the role itself:

- **`!155`** — `kit-scaffolder`, `02:12:37`: *"Dispatch to scaffolder failed: no visible reply
  within 120s (conversation kit-mr-3137-scaffolder)"*. The scaffolder's real pass note lands at
  `02:14:40` and its commit `297b72d9` at `02:15:43`. The session was working the whole time; its
  315-batch parent session shows the same profile.
- **`!152`** — `kit-documenter`, `12:14:32` on 2026-11-07. The documenter's *"ready to merge,
  waiting on the human approval"* note lands at `12:32:56`, eighteen minutes later.
- **`!160`** — `kit-reviewer`, `11:09:48` on 2026-11-09. No reviewer note follows it. The MR is
  still `status::ready-for-review`, `detailed_merge_status: unchecked`, and that failure note is its
  last activity 24 h later. Here the silence was real and the note replaced the second attempt.

So the verdict is wrong two times of three, and when it is right nothing acts on it. Sources:
"silence is ambiguous" and "require positive evidence of failure, never the mere absence of success
signals" (Zylos, *Failure Detection and Liveness for AI Agent Fleets*,
`https://zylos.ai/research/2026-06-10-failure-detection-liveness-ai-agent-fleets/`); a liveness
bound must run only while awaiting provider output and may not bound tool execution (gents-ai
issue #1365, `https://github.com/gents-ai/gents/issues/1365`). A 120 s text-only window over a
session whose first two minutes are tool calls is the bound applied to the wrong interval.

## Intended outcome

1. An issue change made by an access-token bot never creates a project pipeline, and a sync
   pipeline is the only thing a webhook can start. `main` stops going red at 02:03 for work the
   maintenance schedule already did.
2. The relay's silent-wake note appears only when the session is not working, and a wake that is
   genuinely silent is attempted a second time before the MR is told it failed.

## Delivery shape

- Size: tiny
- Shape: single-task
- Rationale: two small guards in one relay change, one deploy. Two task MRs would cost two full
  reviewer and tester rounds for half a day of work.

## Decisions already made

- **Filter on the actor, not on the tracker.** The relay keeps syncing human and `kit-*` issue
  events; it drops only events whose actor is a group or project access-token bot
  (`/^(group|project)_\d+_bot_?/`). Naming the tracker issue (`#5`) would fix one issue and leave
  the same loop for the next thing a job writes.
- **The `note` branch already has the right rule; the `issue` branch gets the narrower one.**
  `isBotUsername` treats every `kit-*` user as a bot, so reusing it wholesale on issues would stop
  the guardian's and janitor's own findings from being mirrored. A separate access-token test keeps
  those.
- **Activity is any stream row, not just text.** The counter counts the two entry types the digest
  already trusts, `assistant_text_delta` and `tool_outcome`, so a session that is running tools is
  visible. The relay is its only consumer, so the function is replaced rather than duplicated.
- **A real silence earns one retry.** A stream with no entries does not by itself mean a dead
  session: one long tool call writes nothing until it returns. So at the deadline the relay reads
  the session. A `running` or `creating` session means the work is alive and no note is posted.
  Any other status means the wake is dead, and the relay re-dispatches it once through the path it
  originally took. The note is posted only if that retry also ends with no entries and no running
  session, and it names both attempts. One retry, not a loop.
- **The two checks cover different blind spots.** Entries appear only when a tool finishes, and the
  status read only proves the runtime is still holding the session. Neither alone is enough, which
  is why both land in the same change.

## What changes

- `relay/server.ts` — the token pattern already lives in `BOT_USERNAME`; a new
  `isAccessTokenBot(username)` exposes that half alone, and `mapWebhookToTriggerVars` returns
  `null` for `object_kind: "issue"` when the actor matches it. `kit-*` issue events keep syncing.
  `relay/server.test.ts` gains a case next to "creates sessions for human MR notes; no pipeline
  create": an issue update by `group_365_bot_…` yields no trigger vars, the same update by `wito`
  does.
- `src/tools/core/session-transcripts.ts` — `streamEntriesSince(path, sinceIso)` replaces
  `countTextDeltas`, counting `assistant_text_delta` and `tool_outcome` after the dispatch
  timestamp. The read stays best-effort: a query failure returns `null`, never `0`.
- `relay/dispatch.ts` — `TranscriptReader` exposes `streamEntriesSince`; the silence check uses it,
  reads the session before deciding, and re-dispatches once when the session is dead. The note
  keeps naming the window and the conversation id and gains the retry's outcome.
- `relay/dispatch.test.ts` — cases for: no entries but a running session → no note; entries from a
  tool outcome → no note; a dead session with no entries → one retry, then one note.
- `relay/README.md` — § The silent-wake detector states the text-only rule today and has to state
  the new one, including the retry.

Nothing here changes merge gating, the round budget, or the set of roles.

## Acceptance criteria

- A replay of the 2026-11-10 event stream creates no `api` pipeline from the `02:03:42` issue
  update, and `16931`'s job set has no analogue.
- `relay/server.test.ts` fails if the actor filter is removed from the `issue` branch.
- A dispatch whose session runs a tool but writes no text within 120 s produces no failure note
  (`relay/dispatch.test.ts`).
- A dispatch whose session is still `running` at the deadline produces no failure note even with an
  empty stream.
- A dispatch whose session is `stopped` at the deadline is retried exactly once; when the retry also
  produces nothing, exactly one note names both attempts.
- `!160`'s shape — a reviewer wake judged silent with no verdict — cannot recur without a second
  dispatch behind it.

## Out of scope

- The eleven `kit::docs` merge requests at `status::approved` (six conflicting, oldest 233 h) and
  `!106` (human-approved, conflicting since 2026-10-21). `!75` (`steward-stranded-merge-lanes`)
  already owns the "approved merge with no actor" problem and is unbuilt; this spec does not
  restate it.
- `cleanup-projects`, red for the fourteenth night: `deleted=0 failed=241`, 241 × `403` (`81613`).
  The missing grant is a human action on a token, not code.
- `stalled-merges` still printing `checking` for ten of eleven rows (`81614`) — already item 3 of
  `!155`.
- Any change to how the stall report decides an MR is stalled.
- A pipeline-source guard on the default-branch jobs (`$CI_PIPELINE_SOURCE == "push"` instead of
  `!= "schedule"`). It would make any stray `api` pipeline cheap, but it touches the shared template
  every child project includes and fixes the symptom after the pipeline exists. The actor filter
  stops the pipeline being created, which is the cheaper place.
