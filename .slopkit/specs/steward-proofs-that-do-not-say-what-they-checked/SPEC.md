---
mr_iid: 124
---
# Proofs that do not say what they checked

Three lanes in this repo published a proof last week. None of the three proof lines says how far
the proof reached, and each one was wrong in a way a reader could not see.

The nightly report labelled the merge request it is about `checking` while GitLab says
`mergeable`. The webhook sweep exited non-zero with a GitLab `500` it never classified. The
integration gate printed `relay state: HTTP 401` as its last word on every timeout, and a
developer spent a wake of `!121` believing `wait-ci.sh`'s "no pipeline found" while `glab` was
rate-limiting. Six nights of `cleanup-projects` reports are the same shape: a number with no unit.

This spec proposes seven items in three groups. The first group makes each of those three proofs
say what it saw and what it could not see. The second answers three gaps the code left open
between a printed claim and the code that holds it. The third is the queue. Two items do not
ship as ordinary tasks: item 3 touches `/api/events`, which is the relay's one CI-readable
route, and item 5 changes a rule in the relay's dispatch path. Both are labelled.

*Out of scope.* `!99`, merged 2026-10-31, already carries the stall report's read guard, the
push-sync trace, the Postgres event table and the missing-approval message. Nothing here repeats
it. Item 3 only widens the route `!99` relies on, so that a red integration run gets its own
explanation instead of somebody else's.

## Evidence

All times UTC. Job IDs are `slopkit/agency` pipeline jobs.

| Fact | Where |
|---|---|
| `stalled-merges` `79330` printed `checking 41h` for `!113` | pipeline `16540`, 2026-11-02T02:03:56 |
| `!113`, `!118`, `!119` answered `detailed_merge_status: checking` at 2026-11-02T22:0x | `GET /projects/slopkit%2Fagency/merge_requests/{113,118,119}` |
| The stall report writes its tracker label on create only | `scripts/report-stalled-merges.ts`, `ensureStallLabel` + `labels: [STALL_LABEL]` |
| `kit:refresh-webhooks` failed with an unclassified `500` twice | jobs `79334` (02:06, `16542`), `79277` (05:06, `16531`) |
| The same group enumeration page succeeds now | 100 + 100 + 87 projects, `include_subgroups=true`, 2026-11-02T22:0x |
| `test-integration-main` ended on `relay state: HTTP 401` three times | jobs `79184` (exited 1), `79221` (exited 1), `79260` (exited 1) |
| The relay serves `/api/events` only for `x-gitlab-token` | `relay/server.ts:1148-1170`; anonymous and wrong-token reads answered `401` at 2026-11-02T22:0x |
| `script_failure` for an `api-4xx/5xx` response is not retried | `templates/gitlab-ci/agentic.yml:194-217` (`retry.when`: runner and stuck only) |
| `cleanup-projects` `79467` closed on `deleted=0 failed=188` with 188 × `403` | pipeline `16540`, 2026-11-02T21:56 |
| A completed test project keeps `!2` open at `status::deploy-approved` | project `715`, `GET /merge_requests/2`, `GET /merge_requests/2/notes` |
| The developer asked for the approval in that test project | `715!2` note 2026-10-31T18:55:49, `kit-developer` |
| `wait-ci.sh` discards `glab` stderr | `scripts/wait-ci.sh:44,74` (`2>/dev/null`), `:59` (`No pipeline found`) |
| A developer reported "no pipeline found" on `!121` for a pipeline that existed | `slopkit/agency!121` note 2026-11-02T21:52:22, `kit-developer` |
| `human::approved` is the only merge edge, and nobody asks for it | `src/tools/core/gitlab-actions.ts:496-505`; `relay/dispatch.ts` (no `approved`/`approval` branch) |
| Three approved docs MRs sit 41 h, 31 h and 29 h with no approval | `!113`, `!118`, `!119` in the 2026-11-02 run of `report-stalled-merges` |
| The gate never learns that the project's approval rule is optional | no match for `approvals_before_merge`, `approval_rules` or `requires_approval` in `src/`, `scripts/`, `relay/`, `tests/` |
| The epic is not dispatchable | `!4` labels: `kit::epic`, `status::ready`; `epic-split` no longer exists in `src/` |

## Items

### 1. The stall report decides `checking` by not looking — P1

**Observation.** The last bullet of last night's tracker names one thing the report cannot know.

**Evidence.**

