---
title: A steward run that answers and does nothing is prompted once, not waited on
status: "status::draft"
kind: task
spec: steward-a-run-that-answers-and-does-nothing
source_mr_iid: 267
split_from_mr_iid: 267
mr_iid: 272
---
# A steward run that answers and does nothing is prompted once, not waited on

**Outcome:** a scheduled steward dispatch that ends its turn without the day's page is prompted a
second time, in the same session, minutes after it stops; the dispatch job exits `0` either way and
its log says whether the run is working or finished; the guard job keeps its own red, and both
jobs decide "the page is missing" through one reader.
**Spec:** `.slopkit/specs/steward-a-run-that-answers-and-does-nothing/SPEC.md`, user stories 1 to 3.

## Problem and evidence

Two nightly runs dispatched, answered, and produced nothing, and no job said so.

| night | dispatch job | session shape | guard job | guard line |
|---|---|---|---|---|
| 2026-11-25 | `91699` `verdict=accepted` | 7 batches, 0 tool calls, 1 submission | `91700` | `MISSING … after 120 attempt(s) (1827s)` |
| 2026-11-28 | `93290` `verdict=accepted` | 7 batches, 0 tool calls, 1 submission | `93291` | `MISSING … after 120 attempt(s) (1824s)` |

A working night is 416 s from dispatch to page (`2026-11-27`, found at attempt 28). So the failure
is not slowness: the turn was over before the guard was a fifth of the way through its budget, and
the guard is a page-watcher that cannot tell a finished session from a thinking one.

The dispatch line is a receipt by design. `verdict=accepted` in
[`src/runtime/daily-session.ts`](../../../src/runtime/daily-session.ts) is "a verdict about the turn
starting, never about the work the turn produces", and nothing reads the session again until the
night after. The page is the only later check, so a finished turn and a slow one produce the same
half-hour of `404`s.

The cost is a lost review: `roles/steward/daily/2026-11-28.md` was never written, so the run that
should have read it had nothing to read. On 11-28 the miss also arrived in a morning with four red
pipelines, so the one job that named it read as background noise.

## In scope

### One reader for the page

The page location and the four classes (`present`, `not-yet`, `cannot-read`, `could-not-read`) exist
once today, in the guard. They move to a reader both callers import, and the reader answers one
question: given the date and a credential, what did the page say. It owns the memory project, the
raw path, the URL built on the shared endpoint rule, the request and the body cancel, and it returns
the answer plus its class. The guard keeps its loop, its budget, its attempt lines and its sentences.
The classes themselves do not change: `not-yet` is `404`, `cannot-read` is a permanent `4xx`,
`could-not-read` is a transient `4xx`, a `5xx` or a thrown read.

The reader takes no package dependency, transitively, because the guard's job runs with no
`node_modules`. The guard already imports only relative modules and Node built-ins; the new chain
has to keep that true.

### The watch: after a successful dispatch, the job watches the run it dispatched

It polls the page on the guard's own 15-second spacing for a bounded window, default 720 s, and the
page class decides what happens next:

| page answer | class | the watch does |
|---|---|---|
| `2xx` | `present` | ends the watch and prints its closing line |
| `404` | `not-yet` | reads the day's session and decides from it |
| `401`, `403`, other permanent `4xx` | `cannot-read` | ends the watch, prompts nothing, prints the closing line; the guard owns the red |
| `408`, `429`, `5xx`, thrown read | `could-not-read` | polls again; never reads the session and never prompts |

The `cannot-read` row is the one the current draft left open. Asking again cannot change a credential
answer, and a page the watch cannot see is not proof the page is absent, so the watch must not treat
it as a miss.

On a `not-yet`, the watch reads today's session by the name it just dispatched and judges it with
the working-versus-finished rule the repository already uses, `isWorkingStatus` from
[`src/runtime/session.ts`](../../../src/runtime/session.ts): live and not `idle` (the relay's
silent-wake detector reads the same function).

| session answer | the watch does |
|---|---|
| `running` or `creating` | waits, nothing else |
| `idle` | the one recovery prompt, then keeps polling |
| `failed`, or parked (a resumable status) | attempts the one prompt, reports a refusal once, keeps polling |
| no session under the name | prompts nothing, reports `session=absent`, keeps polling |

The recovery prompt goes to that same session and names the day's page and the work: write
`roles/steward/daily/<date>.md` and continue the review. It is the only prompt the watch ever sends.
The `prompted=` count in the closing line counts prompts the runtime accepted; a refusal is its own
line and is not retried.

Recovery is a prompt, never a re-create or a resume:

- A second session would mean a second clone, a second transcript, and two writers on one page.
- A resume is not needed for the night this is built for. The observed failure ends its turn, and a
  turn that ends leaves the session live and `idle`, which takes a prompt in place. A parked or
  failed session at watch time would need the runtime client's `resume`, which the daily dispatch
  client does not hold, and adding it would be a second recovery policy. The guard still reds that
  night, and the refusal line says why.
