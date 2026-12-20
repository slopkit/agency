---
title: A failed daily steward session is replaced once, not prompted
status: "status::draft"
kind: task
spec: steward-a-failed-session-is-replaced
source_mr_iid: 357
split_from_mr_iid: 357
mr_iid: 365
---
# A failed daily steward session is replaced once, not prompted

**Outcome:** when the day's page is missing and the session the dispatch started reads `failed`, or is absent after an accepted create, the watch replaces it once with a fresh session under the same name, prompt, clone, environment and day context, and its log names the outcome and new session id. A live `idle` session still gets its one prompt; `running` and `creating` are left alone. The watch still exits `0` and the page guard still owns the red.
**Spec:** `.slopkit/specs/steward-a-failed-session-is-replaced/SPEC.md`, user stories 1 to 4 and the implementation decisions.

## Problem and evidence

On 2026-12-19 pipeline `20752` dispatched the steward review and the session failed before its first turn. Job `105211` printed `steward-daily create id=201b7963-afbe-4d19-8f41-14f056b15e9f pruned=1 verdict=accepted`, then twenty seconds later `watch session=failed name=agency-steward-2026-12-19` and `watch prompt=refused session=failed id=201b7963-afbe-4d19-8f41-14f056b15e9f error=session/prompt failed: 409 session 201b7963-afbe-4d19-8f41-14f056b15e9f is failed`. It closed with `watch page=missing session=failed prompted=0`, and job `105212` `steward-page` went red half an hour later with `MISSING roles/steward/daily/2026-12-19.md`.

`watchStewardRun` in [`src/cli/steward-daily.ts`](../../../src/cli/steward-daily.ts) sends its one recovery prompt to any session that is not working, including one the runtime reports `failed`. [`src/runtime/session.ts`](../../../src/runtime/session.ts) already treats `failed` as a session with nothing to wake (`isResumableStatus` excludes it), and the runtime refuses the prompt with `409`. The watch has no action left, the guard has no runtime credential, and the review for that day is missing from the wiki.

## In scope

- On a missing page, the session read decides the recovery: `creating` and `running` are waited on; `idle` keeps one prompt naming the day's page; `failed` is replaced once; a session absent while the watch holds create inputs is replaced once; any other non-live status keeps the one prompt attempt. The absent rule keys on having create inputs, not on whether the first dispatch's action was `create` or `prompt`.
- Replacement deletes only the same-day session the read reported `failed` and creates a fresh session under the same name with the same prompt, clone, environment and day context as the first dispatch. An absent session gets the create only. A session reported `creating`, `running` or `idle` is never deleted. The replacement path never prompts: a delete refusal or unconfirmed answer stops before the create, and no replacement code path can send a prompt.
- The prompt and the replacement are independent, one of each at most per run. A refused or unconfirmed prompt does not spend the replacement; an idle session prompted and later read `failed` still gets its one replacement; a replacement that starts and fails again starts no third session.
- The trace: every session read keeps its `watch session=<status>` line; a replacement prints one line carrying `accepted`, `refused` or `unconfirmed` and the new session id when there is one; the closing line carries the replacement count beside `prompted`. `replaced` counts accepted replacements only, mirroring `prompted`.
- A watch called with no create inputs still reports `absent` (or `failed`) and acts nothing: no create, no delete, no prompt to a `failed` session.

## Out of scope

- The guardian, janitor, indexer and documenter-sweep daily lanes; none runs a watch or page guard.
- Re-running the 2026-12-19 review or backfilling its page.
- Diagnosing why the runtime session failed twenty seconds after create.
- The page guard's budget, sentences and exit codes, the dispatch retry ladder, the watch window, and the watch's exit `0`.
- The existing one-prompt recovery for an idle live session.
- Any pipeline or credential change.

## Risks and unknowns

- **A second dispatch pass would re-prune and could prompt.** The shared daily dispatch reads the session list and prunes stale sessions before creating, and on a live read it prompts. Re-entering it unchanged for a replacement repeats the prune and, if its re-read reports a live status, sends a second prompt. The replacement path must only delete-then-create, never prompt; the check is a fake client asserting exactly one delete of the failed session, one create and no watch prompt across the failed-read run, plus a re-read that reports `running` after the watch saw `failed` producing no prompt. Fallback: extract the shared non-live replacement so the first dispatch and the watch call the same steps without the prune.
- **Delete refusal before create.** If removing the failed same-day session is refused or unconfirmed, creating a fresh session beside it would collide on the name or leave two. The replacement must stop there and report its mapped outcome (`refused` or `unconfirmed`); the check is a fake client whose delete throws a non-retryable status and one whose delete gets no answer.
- **The fresh session carries the steward's credentials.** The create env holds `GITLAB_TOKEN` and `BRAVE_API_KEY`; the replacement must send exactly the first dispatch's env (same keys and values, no new credential), and the trace line must name only the outcome and id. The check is the fake client capturing both create inputs and asserting their env, context, workdir and prompt are equal, and the test asserting no log line contains the token value.
- **The fake must model the replacement as a new session.** The fresh session has the same name and a new id; a later read sees the replacement, not the failed session. A fake that always returns the old id would misstate every poll after the replacement. The check is a fake keyed by name that hands out a new id on create, with the delete asserted against the old id and the later reads returning the new one.
- **Retries inside the replacement must use the caller's sleep.** The shared dispatch retries idempotent reads, and a test injecting no sleep expects the replacement to inherit it. The create inputs handed to the watch keep the caller's `retrySleep`.
- **Absent is not failed.** There is no failed session to delete for an absent read, and a watch with no create inputs has nothing to create with. The checks are an absent read through the run entry point replaced once with one create and no delete, and a direct watch call with no create inputs reporting `absent` with no calls.
- **Working statuses must never be deleted.** Only a read of `failed` can lead to a delete. The check is the existing `idle` and waiting cases plus a status sequence that moves from `running` to `failed` with no delete before the failed read.
- **One replacement means one.** A replacement that is refused, unconfirmed, or whose fresh session later reads `failed` must not produce a second delete or create. The checks are a replacement whose create throws and a fake runtime whose status stays `failed` after the replacement.
- **The closing line changes shape.** Adding the replacement count beside `prompted` changes lines the suite asserts today. The check is the updated suite: `prompted` keeps its meaning and count, the replacement count is its own field.

