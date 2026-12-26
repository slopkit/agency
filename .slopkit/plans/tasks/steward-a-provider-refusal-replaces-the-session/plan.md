---
title: A model-provider refusal replaces the session once
status: "status::draft"
kind: task
spec: steward-a-provider-refusal-replaces-the-session
mr_iid: 400
---
# A model-provider refusal replaces the session once

**Outcome:** a model-provider refusal is handled as a provider or session fault. The relay replaces a session whose provider is not configured or whose filesystem is gone, once, and re-wakes it; a billing refusal ends the retry at once, names the provider's answer on the MR and creates nothing; a daily steward watch whose recovery prompt is refused with a provider answer stops polling and fails its job with that answer.
**Spec:** [SPEC.md](../../../specs/steward-a-provider-refusal-replaces-the-session/SPEC.md), user stories 1 to 3 and the implementation decisions.

## Problem and evidence

For four nights, 2026-12-22 to 2026-12-25, DeepSeek answered `402 Insufficient Balance` to the daily steward session. `steward-review` printed `steward-daily create ... verdict=accepted`, the session made zero tool calls, the one recovery prompt got the same 402 back, and the job kept polling for a page that could not appear: job `116499` ran 1429.92s, saw the 402 at 02:11:59Z, and exited 0 with `watch page=missing session=archived prompted=0`. `steward-page` was the only red job and its line named only the absent page: `MISSING roles/steward/daily/2026-12-25.md`. No job said the provider had refused.

On 2026-12-26 the same blindness hit live merge requests with `Provider is not configured: deepseek` and `session ... has no filesystem` on `!395`, `!397` and `!396`. The relay prompted the idle session once more, the prompt failed with the same error, and the relay posted `Dispatch to <role> failed: no visible reply within 120s ...; retried once and could not be re-sent: ... Provider is not configured: deepseek` and stopped. A person replaced the `!395` reviewer session by hand; the other two stayed broken.

The relay's retry in [`relay/dispatch.ts`](../../../relay/dispatch.ts) prompts the existing session in place, so a session fault or provider configuration error is answered by sending the same wake to the same broken session. The steward watch in [`src/cli/steward-daily.ts`](../../../src/cli/steward-daily.ts) logs `watch prompt=refused ... error=...` and keeps polling until its window ends, so the job's own output never names the provider and its exit code stays 0.

## In scope

- One shared classification of a model-provider refusal from the error text a runtime answer carries: `Provider is not configured` and `has no filesystem` are replaceable session faults; `insufficient_balance_error` (DeepSeek 402, "Insufficient Balance") is a billing refusal; every other error is ordinary and keeps today's behaviour.
- The relay's one retry of a silent wake, on a replaceable class: delete the named session once and trigger a fresh session with the same conversation id, prompt, clone and environment, and report the retry outcome `replaced the session`. The silence window restarts at the replacement's timestamp, and the existing failure note is posted if the replacement is also silent. A second silence or refusal after the replacement causes no second delete or trigger.
- The relay's one retry on a billing refusal: no delete, no create, and the note says `provider refused: insufficient balance` instead of `stayed silent` or `could not be re-sent`.
- The steward watch: a recovery prompt refused with either provider class stops the page poll on that poll, logs the provider's answer, and returns a failed outcome; the dispatch job exits 1 with that line. An ordinary refused prompt keeps today's wait and exit 0.
- No new secret, variable, label or status transition. Exit 75 for an unreachable runtime and the page guard's check, sentences and exit codes stay as they are.

## Out of scope

- Guardian and janitor daily jobs, which create a session and exit before its turn starts.
- The provider account's balance, a spend budget, or moving away from DeepSeek.
- The maintenance reports that red on GitLab 5xx and timeouts.
- The conflicted merge requests `!395` and `!397`, the missing reviewer reply on `!399`, and the `Draft:` title on `!396`.
- The indexer and documenter daily jobs, and whether they should run.

## Risks and unknowns

- **Provider text reaches the MR note and the job log, and a replacement deletes a session.** The error text is runtime-supplied and may carry a token; the note path already redacts the role token, and the watch log must not print a raw env value. The check is a case whose provider error contains the role token value, asserting the token is absent from the printed line and the posted note, and a case asserting the delete targets only the session the read named and only on a replaceable class.
- **A broad pattern could misclassify an ordinary error and turn a retry into a delete or an early stop.** A transient `409`, `502` or a plain `runtime 502` thrown by the retry must stay on today's path. The check is the classification table test plus the existing retry-cannot-be-sent and refused-prompt cases staying green. Fallback: match only the exact provider strings the runtime emits.
- **The retry window's timestamp must be the replacement's, not the retry's start.** A replacement deletes and triggers, which takes time; stamping the window before that work lets entries written before the fresh session started count as its reply. The check is a clock that advances during the replacement with a stream entry older than the replacement's completion, asserting the new window is measured from the completion. Fallback: the retry reports when the replacement landed along with its outcome.
- **Delete refusal before trigger.** If the delete of the replaceable session is refused, the trigger would collide on the name or leave two sessions. The check is a fake whose delete throws, asserting no trigger follows and the failure note is posted. Fallback: stop at the failed delete and report the error through the existing failure-note path.
- **The steward watch's failed outcome must reach the job's exit code without a stack burying the line.** The existing dispatch failure path prints an unconfirmed/refused line as one line and chooses its exit code; the watch must use that same reporting so a provider refusal exits 1 and is not retried as exit 75. The check is the watch suite and the job's dispatch-retry expectation: the provider line is the job's output, the exit is 1, and an ordinary refusal still exits 0.