- Pipeline `16540`, job `79330`, 2026-11-02T02:03:56:
  `stalled !113 status::approved checking 41h`.
- `GET /projects/slopkit%2Fagency/merge_requests/113`, same day: `detailed_merge_status:
  "checking"` — GitLab does not recompute mergeability for an MR nobody has pushed to recently,
  so the field is a stale answer, not a pending one. The report prints it verbatim.
- `scripts/report-stalled-merges.ts`, `latestPipeline()` (a per-candidate read that can fail on
  rate limits) and `approvedAt()` already log `pipelines unreadable` and `label events unreadable`
  and return `null`. `detailedMergeStatus` has no such branch.

**Proposed change.** `scripts/report-stalled-merges.ts`:

1. Map the field to a phrase instead of printing the enum, in one exported helper so the test can
   read it:

   ```ts
   /**
    * GitLab's `detailed_merge_status`, as a line a human can act on.
    *
    * `checking` is not "a merge is in progress": GitLab recomputes mergeability on push and on
    * some reads, so an MR nobody has touched answers `checking` until something makes it look
    * again. Printing the enum verbatim is how `!113` was reported as `checking 41h` while it was
    * mergeable.
    */
   export function mergeStatusNote(status: string | null): string {
     switch (status) {
       case null: return "mergeability unread";
       case "checking":
       case "unchecked": return "mergeability not computed by GitLab (no push since)";
       case "mergeable": return "mergeable";
       case "not_mergeable": return "conflict";
       case "ci_must_pass": return "blocked on pipeline";
       case "not_approved": return "blocked on approval";
       default: return status;
     }
   }
   ```

2. Print it on the same line as the age: `stalled !113 status::approved mergeability not computed
   by GitLab (no push since) 41h`.

3. Append one closing line, always, with the count of candidates whose mergeability came back
   uncomputed: `mergeability: computed=2 unchecked=1`.

### 2. The tracker label is written once and read every night — P1

**Observation.** The report's own tracker is found by a label that only the create call ever puts
on it.

**Evidence.**

- `scripts/report-stalled-merges.ts`: `ensureStallLabel(client)` then
  `syncStallIssue(..., { labels: [STALL_LABEL], ... })`.
- `src/integration/stall-issue.ts:213` closes the issue with `{ state_event: "close" }` and never
  touches labels; `:249` re-opens it with a `description` write and no label.
- `STALL_LABEL` itself carries a comment saying the label marks the report issue "rather than a
  work item", and that this job "must keep running as the group token and never as a `kit-*`
  identity".

**Proposed change.**

1. `src/integration/stall-issue.ts`: an existing issue gets its labels back on every run —
   `api.updateIssue(existing.iid, { labels: opts.labels.join(",") })` on the re-open path, and on
   the update path only when `!existing.labels?.includes(opts.labels[0])`. Widen
   `StallIssueApi.listOpen` to return `labels` (GitLab already does).
2. `scripts/report-stalled-merges.ts`: export `missingTrackerLabel(openIssues)` — true when the
   newest issue carrying no `kit::stalled-merges` label is titled like a tracker (it is the one
   `recordedScan()` just parsed). The run then prints `issue: label restored #<iid>` or
   `issue: tracker has no kit::stalled-merges label and could not be relabelled`.
3. A unit test in `src/integration/stall-issue.test.ts` that a second run over a tracker with no
   labels writes them back.

### 3. A red integration run explains itself — P2, deploys the relay

**Observation.** Three red `test-integration-main` runs ended on the same three words, and the
three words are about us, not about the test.

**Evidence.**

- `79184` 19:10:44, `79221` 20:25:10, `79260` 20:51:38: each waits out `AGENT_WAIT_MS` on a real
  developer/reviewer and then prints `relay state: HTTP 401`, cleans up, exits 1.
- `tests/workflow.integration.ts:275-279` reads `/api/events` with `x-gitlab-token:
  ${process.env.KIT_WEBHOOK_TOKEN || ""}`. `relay/server.ts:1148-1157` answers `401` for a missing
  or wrong token, and its body says which (`"KIT_WEBHOOK_TOKEN unset"` / `"bad or missing
  x-gitlab-token"`). The test prints the status and drops the body.
