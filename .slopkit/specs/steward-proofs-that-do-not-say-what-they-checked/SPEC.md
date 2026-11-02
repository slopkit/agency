---
mr_iid: 124
---
# Proofs that do not say what they checked

Three lanes in this repo published a proof last week. None of the three proof lines says how far
the proof reached, and each one was wrong in a way a reader could not see.

The nightly report printed the merge request it is about as `checking 41h` while GitLab says
`mergeable`. The webhook sweep exited non-zero with a GitLab `500` it never classified. The
integration gate printed `relay state: HTTP 401` as its last word on every timeout, and a
developer spent a wake of `!121` believing `wait-ci.sh`'s "no pipeline found" while `glab` was
rate-limiting. Six nights of `cleanup-projects` reports are the same shape: a number with no unit.

Six items do ship: four make a printed proof say what it saw and what it could not see, one stops
`wait-ci.sh` inventing a negative, and one makes the red integration run explain itself. Two of
them deploy the relay. Two further items are recorded, not built: the queue (`!4`, and the pause on
new specs) is a decision for the human, and the merge-gate approval question has to be answered
before the test that closes it can be written.

*Out of scope.* `!99`, merged 2026-10-31, already carries the stall report's read guard, the
push-sync trace, the Postgres event table and the missing-approval message. Nothing here repeats
it. Item 3 only widens the route `!99` relies on, so a red integration run gets its own explanation
instead of somebody else's.

## Evidence

All times UTC. Job IDs are `slopkit/agency` pipeline jobs. Line numbers were re-checked against
`main` while this spec was written; the ones that moved are marked.

| Fact | Where |
|---|---|
| `stalled-merges` printed `checking 41h` for `!113` | pipeline `16540` job `79330`, 2026-11-02T02:03:56 |
| `!113`, `!118`, `!119` answered `detailed_merge_status: checking` at 2026-11-02T22:0x | `GET /projects/slopkit%2Fagency/merge_requests/{113,118,119}` |
| The stale field reaches the report through a **list** read that already asks GitLab to recheck | `src/gitlab/client.ts:518-536`, `listOpenMergeRequests` passes `with_merge_status_recheck=true`; `!113` was read by single-MR `GET` |
| The tracker label is written at create only | `scripts/report-stalled-merges.ts` `syncStallIssue(…, { labels: [STALL_LABEL] })`; `src/integration/stall-issue.ts` `:213` close and `:249` update carry no labels |
| The tracker is found by that label, so a lost label means "no tracker" | `scripts/report-stalled-merges.ts:229` `client.listOpenIssuesByLabels([STALL_LABEL])` |
| `kit:refresh-webhooks` failed with an unclassified `500` twice | jobs `79334` (02:06, `16542`), `79277` (05:06, `16531`) |
| The same group enumeration page succeeds now | 100 + 100 + 87 projects, `include_subgroups=true`, 2026-11-02T22:0x |
| `test-integration-main` ended on `relay state: HTTP 401` three times | jobs `79184`, `79221`, `79260` (each exited 1) |
| `/api/events` is gated on `x-gitlab-token` and drops the body on refusal | `relay/server.ts:1146-1171`; `tests/workflow.integration.ts:273-278` prints `relay state: HTTP ${res.status}` and nothing else |
| `kit:refresh-webhooks` retries only runner and stuck failures | `templates/gitlab-ci/agentic.yml:194-213` (`retry.when`) |
| The sweep's page number is thrown away | `scripts/reconcile-project-hooks.ts:89-96` (`list projects: ${res.status} …`), `:143` `process.exit(1)` for a partial sweep |
| `wait-ci.sh` discards `glab` stderr | `scripts/wait-ci.sh:44,90` (`2>/dev/null`), `:52` (`No pipeline found`) |
| A developer reported "no pipeline found" on `!121` for a pipeline that existed | `slopkit/agency!121` note 2026-11-02T21:52:22, `kit-developer` |
| `human::approved` is the only merge edge, and nobody asks for it | `src/tools/core/gitlab-actions.ts:496-505`; `relay/dispatch.ts` has no `approved` branch |
| Three approved docs MRs sit 41 h, 31 h and 29 h with no approval | `!113`, `!118`, `!119` in the 2026-11-02 run of `report-stalled-merges` |
| The epic is not dispatchable | `!4` labels: `kit::epic`, `status::ready`; `epic-split` no longer exists in `src/` |

## Items

### Delivery shape

- **Size:** medium — four proof lines across two existing report modules, one shell helper, one
  integration test file, one relay route body and one README table row.