## Dependencies

None. The shared daily dispatch already replaces a non-live same-day session; the watch changes on top of it.

## Approach

The decision stays in the steward watch, where the session is already read. The watch needs the inputs the first dispatch used, so `runStewardDaily` passes the same assembled dispatch inputs it gave `dispatchDailySession` into the watch (one assembly, not a second copy, including the caller's `retrySleep`) and the watch widens its client dependency to the calls replacement needs.

On a read of `failed`, or of an absent session when the watch holds create inputs, and while no replacement has been tried, the watch reuses the shared dispatch's non-live replacement rules for that day rather than a second create path: delete the failed same-day session (when one was read), then create under the same name, prompt, clone, environment and context. The shared step must never prompt: a live second read is left alone and reported as no replacement, and a refused or unconfirmed delete stops before the create. A create the runtime accepts, or a read-back that finds the fresh session, maps to `accepted` with the returned id; a rejected answer maps to `refused`; anything that cannot say the session started maps to `unconfirmed`. The trace line carries the mapped outcome and the id when there is one, `replaced` increments only on `accepted`, and the replacement is never retried. With no create inputs the watch has nothing to replace with, so a `failed` read is logged and left alone. Rejected: prompting a `failed` session (the runtime answers `409`); a second create path in the watch (two copies of the dispatch rules); a replacement in the page guard (no runtime credential there, and it would delay recovery by twenty minutes).

## Acceptance criteria

- Given a missing page and a session read as `failed`, when the watch polls, then it deletes that same-day session once and creates one fresh session under the same name with the same prompt, clone, environment and day context, sends no prompt, prints one replacement line with outcome `accepted` and the new session id, and the closing line reports one replacement and zero prompts.
- Given a missing page and an `idle` session, the watch sends one prompt and no delete or create; a `running` or `creating` session gets neither.
- Given an `idle` session that is prompted and later read as `failed` while the page is still missing, the watch performs its one replacement; a refused prompt does not spend the replacement.
- Given a session first read as working and later as `failed` without the page, the watch replaces it once; a replacement that fails to create, or whose fresh session later reads `failed`, produces no second delete or create.
- Given an absent session while the watch holds create inputs, the watch creates one replacement under the same name and inputs and deletes nothing.
- Given a watch called with no create inputs and an absent or `failed` session, it reports `absent` or `failed` and sends no create, delete or prompt.
- Given any non-live status other than `failed`, the watch keeps its one prompt and performs no delete or create.
- Given a replacement whose create is refused or gets no confirmed answer, the watch prints one replacement line with `refused` or `unconfirmed`, does not retry, and `replaced` stays unchanged.
- Given a replacement whose delete is refused or gets no confirmed answer, the watch prints one replacement line with that outcome and creates nothing.
- The replacement's create input equals the first dispatch's in agent, name, prompt, work context, clone and env, and no trace line contains an env or token value.
- The replacement never prompts, even when a re-read before it reports a live status.
- A session read as `creating`, `running` or `idle` is never deleted.
- The watch still exits `0`, uses the same window, and the page guard's check, sentences and exit codes are unchanged.

## Proof

- The package test suite's steward daily cases, driven through the dispatch entry point with a fake runtime client and page reader: a first-read `failed` session deleted and recreated with one replacement and no prompt; working then `failed` replaced once; a replacement whose create fails and one that stays `failed` produce no second call; `idle` prompted once with no delete or create; `running` untouched; a refused prompt followed by `failed` still replaced; an absent session with create inputs replaced once through the run entry point; a direct watch with no create inputs reporting `absent` or `failed` with no calls; `stopped`-style non-live status prompted once; a delete refused and a delete unconfirmed each stopping before create; a replacement create with a `refused` outcome and one with an `unconfirmed` outcome; a `failed` read followed by a live re-read sending no prompt; and the cross-midnight date case kept. The fake keys sessions by name and hands the replacement a new id, so the delete is asserted against the old id and the later reads against the new one. Paste the summary.
- The same suite asserts the first create and the replacement create inputs are equal in agent, name, prompt, `work.context`, clone and env, and that no printed line contains the token value. Paste the assertion or summary.
- The shared daily dispatch suite and the page guard suite stay green on the change. Paste the summary.
- `npm run check:types` and `npm run lint` pass on the change. Paste the pass lines.
- The suite prints the closing line with both counts (for example `watch page=missing session=failed prompted=0 replaced=1`) and a replacement line naming its outcome and new session id, so the trace contract is visible in the output.

## Open decisions

None. The closing line adds the replacement count beside `prompted`, and a replacement line carries one of `accepted`, `refused` or `unconfirmed` as the spec names. The developer may choose how to share the non-live replacement step, as long as the delete-then-create rules and inputs match the first dispatch, it never prompts, and no extra prune runs.