- Live at 2026-11-02T22:0x: `/api/events` without a token → `401`, with a wrong token → `401`.
- What each red run was actually about is visible only in the project it made: `slopkit/agency`
  project `715` (`test-mvwrb3z4-umft0l`) `!2` has `status::deploy-approved` and no merge, and
  `kit-developer` asked for `human::approved` at 18:55:49 on 2026-10-31. The wait that timed out
  was waiting for something no session in that project can produce.

**Proposed change.**

1. `tests/workflow.integration.ts`: in `dumpRelayEvents` / `dumpPushSyncLines`, read the body on a
   non-2xx and print it: `relay state: HTTP ${res.status} ${(await res.text()).slice(0, 200)}`.
2. Add `dumpMrState(projectId, iid)` and call it from the `onTimeout` of `[10]`, `[11]` and `[12]`:
   one `GET` printing `mr=!<iid> state=<state> labels=<labels> detailed_merge_status=<status>`.
   The `[12]` timeout then says `blocked on approval` instead of nothing.
3. `relay/server.ts`: the route's refusal names the variable and the header it wanted —
   `{"error":"bad or missing x-gitlab-token","expects":"x-gitlab-token = KIT_WEBHOOK_TOKEN"}` —
   and the same body goes on the 200 as `expects` when the token matched. Keep it
   `Content-Type: application/json`, keep the fail-closed order, keep every other gate.
4. `relay/README.md`: add `GET /api/events?limit=N` to the route table with the sentence "the one
   `/api/*` route a pipeline can read: it takes `x-gitlab-token` = `KIT_WEBHOOK_TOKEN`, not a
   console session."

Why this is not a `kit::task`: it edits the only CI-readable relay route, so it deploys itself
when it merges.

### 4. A scheduled sweep that answers `500` is retried, and says which page — P2

**Observation.** The nightly webhook sweep has failed every night it ran, on the first page of a
three-page read, and exits `1` — the same exit it uses when a single project's hook is wrong.

**Evidence.**

- Job `79334` (pipeline `16542`, 02:06): `list projects: 500 {"message":"500 Internal Server
  Error"}` after 40 s, exit 1. Job `79277` (pipeline `16531`, 05:06): the same, after 26 s.
- The same request answers `200` now — 287 projects across three pages, `include_subgroups=true` —
  (2026-11-02T22:0x). So the job is right and the instance blipped — a case the job treats as
  fatal.
- `templates/gitlab-ci/agentic.yml:194-217`: `retry.when` is `runner_system_failure` and
  `stuck_or_timeout_failure` only. A `script_failure` is never retried, so the 05:00 job that ran
  50 minutes later failed on the same blip independently.
- `scripts/reconcile-project-hooks.ts:96`: `throw new Error(\`list projects: ${res.status} ...\`)`
  loses the page number.

**Proposed change.**

1. `scripts/reconcile-project-hooks.ts`: `listGroupProjects` retries the two responses that are
   not answers — `429` (after `Retry-After`, capped at 30 s, three attempts) and `5xx`/network
   (exponential 1 s, 2 s, 4 s) — and includes the page in every throw:
   `list projects: page 2/…: 500`. Export it so a test drives a fake `fetch`.
2. Same file, `main()`: `process.exitCode = 1` for a partial sweep (already) and a distinct
   `process.exitCode = 2` when the enumeration itself failed, so a trace tells the two apart.
3. `templates/gitlab-ci/agentic.yml`, `kit:refresh-webhooks`: add the job-level marker GitLab reads
   for a transient API failure —
   `retry:exit_codes: [2]` — and keep the existing `when:` list.

4. `src/ci/refresh-webhooks-job.test.ts`: a case asserting the job block contains
   `retry:exit_codes` with the same value the script uses, so the pair cannot drift.

### 5. A project that needs no approval never routes anywhere — P1, changes the relay

**Observation.** The gate that stops a merge now names two exits. Only one of them is reachable
for a project whose approval rule is optional — and that is every project the integration suite
makes.

**Evidence.**

- `agency!81`, shipped before this window, put the approval in front of a bare project: before it,
  `kit-developer` merged `!2` itself; on 2026-10-31 it could not. `gitlab-actions.ts:496-505`
  refuses with `not_human_approved: approve the MR in GitLab (writes human::approved), or reach
  status::deploy-approved so the developer lane merges`.
- That second exit needs a test to move the MR *away* from `deploy-approved`. Nothing does: the
  integration run leaves `!2` at `status::deploy-approved`, which is one of the three states the
  gate names as satisfied but not sufficient.