- Nothing the watch does creates or deletes a session. The dispatch's replacement of a stale
  same-day session happens before the watch and is unchanged.

The watch uses the date the dispatch used, taken once at the start, so a run that crosses UTC
midnight still watches the page it dispatched for.

### Reads never decide anything

A page read that throws is `could-not-read` and a session read that throws is "try again next poll".
Neither is a verdict, and neither sends a prompt. A prompt the runtime refuses is reported once and
not retried: one prompt is the whole recovery policy. This is the dispatch's own read-back rule
applied to the watch.

### The watch does not move the red

A window that ends without a page exits `0` and prints one closing line carrying what it saw and
whether it prompted, for example `watch page=missing session=idle prompted=1`. `missing` is the log
word for the `not-yet` class, the same word the guard's sentence uses. The guard job is still the
thing that fails the pipeline, and its `MISSING` / `COULD NOT READ` / `CANNOT READ` sentences are
unchanged.

The dispatch's exit codes keep their meanings, `75` included, so its existing retry-on-`75` rule
still describes the same failure. A dispatch that never produced a session (a refusal, a
configuration error, a handoff that reached nothing) does not sit out a twelve-minute watch before
failing.

### One line per event in the dispatch job's log

The receipt, one line per page read with its class, one line per session read with the status it
saw, the prompt if one was sent (or the refusal), and one closing line. Two nights of this shape
were only legible in retrospect because those facts were spread across three jobs.

The window is a CLI flag on the dispatch entry, defaulting to 720 s, mirroring the guard's
`--wait-s`. The `steward-review` job passes nothing, so the default is the policy.

## Out of scope

- Why a turn can answer with zero tool calls. This makes the failure visible and recoverable, not
  impossible.
- Resuming a parked session, or replacing a failed one. Prompt only; the guard owns nights the
  prompt cannot rescue.
- The guard's own budget, its job name, its exit codes, and any credential it might gain: it still
  reads nothing but GitLab.
- The silent-wake detector's stuck-`creating` exception. `isWorkingStatus` reads `creating` as
  working, so a create that never lands is waited on here and caught by the guard's page check.
- Any pipeline change beyond what the dispatch job needs to pass the watch window and its setting.
- Re-prompting more than once, or re-dispatching, on a night where the session is still working when
  the window ends. The guard is the only thing that sees the whole half hour.
- The dispatch's replacement of a stale same-day session and its retry ladder for reads that ran
  out. The watch sits after both.
- The `wait` failures from 2026-11-28; the deploy lane owns those.

## Risks and unknowns

- **The guard's job installs nothing.** A reader whose import chain reaches a package breaks a job
  that has no `npm ci`, and the break only shows on the next schedule. Check: load the guard entry
  with `node_modules` absent (its arg parser exits `2` before any network read). Fallback: keep the
  reader under `scripts/` with the same no-dependency rule and import it from the dispatch side.
- **`cannot-read` is not `not-yet`.** Treating a `401`/`403` as a miss would prompt a session to
  rewrite a page the job merely cannot see, and would log the wrong diagnosis. Check: one case per
  class, with the `cannot-read` case asserting no prompt and no retry.
- **A refusal could look like a slow night.** If the watch runs after a dispatch that failed, a red
  job becomes a red job twelve minutes later. Check: the refusal and unreachable paths of the
  dispatch suite still publish their log lines with no watch output and no delay.
- **A missing session is not a failed read.** The watch reads by name; if a session is gone the read
  answers "not there", which is reported, whereas a read that threw is a retry. Conflating them
  either prompts nothing on a dead night or prompts through a runtime outage. Check: one case per
  outcome.
- **The dispatch's own prompt is not the watch's.** A dispatch that found a live same-day session
  prompted it. That must not suppress the watch's recovery if that session then ends without the
  page, and it must not count as a prompt the watch sent. Check: a dispatch whose prompt leaves the
  session working shows `prompted=0`; one whose turn ends idle shows `prompted=1`.
- **Once means once.** A session that is working, then idle, then finished must still collect a
  single prompt across the whole window. Check: a fake runtime whose status sequence falls from
  working to idle and stays there, asserting one prompt.
- **The first poll can catch an idle turn.** The watch may find `idle` within the first interval and
  prompt a session whose turn just ended. That is the case it is built for; the cost is one prompt,
  never a second session.
- **A parked or failed session will refuse the prompt.** The line has to say so rather than leave a
  reader thinking the recovery ran. Check: a fake client whose `prompt` throws for such a status
  yields one refusal line, `prompted=0`, exit `0`, and no `create`/`delete` call.
- **The date must not be re-read.** A run that dispatches just before UTC midnight and watches past
  it must keep looking for the dispatched day's page. Check: a fixed clock whose date rolls over
  during the watch.
- **Response bodies.** Forty-eight polls that read the status and abandon the body leak sockets on a
  long-lived runner. The reader cancels the body like the guard does. Check: the existing guard case
  that reads a status and the new watch cases share the reader, so there is one place to get it
  right.
