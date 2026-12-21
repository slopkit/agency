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

- On a missing page, the session read decides the recovery: `creating` and `running` are waited on; `idle` keeps one prompt naming the day's page; `failed` is replaced once; a session absent after an accepted create is replaced once; any other non-live status keeps the one prompt attempt.
- Replacement deletes only the same-day session the read reported `failed` and creates a fresh session under the same name with the same prompt, clone, environment and day context as the first dispatch. An absent session gets the create only. A session reported `creating`, `running` or `idle` is never deleted.
- The prompt and the replacement are independent, one of each at most per run. A refused or unconfirmed prompt does not spend the replacement; an idle session prompted and later read `failed` still gets its one replacement; a replacement that starts and fails again starts no third session.
- The trace: every session read keeps its `watch session=<status>` line; a replacement prints one line carrying `accepted`, `refused` or `unconfirmed` and the new session id when there is one; the closing line carries the replacement count beside `prompted`.
- A watch called with no create inputs still reports `absent` and acts nothing.

## Out of scope

- The guardian, janitor, indexer and documenter-sweep daily lanes; none runs a watch or page guard.
- Re-running the 2026-12-19 review or backfilling its page.
- Diagnosing why the runtime session failed twenty seconds after create.
- The page guard's budget, sentences and exit codes, the dispatch retry ladder, the watch window, and the watch's exit `0`.
- The existing one-prompt recovery for an idle live session.
- Any pipeline or credential change.

## Risks and unknowns

- **A second dispatch pass would re-prune.** The shared daily dispatch reads the session list and prunes stale sessions before creating. Re-entering it for a replacement repeats that read and finds nothing to prune; the check is a fake client asserting exactly one delete of the failed session and one create across the run. Fallback: extract the shared non-live replacement so the first dispatch and the watch call the same steps without the prune.
- **Delete refusal before create.** If removing the failed same-day session is refused, creating a fresh session beside it would collide on the name. The replacement must stop there and report its outcome; the check is a fake client whose delete throws.
- **Absent is not failed.** There is no failed session to delete for an absent read, and a watch with no create inputs has nothing to create with. The checks are an absent read through the run entry point replaced once with one create and no delete, and a direct watch call with no create inputs reporting `absent` with no calls.
- **Working statuses must never be deleted.** Only a read of `failed` can lead to a delete. The check is the existing `idle` and waiting cases plus a status sequence that moves from `running` to `failed` with no delete before the failed read.
- **One replacement means one.** A replacement that is refused, unconfirmed, or whose fresh session later reads `failed` must not produce a second delete or create. The checks are a replacement whose create throws and a fake runtime whose status stays `failed` after the replacement.
- **The closing line changes shape.** Adding the replacement count beside `prompted` changes lines the suite asserts today. The check is the updated suite: `prompted` keeps its meaning and count, the replacement count is its own field.

## Dependencies

None. The shared daily dispatch already replaces a non-live same-day session; the watch changes on top of it.

## Approach

The decision stays in the steward watch, where the session is already read. The watch needs the inputs the first dispatch used, so `runStewardDaily` passes the same assembled dispatch inputs it gave `dispatchDailySession` into the watch (one assembly, not a second copy) and the watch widens its client dependency to the calls replacement needs.

On a read of `failed`, or of an absent session when the watch holds create inputs, and while no replacement has been tried, the watch reuses the shared dispatch's non-live replacement rules for that day rather than a second create path: delete the failed same-day session, then create under the same name, prompt, clone, environment and context. Its result is mapped to `accepted`, `refused` or `unconfirmed` for the trace line, and the replacement is never retried. Rejected: prompting a `failed` session (the runtime answers `409`); a second create path in the watch (two copies of the dispatch rules); a replacement in the page guard (no runtime credential there, and it would delay recovery by twenty minutes).

## Acceptance criteria

- Given a missing page and a session read as `failed`, when the watch polls, then it deletes that same-day session once and creates one fresh session under the same name with the same prompt, clone, environment and day context, sends no prompt, prints one replacement line with outcome `accepted` and the new session id, and the closing line reports one replacement and zero prompts.
- Given a missing page and an `idle` session, the watch sends one prompt and no delete or create; a `running` or `creating` session gets neither.
- Given an `idle` session that is prompted and later read as `failed` while the page is still missing, the watch performs its one replacement; a refused prompt does not spend the replacement.
- Given a session first read as working and later as `failed` without the page, the watch replaces it once; a replacement that fails to create, or whose fresh session later reads `failed`, produces no second delete or create.
- Given an absent session after an accepted create, the watch creates one replacement under the same name and inputs and deletes nothing.
- Given a watch called with no create inputs and an absent session, it reports `absent` and sends no create, delete or prompt.
- Given any non-live status other than `failed`, the watch keeps its one prompt and performs no delete or create.
- Given a replacement whose create is refused or gets no confirmed answer, the watch prints one replacement line with `refused` or `unconfirmed` and does not retry.
- A session read as `creating`, `running` or `idle` is never deleted.
- The watch still exits `0`, uses the same window, and the page guard's check, sentences and exit codes are unchanged.

## Proof

- The package test suite's steward daily cases, driven through the dispatch entry point with a fake runtime client and page reader: a first-read `failed` session deleted and recreated under the same name and prompt with one replacement and no prompt; working then `failed` replaced once; a replacement whose create fails and one that stays `failed` produce no second call; `idle` prompted once with no delete or create; `running` untouched; a refused prompt followed by `failed` still replaced; an absent session replaced once through the run entry point; a direct watch with no create inputs reporting `absent` with no calls; `stopped`-style non-live status prompted once; a throwing delete stopping the replacement; and the cross-midnight date case kept. Paste the summary.
- The shared daily dispatch suite and the page guard suite stay green on the change. Paste the summary.
- `npm run check:types` and `npm run lint` pass on the change. Paste the pass lines.
- The suite prints the closing line with both counts (for example `watch page=missing session=failed prompted=0 replaced=1`) and a replacement line naming its outcome and new session id, so the trace contract is visible in the output.

## Open decisions

None. The closing line adds the replacement count beside `prompted`, and a replacement line carries one of `accepted`, `refused` or `unconfirmed` as the spec names. The developer may choose whether the shared replacement is called directly or extracted into a shared helper, as long as the delete-then-create rules and inputs match the first dispatch and no extra prune runs.