- No code in this repo reads a project's approval configuration: zero matches for
  `approvals_before_merge`, `approval_rules` or `requires_approval` under `src/`, `scripts/`,
  `relay/`, `tests/`.
- Consequence, three times on 2026-10-31 (jobs `79184`, `79221`, `79260`): 900 s spent waiting on
  a merge that cannot happen, and a red gate on a change that had nothing to do with the gate.

I am not asking for a bypass. A gate that can be switched off by configuration is not a gate.

**Proposed change.**

1. `tests/workflow.integration.ts`, `[12]`: before waiting, ask GitLab whether this project grants
   merges on the board —
   `GET /projects/{id}` → `only_allow_merge_if_pipeline_succeeds`,
   `GET /projects/{id}/approval_rules` → `approvals_required`. Print
   `[12] merge gate: gitlab-merge=true|false approvals_required=<n>`.
2. When `approvals_required === 0` and `only_allow_merge_if_pipeline_succeeds === false`, the test
   asserts the gate *as an agent sees it*: post nothing, call nothing — instead click Approve the
   way a person would (`POST /projects/{id}/merge_requests/{iid}/approve` as the run's human
   token when `AGENT_HUMAN_TOKEN` is set), with the log line `[12] stepping in for the human:
   this project requires no approval`. With no such token the step records
   `human::approved not available in this environment; merge gate untested` — a recorded skip, not
   a timeout.
3. `relay/README.md`, "Any MR merge" row of the webhook table: name the other end —
   `A merge by a person whose project requires no approval is the `approve` event; the mirror
   writes `human::approved` from `approved`, never from `merge`.` — which is what
   `!99` item 4 measured on this repo's `!98`.

Why this is not a `kit::task`: it adds a path to the relay's dispatch rules and needs the human
input named below before it can be finished.

### 6. `wait-ci.sh` cannot tell "no pipeline" from "I was throttled" — P2

**Observation.** The CI helper the developer lane is told to use invents a negative result from any
failed read, and did so twice on `!121`.

**Evidence.**

- `scripts/wait-ci.sh:44` and `:74` pipe every `glab api` through `2>/dev/null`; `:59` then prints
  `ERROR: No pipeline found for commit $COMMIT_SHA` and exits `1`.
- `AGENTS.md:5-15` tells every agent to use it after a push.
- `slopkit/agency!121`, note 2026-11-02T21:52:22 (`kit-developer`): "It was only ever `running`. My
  earlier 'no pipeline found' report was `glab` returning `HTTP 429` (rate-limited), with the error
  swallowed by `wait-ci.sh` routing stderr to `/dev/null`. The script cannot distinguish
  'rate-limited' from 'no pipeline exists', and it reported the absence confidently both times."

**Proposed change.** `scripts/wait-ci.sh`:

1. One function does the read, and it says what happened:

   ```bash
   # `glab api` writes errors to stderr; that text is the only thing that can tell
   # a rate limit from a commit with no pipeline, so it is kept and read.
   api() {  # api <path>  → JSON on stdout, or exit 2 after a retryable failure
     local out rc attempt
     for attempt in 1 2 3; do
       out=$(glab api "$1" 2>/tmp/wait-ci.err); rc=$?
       if [ $rc -eq 0 ]; then printf '%s' "$out"; return 0; fi
       if grep -qiE '429|rate limit|retry-after' /tmp/wait-ci.err && [ $attempt -lt 3 ]; then
         sleep $((attempt * 5)); continue
       fi
       echo "ERROR: glab api $1 failed (exit $rc): $(head -c 300 /tmp/wait-ci.err)" >&2
       return 2
     done
     return 2
   }
   ```

2. Both reads go through `api`, and a failure exits `3` with the message above instead of reaching
   the `No pipeline found` branch. Only a `200` with an empty list prints `No pipeline found for
   commit … (read succeeded)`, so the phrase only ever means what it says.
3. `scripts/wait-ci.sh` gains a self-check the package suite can call without network:
   `WAIT_CI_SELFTEST=1 bash scripts/wait-ci.sh` runs `api` against a stub that answers `429`
   twice then `200`, and against one that answers `403`, printing `selftest: rate-limit-recovered`
   and `selftest: auth-error-reported`.

### 7. The queue: five MRs waiting on an act that no lane asks for — P1 (process)