## Dependencies

None.

## Approach

The classification lives once beside the existing runtime error helpers, so the relay and the steward watch share one reading of the provider's answers instead of two sets of string matches. It returns the provider class (replaceable fault, billing refusal) or ordinary for everything else, and a table test pins the strings.

In the relay, the silent-wake retry already owns the single re-send and the failure note. Its retry callback is the seam: when the re-send's prompt throws, classify the error before falling into the existing could-not-be-sent note. A replaceable class deletes the named session and re-triggers the wake through the existing trigger path with the same conversation id, prompt, clone and environment, returning an outcome that says the session was replaced; a billing refusal returns without any session call and asks for the provider-refused sentence. Ordinary errors keep today's message. The retry reports when a replacement completed, so the watcher starts the next silence window there. Replacement is bounded by the existing one retry, so a second silence or refusal posts the note and does nothing more.

In the steward watch, the refused recovery prompt is classified with the same helper. A provider class ends the loop on that poll, logs the answer, and fails the run through the existing dispatch failure reporting so the job prints the provider's line and exits 1; an ordinary refusal keeps polling and exits 0. Rejected: prompting the broken session in place (a provider configuration or missing filesystem cannot be fixed by a prompt); replacing on a billing refusal (a fresh session returns the same 402 and churns the transcript); keeping the classification in the relay only (the nightly steward job is the other place the refusal is seen).

## Acceptance criteria

- Given a silent wake whose retry prompt fails with `Provider is not configured`, the relay deletes that named session once, triggers one fresh session with the same conversation id, prompt, clone and environment, and reports the retry outcome `replaced the session`.
- Given a silent wake whose retry prompt fails with `has no filesystem`, the relay replaces the session the same way, once.
- Given a silent wake whose retry prompt fails with a billing refusal (`insufficient_balance_error`, DeepSeek 402 Insufficient Balance), the relay deletes nothing, creates nothing, and the MR failure note contains `provider refused: insufficient balance` instead of `stayed silent`.
- Given a wake whose replacement then stays silent or is refused again, the relay performs no second delete or trigger and posts the existing failure note once.
- Given a retry that fails with any other error, the relay's behaviour and note are unchanged.
- Given a replacement, the silence window restarts at the replacement's timestamp, not at the start of the retry.
- Given the shared classifier, `Provider is not configured` and `has no filesystem` classify as replaceable, `insufficient_balance_error` / Insufficient Balance as billing, and ordinary errors such as a `409`, a `runtime 502` or a session-failed error as ordinary.
- Given a steward watch recovery prompt refused with a replaceable or billing provider answer, the watch stops polling on that poll, logs the provider's answer, and the dispatch job exits 1 with a line naming that answer and no further page poll.
- Given a recovery prompt refused with an ordinary error, the watch keeps polling to the end of its window and exits 0 as today.
- No new secret, variable, label or status transition is added; the unreachable-runtime retry still exits 75; the page guard's check, sentences and exit codes are unchanged.
- No printed watch line or posted relay note contains a token value from the provider text.

## Proof

- The relay dispatch and silent-wake suites: prompt throws `Provider is not configured` (one delete, one fresh trigger, outcome `replaced the session`), prompt throws `has no filesystem` (same), `insufficient_balance_error` (no delete, no trigger, note `provider refused: insufficient balance`), a second refusal after replacement (no second replacement), an ordinary error unchanged, the replacement window timestamp, and a token-bearing provider message redacted from the note. Paste the summary.
- The classifier table test beside the runtime error helpers. Paste the summary.
- The steward watch suite: a refused prompt with a provider answer ends the watch on that poll with the failed outcome, the job exits 1 with the provider line, and an ordinary refusal keeps today's wait and exit 0. Paste the summary.
- The shared daily dispatch suite, the relay server/wake-silence suites and the page guard suite stay green on the change. Paste the summaries.
- `npm run check:types` and `npm run lint` pass. Paste the pass lines.

## Open decisions

None. The developer may choose the classifier's result shape and how the watch reports its failed outcome, as long as the provider line is the job's own line, the exit is 1, and the ordinary path stays unchanged.