- **Shape:** single-task, one `kit::task` when this MR merges.
- **Rationale:** every item is the same edit shape — a read that cannot tell an error from an
  empty answer gets a third value and prints it — and all of them land in files that already share
  a test suite. Item 3's relay route is the existing `/api/events` body, not a new path; the task
  carries the relay deploy, which the deploy job already does on a default-branch merge. Items 5
  and 7 are decisions recorded below, not code.
- **The one open question the task must not guess at:** item 5's outcome depends on whether the
  integration job may hold a person token (Open question 1). Until the human answers it, task
  acceptance for item 5 is the recorded skip — never a silent wait.

### 1. The stall report says "uncomputed" instead of printing the enum — P1

**Observation.** The report printed a mergeability word it had not earned, and its closing count
gave no reader a way to see that.

**Evidence.**

- `stalledApprovedMerges` (`src/integration/approved-merge-latency.ts:171-177`) stores
  `reason: mr.detailedMergeStatus` verbatim; `reportStalledMerges` (`:186-198`) prints it.
- The same field flows into the issue digest — `stallDigest` (`src/integration/stall-issue.ts:78-91`)
  prints `${merge.reason}` and keys on it, so the phrase and the comparison key are one edit.
- `GitLabClient.listOpenMergeRequests` already sends `with_merge_status_recheck=true`
  (`src/gitlab/client.ts:536`), so the list read is not the stale one; a `checking` that arrives
  anyway is GitLab declining, not GitLab pending. `null` already means "the host did not say"
  (`:78-81`) and must not be collapsed into `checking`.

**Proposed change.**

1. One helper that turns the field into a phrase, exported for the test:

   ```ts
   /**
    * GitLab's `detailed_merge_status`, as a line a human can act on.
    *
    * `checking` is not "a merge is in progress": GitLab recomputes mergeability on push and on a
    * read that asks it to, so a `checking` that survives `with_merge_status_recheck` means GitLab
    * did not compute it. Printing the enum verbatim is how `!113` was reported as `checking 41h`
    * while it was mergeable.
    */
   export function mergeStatusNote(status: string | null): string
   ```
   `null` → `mergeability unread`; `checking`/`unchecked` → `mergeability not computed`; `mergeable`
   → `mergeable`; `conflict`/`not_mergeable` → `conflict`; `ci_must_pass` → `blocked on pipeline`;
   `not_approved` → `blocked on approval`; anything else → the string itself.
2. `reportStalledMerges` prints the phrase in place of the enum. The digest key in `stallDigest`
   keeps the **enum** (a machine key, and stable), and the human line above it carries the phrase.
3. The run's closing line counts the uncomputed ones without guessing at the total: the report
   prints `mergeability: unchecked=<n>` where `n` is the number of stalled MRs whose reason is
   `checking`, so a reader sees the report's own blind spot on the same screen.

### 2. The tracker label comes back on every run — P1

**Observation.** Two stalls in one week fell below the one-line threshold (one conflict first,
then two) and the report reported clean.

**Evidence.**

- Guards already in place: `stalledReason` returns `conflict` immediately when `hasConflicts`
  (`approved-merge-latency.ts:128`), and a failed pipeline outranks the string (`:129-131`). Both
  MRs carried a real second signal, so this is not the enum bug again.
- `src/integration/stall-issue.ts:193-206`: a zero-stall run with no open tracker returns `none`,
  and the script prints `issue: none` (`scripts/report-stalled-merges.ts:274-277`).
- The tracker is only expected to exist when the previous run had something to file, so "none" is
  a correct answer — but it is indistinguishable in the trace from "the tracker was there and the
  label was lost", which is the failure worth naming.
- A tracker whose label went missing is invisible to `report-stalled-merges.ts:229`
  (`listOpenIssuesByLabels([STALL_LABEL])`), so the next stalled run calls `createIssue` and files
  a **second** tracker for the same project.

**Proposed change.** Write the label on the re-open path and repair it on read:

1. `src/integration/stall-issue.ts`: both the close path (`:213`) and the update path (`:249`)
   send `labels` alongside their other fields, so a tracker never loses the label it is found by.
2. `scripts/report-stalled-merges.ts`: a small exported check over the same read —
   `trackerNeedsLabel(openIssues)` — and the run prints one of
   `issue: label present #<iid>` / `issue: label restored #<iid>` / `issue: no open lookup label`.
   The repair itself is the label sent by the next create/update, not a new write path.
3. `src/integration/stall-issue.test.ts`: a second run over an existing tracker sends the label;
   a run whose lookup finds nothing prints the third line instead of the first.

### 3. A red integration run says why — P2, deploys the relay

**Observation.** Three red `test-integration-main` runs ended on the same three words, and the
three words were about the reader, not about the test.

**Evidence.**

- `79184` 19:10:44, `79221` 20:25:10, `79260` 20:51:38: each waited out `AGENT_WAIT_MS` on a real
  developer/reviewer, then printed `relay state: HTTP 401`, cleaned up, exited 1.