**Observation.** The cross-role queue is the largest waste in the last seven days, and it is not a
bug in any agent: `human::approved` is the only edge into a merge and nothing in the system ever
asks for it on an MR that is otherwise finished.

**Evidence.**

- `!113` `status::approved` since 2026-10-31T08:50, `approved_by: []`; `!118` since 18:48,
  `approved_by: []`; `!119` since 20:28, `approved_by: []`. All three `kit::docs`, all three
  reviewed green, all three waiting on the Approve button. Last night's tracker listed all three
  (`79330`, 29-41 h).
- The integration timeout on `715!2` is the same edge, in a project with no person in it.
- `!4` (`kit::epic`, `status::ready`, last touched 2026-10-31T09:24) asks for an `epic-split` that
  no longer exists in `src/`, and its own thread shows it was deepened, never split. It has been
  open since 2026-09-19.
- Merged this window: `!121` (green, test-node and test-integration both present on `16565`),
  `!110`, `!108`, `!109` came out of `!99` in seven hours. The lane works when it is fed.

**Proposed change.** Process, not code — no file edits, listed so the human can accept or drop it:

1. Record the decision about `!4` — close it, or reopen it as a `kit::task` with the parts that
   still apply. It is currently the only `kit::epic` open and nothing can act on it.
2. When the steward opens a spec, it names the three MRs the merge gate is blocking. Done here:
   `!113`, `!118`, `!119`.
3. Keep the steward off new specs while three `status::approved` MRs wait on the same act — one
   night's pause costs less than a fourth draft in the same queue.

## Priority and delivery

| # | Item | Prio | Ships as |
|---|------|------|----------|
| 1 | mergeability phrase + not-computed count | P1 | `kit::task` (report script + test) |
| 2 | tracker label restored on update | P1 | `kit::task` (stall-issue + test) |
| 5 | the gate's second exit, and the doc sentence | P1 | `kit::task`, relay deploy |
| 7 | the queue | P1 | decision, no code |
| 3 | red integration run explains itself | P2 | `kit::task`, relay deploy |
| 4 | sweep retries the not-an-answer, names the page | P2 | `kit::task` |
| 6 | `wait-ci.sh` stops inventing a negative | P2 | `kit::task` |

Items 1+2 are one task (same script, same fixture). Items 3+5 are separate tasks because both
touch `relay/`, and one of them is behaviour rather than logging — do not let a green deploy of the
logging item stand in for the behaviour one.

## Research

- GitLab REST pagination: `X-Total` / `X-Total-Pages` are not guaranteed on collections, so a
  client must page until a short batch. That is what `listGroupProjects` does, and why item 4's
  fix is retries and page numbers rather than a total.
  https://docs.gitlab.com/api/rest/
- GitLab rate limits: honour `Retry-After` on `429`, back off exponentially, treat the limit as
  temporary rather than as an answer.
  https://docs.gitlab.com/user/gitlab_com/rate_limits/
- GitLab's own 2026 rate-limit write-up says the same from the operator side: "a client that reads
  its own response headers mostly fixes itself".
  https://about.gitlab.com/blog/rate-limit-change-2026/
- Tool results that cannot tell an error from an empty answer are a named failure mode for agents:
  return an explicit status and retry guidance instead of an empty list.
  https://dev.to/adamo_software/tool-use-api-design-for-llms-5-patterns-that-prevent-agent-loops-and-silent-failures-f29
- A gate that escalates on absence of evidence must not land the uncomputable case on the permissive
  side; the classifier has to be three-valued. This is item 1 and item 6 in one sentence.
  https://triepod.ai/verification/
- Anthropic's tool-writing guidance: what a tool returns is what the model can act on, so the
  error text belongs in the result, not on stderr.
  https://www.anthropic.com/engineering/writing-tools-for-agents

## Open questions

1. Item 5 needs a person in the test: is an `AGENT_HUMAN_TOKEN` allowed in the integration job, or
   should the merge gate be a recorded skip there and tested only by unit tests of `mr_merge`?
2. Should `!4` be closed, or retyped to `kit::task` with the parts that still apply?
3. Is `status::approved` on a `kit::docs` MR meant to reach the documenter's merge path at all, or
   should docs need only the human approval and the reviewer's label be dropped from that lane?
4. The steward can merge `kit::docs` from `status::approved` when no `kit::preview` is present, and
   still needs `human::approved`. Is that deliberate, or would a docs MR with a green review and no
   deployable surface be better served by a single human click (which is what happens now)?