- **Wall clock inside the schedule.** The dispatch job grows by up to the window, and the guard's
  budget is fixed at 1800 s. Check: assert the numbers from the exported constants, 720 (window) +
  400 (one full dispatch retry ladder, `DISPATCH_BUDGET_MS.max`) = 1120, under the guard's 1800;
  the remainder pays for the job's setup and a second ladder. Do not prove this by waiting.
- **The prompt is not an injection surface.** It is a fixed sentence plus a `YYYY-MM-DD` date read
  from the clock, and the page path is built from the same date. No runtime text, page content or
  comment reaches either. The watch uses the group token the job already sets for the guard, so it
  gains no scope.

## Dependencies

None. The guard suite and the dispatch suite both run in the package's tests today, and the shared
reader lands with the watch that needs it. The two maintenance jobs already start together with no
ordering, and the watch adds no `need` between them.

## Approach

The reader is one function that answers one page read with its class, plus the constants that say
where the page lives. It stays free of the runtime client and of every package, because the guard's
job installs nothing. The guard's loop, sentences and exit codes stay in the guard.

The watch belongs beside the steward dispatch, not inside the shared daily-session algorithm: the
guardian and janitor have no page and must not grow a twelve-minute tail. The dispatch entry
composes dispatch then watch and takes the injected client, page reader, clock and sleeper, so the
suite can drive the four states without an HTTP hop. The CLI's `main` is the thin wiring: the
runtime client from the environment, the GitLab page reader with the job's own credential, and the
date.

Recovery is a prompt on the same session, which is the trade the relay's silent-wake recovery
already makes. Rejected: letting the guard judge the session instead of the page (it would move the
runtime credential into the one job that deliberately holds only its GitLab token, and ask "is it
working?" at the end instead of the beginning); running the watch inside `dispatchDailySession`
(three roles pay for one role's page); recovering with a new session (two writers on one page).

## Acceptance criteria

- A page that is already present ends the watch on the first read, without reading the session and
  without prompting.
- A session that stays working and never writes the page leaves the job exited `0` with
  `prompted=0` and a closing line naming the status it last saw.
- A session that is `idle` while the page is `404` is prompted exactly once; the prompt names the
  day's page and asks the next turn to write it and continue the review; a page read follows the
  prompt; the closing line reports one prompt.
- A session that recovers after the prompt stops the watch as soon as the page appears, and still
  reports one prompt.
- A session observed working and later `idle` collects one prompt, not one per poll.
- A session read that throws prompts nothing and fails nothing; the next poll reads again.
- A page read that throws is not treated as an absent page: it sends no prompt, and the closing line
  reports `could-not-read` when the window ends that way.
- A `401` or `403` page answer ends the watch with no prompt and `page=cannot-read`; the guard still
  fails the pipeline with its own sentence.
- A prompt the runtime refuses is reported once in the job log, not retried, does not increment
  `prompted`, and the job still exits `0` at the end of its window.
- A session that is gone under that name prompts nothing and reports `session=absent`.
- A dispatch that produced no session writes no watch output and fails with its existing exit code
  and its existing delay.
- The watch polls for the date it dispatched, including across UTC midnight.
- Both callers classify a page answer into the same four classes through one reader; the guard's
  four classes, budget, attempt lines and `MISSING` / `COULD NOT READ` / `CANNOT READ` sentences are
  unchanged.
- The guard still runs in a job that installs nothing.
- The default window is 720 s and ends before the guard's budget given one full dispatch retry
  ladder.

## Proof

- The package test run, with the dispatch-entry suite gaining the states against a fake runtime
  client and a fake page reader: page present on the first read; working to the end of the window;
  `idle` with no page (one prompt whose text names the day's page, then a further read); a session
  read that throws; a throwing page read; a `403`; a refused prompt; a working-then-idle sequence
  that still prompts once; an absent session; and a clock that crosses midnight. Paste the summary.
- The guard suite stays green on the extracted reader, asserting the classes on the reader and the
  sentences and exit codes through the guard. Paste the summary.
- `npm run check:types` and `npm run lint` on the change. Paste the pass lines.
- Loading the guard entry in a tree with no `node_modules` (`node --experimental-strip-types
  scripts/assert-steward-page.ts --date nope`, which exits `2` before any network read) proves the
  new import chain still needs nothing installed. Paste the exit status.
- One assertion prints the three numbers from the exported constants (720, 400, 1800) and their
  relationship, so a future change to any of them is visible.
- The first `KIT_RUN_MAINTENANCE=1` schedule after merge: `steward-review`'s log shows the receipt,
  one line per page and session read, and one closing line, and its job duration; `steward-page`
  behaves as before. If that night's session works, the proof of recovery is the line `prompted=1`
  on the next night it does not.

## Open decisions

None. The window is a flag on the dispatch entry defaulting to 720 s, and the job passes nothing, so
the default is what runs. The developer may wire an environment fallback if the flag alone proves
awkward, as long as the default and the closing line stay as written.