- `tests/workflow.integration.ts:273-278` reads `/api/events` with
  `x-gitlab-token: ${process.env.KIT_WEBHOOK_TOKEN || ""}` and prints only the status on a
  non-2xx. `relay/server.ts:1156-1166` already builds a discriminating body
  (`"KIT_WEBHOOK_TOKEN unset"` / `"bad or missing x-gitlab-token"`) and it is thrown away.
- What each red run was *about* is visible only in the project it made: `715!2` sat at
  `status::deploy-approved`, `kit-developer` asked for `human::approved` at 2026-10-31T18:55:49,
  and the `[12]` wait had nothing to tell the reader at its deadline.

**Proposed change.**

1. `tests/workflow.integration.ts`: every non-2xx read prints the body —
   `relay state: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`. One helper, used by
   `dumpRelayEvents` and `dumpPushSyncLines`.
2. `dumpMrState(projectId, iid)`: one `GET`, printing
   `mr=!<iid> state=<state> labels=<labels> detailed_merge_status=<status>`. Attached to the
   `onTimeout` of `[10]`, `[11]` and `[12]` (`tests/workflow.integration.ts:937` `[10]`-`[11]`, `:1023` `[12]`).
   Never throws: a failed read prints `mr state: read failed <message>` so the deadline note is
   itself the proof it should be.
3. `relay/server.ts:1156-1166`: the refusal body gains `"expects": "x-gitlab-token = KIT_WEBHOOK_TOKEN"`,
   and the success body carries the same `expects` so a green run's dump says what it sent. Status
   code, `Content-Type`, fail-closed order and every other gate unchanged.
4. `relay/README.md`: `GET /api/events?limit=N` joins the route table with one sentence — the only
   `/api/*` route a pipeline can read; it takes `x-gitlab-token` = `KIT_WEBHOOK_TOKEN`, not a
   console session.

### 4. A sweep that is refused an answer is retried and names the page — P2

**Observation.** The nightly webhook sweep failed on the same instance blip twice in one night and
each time exited with the same code it uses when a project's hook is genuinely wrong.

**Evidence.**

- Job `79334` (pipeline `16542`, 02:06): `list projects: 500 {"message":"500 Internal Server
  Error"}`. Job `79277` (pipeline `16531`, 05:06): the same. The same request answers 200 now (287
  projects, three pages).
- `templates/gitlab-ci/agentic.yml:194-213`: `retry.when` is `runner_system_failure` and
  `stuck_or_timeout_failure`, so a `script_failure` — the 500 — is never retried.
- `scripts/reconcile-project-hooks.ts:89-96` loses the page number, and `:143` uses `exit(1)` for
  the partial sweep and for a broken enumeration alike.

**Proposed change.**

1. `listGroupProjects` retries the two responses that are not answers: `429` after `Retry-After`
   (capped at 30 s, three attempts) and `5xx`/network (1 s, 2 s, 4 s). Every throw names the page:
   `list projects: page 2: 500 …`. Exported so a test drives a fake `fetch`.
2. `main()`: keep `process.exitCode = 1` for a partial sweep, add `process.exitCode = 2` when the
   enumeration itself failed — the only condition that means "we never asked".
3. `templates/gitlab-ci/agentic.yml`: `retry: exit_codes: [2]` on `kit:refresh-webhooks`, beside the
   existing `when:` list.
4. `src/ci/refresh-webhooks-job.test.ts`: assert the job block carries `retry: exit_codes: [2]`, so
   the script's exit 2 and the job's retry cannot drift apart.

### 5. The merge gate's second exit, as the integration test can and cannot reach it — P1, recorded

**Observation.** `715!2` has sat at `status::deploy-approved` since 2026-10-31 with the developer
asking for an approval no session in that project can give.

**Evidence.**

- `src/tools/core/gitlab-actions.ts:496-505` refuses with `not_human_approved` and names both
  doors: the Approve button, or `status::deploy-approved` for the developer lane. The second door
  is already satisfied; the first needs a person.
- `relay/server.ts:1639-1697` (`reconcileMergeApproval`) mirrors an approval GitLab already holds
  on merge, and logs `relay: mr merged with no human approval` otherwise. Nothing writes the label
  before a merge — by design, and this spec does not change that. **A gate that can be switched off
  by project configuration is not a gate.**
- `tests/workflow.integration.ts:1003-1023` (`[12]`) waits on a merge with no way to tell "the
  developer is stuck" from "no human exists here".

**Proposed change (bounded by Open question 1).**

1. `[12]` reads the project's configuration first and prints it:
   `[12] merge gate: approvals_required=<n> pipeline_required=<bool>` from
   `GET /projects/{id}/approval_rules` and `GET /projects/{id}`.
2. With `approvals_required === 0` and no pipeline requirement, the step does not post as an agent.
   It records `human::approved not available in this environment; merge gate untested` — a
   recorded skip, not a timeout — unless the human allows a person token in the job
   (`AGENT_HUMAN_TOKEN`), in which case it approves as that person and logs
   `[12] stepping in for the human: this project requires no approval`.
3. `relay/README.md`: the "Any MR merge" row names the other end — a person's approval is the
   `approved` event, never the `merge` event.

**Not built in this task's first pass:** step 2's token path waits on Open question 1. The print
and the recorded skip do not.

### 6. `wait-ci.sh` stops inventing a negative — P2

**Observation.** The helper every agent is told to run after a push turns any failed read into
"no pipeline found", and did so twice on `!121`.

**Evidence.**

- `scripts/wait-ci.sh:44`, `:90` pipe every `glab api` through `2>/dev/null`; `:44-52` then
  prints `ERROR: No pipeline found for commit $COMMIT_SHA` and exits 1. `AGENTS.md` tells every
  agent to use it.
- `slopkit/agency!121`, note 2026-11-02T21:52:22: the pipeline existed; `glab` answered `429`.

**Proposed change.**

1. One read function that keeps stderr and retries a rate limit: `429` / `rate limit` /
   `retry-after`, three attempts with `sleep 5` then `sleep 10`; any other failure prints
   `ERROR: glab api <path> failed (exit <rc>): <first 300 chars of stderr>` and exits **3**.
2. Both reads and the jobs read go through it. `No pipeline found for commit … (read succeeded)`
   is only reachable from a `200` with an empty list, so the phrase only ever means what it says.
3. A network-free self-check the package suite can run: `WAIT_CI_SELFTEST=1 bash scripts/wait-ci.sh`
   drives the read against a stub answering `429` twice then `200`, and against one answering `403`,
   printing `selftest: rate-limit-recovered` and `selftest: auth-error-reported`.
4. One line in the script header: exit `1` means "read succeeded, nothing there",
   `3` means "could not read".

### 7. The queue — P1, process only, for the human to accept or drop

No file edits; recorded so the decision is not lost with the week.

1. `!4` (`kit::epic`, `status::ready`, last touched 2026-10-31T09:24) asks for an `epic-split` that
   no longer exists. Close it, or reopen it as a `kit::task` carrying the parts that still apply.
2. New specs pause while three `status::approved` MRs wait on the same act. Today that is `!113`,
   `!118`, `!119` — all reviewed green, all `approved_by: []`.

## Priority and delivery

| # | Item | Prio | In this task |
|---|------|------|--------------|
| 1 | mergeability phrase + uncomputed count | P1 | yes |
| 2 | tracker label kept on close/update, and reported | P1 | yes |
| 4 | sweep retries the not-an-answer, names the page, exits 2 | P2 | yes |
| 6 | `wait-ci.sh` stops inventing a negative | P2 | yes |
| 3 | a red integration run says why (relay deploy) | P2 | yes |
| 5 | the gate's second exit, as far as a test can reach it (relay deploy) | P1 | print + recorded skip; token path waits on Open question 1 |
| 7 | the queue | P1 | recorded, no code |

Both relay items ship in the same task because they touch different halves of one route's
behaviour and one deploy cycle covers both; a green deploy of the logging half must not be taken as
item 5's acceptance, which is its own recorded line.

## Research

- GitLab REST pagination: `X-Total` / `X-Total-Pages` are not guaranteed on collections, so a
  client must page until a short batch — which is what `listGroupProjects` does, and why item 4's
  fix is retries and page numbers rather than a total. <https://docs.gitlab.com/api/rest/>
- GitLab rate limits: honour `Retry-After` on `429`, back off exponentially, treat the limit as
  temporary rather than as an answer. <https://docs.gitlab.com/user/gitlab_com/rate_limits/>
- A tool result that cannot tell an error from an empty answer is a named failure mode for agents:
  return an explicit status and retry guidance instead of an empty list. This is item 6 in one
  sentence. <https://www.anthropic.com/engineering/writing-tools-for-agents>
- A gate that escalates on absence of evidence must not land the uncomputable case on the
  permissive side; the classifier has to be three-valued. Items 1 and 6 are that rule.

## Open questions

1. **Item 5 only.** May the integration job hold a person token (`AGENT_HUMAN_TOKEN`) so `[12]` can
   press Approve as a human? If no, the step records the skip and those projects never test the
   merge gate end to end. Everything else in this spec ships without the answer.
2. **Item 7 only.** `!4`: close, or retype to `kit::task`? And does the queue pause on new specs
   hold?
