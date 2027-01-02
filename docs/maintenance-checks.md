# Maintenance checks: what runs on `main`, and what a line in the trace means

<!-- cspell:ignore code_paths -->

Every check below runs on `main` to name a condition instead of leaving it in a log or a slow build.
One exception runs earlier: the readiness gate also ends a merge request's review deploy, before
anything merges. Only one check runs on every non-schedule push; the rest run on a schedule or on a
code change, so none can be reached from the pre-push loop in `docs/checks.md` except by reading this
page.

The first section is the exception in kind: it is not a scheduled job but the deploy guard
(`.deploy_guard`), and it returns to this page whenever a red `main` needs a name.

| Check | Runs when | Where | What it notices |
| --- | --- | --- | --- |
| `stalled-merges` | daily maintenance schedule | `.gitlab-ci.yml`, `stage: maintenance` | approved work MRs with no merge step left, and work MRs whose status role never ran |
| `cleanup-projects` | daily maintenance schedule | `.gitlab-ci.yml`, `stage: maintenance` | leftover `dev-agency/test-*` projects |
| `steward-review`, `steward-page` | played by the relay daily (`steward`) | `.gitlab-ci.yml`, `stage: maintenance` | the steward's own review of this repo, and proof that its page landed |
| `identity-roster` | daily maintenance schedule | `.gitlab-ci.yml`, `stage: maintenance` | declared roles the forge does not have, or holds below their declared access level |
| `indexer-review` | played by the relay daily (`indexer`) | `templates/gitlab-ci/agentic.yml`, `stage: sync` | the project's knowledge base: the code map, then the session that mines and retires entries |
| `indexer-map` | manual on `main` | `templates/gitlab-ci/agentic.yml`, `stage: sync` | a forced rebuild of the code map, without a session |
| `indexer-survey` | manual on `main` | `templates/gitlab-ci/agentic.yml`, `stage: sync` | an on-demand knowledge pass without a map rebuild; optional, so it never blocks the pipeline |
| `janitor-review` | played by the relay daily (`janitor`) | `templates/gitlab-ci/agentic.yml`, `stage: sync` | the project's refactoring backlog, one direct MR or one planned spec |
| `janitor-survey` | manual on `main` | `templates/gitlab-ci/agentic.yml`, `stage: sync` | an on-demand quality pass; optional, so it never blocks the pipeline |
| `agency-layer-npm` | MR or `main` push that touches `layers/`, `agents/`, `flake.*` or `package-lock.json` | `flake-checks` | a stale `npmDepsHash` |
| `agency-devenv-layers` | the same gate: `layers/`, `agents/`, `flake.*` or `package-lock.json` | `flake-checks` | a dev-shell image with no `nix` engine, a missing package registry, or a role on the wrong side of the `devenv` layer |
| `pipeline-scope` | every non-schedule `main` push | `.gitlab-ci.yml`, `stage: maintenance` | which half of the pipeline its rules skipped, and why |
| `default-branch` | daily maintenance schedule | `.gitlab-ci.yml`, `stage: maintenance` | the default branch's head, its newest pipeline, and the last red on it |
| `webhook-deliveries` | daily maintenance schedule | `.gitlab-ci.yml`, `stage: maintenance` | relay webhook deliveries GitLab recorded as failed in the last 24 h, per project, and one re-drive of each refused label edge |

## The schedule gate

Every job on this project's maintenance schedule runs only when
`$CI_PIPELINE_SOURCE == "schedule" && $KIT_RUN_MAINTENANCE == "1"`. None of them starts a model
session. `stalled-merges`, `default-branch`, `webhook-deliveries` and `identity-roster` carry
`needs: []`, so a job that reads GitLab does not queue behind deploy or the live integration run;
`cleanup-projects` still waits for the earlier stages.

The `KIT_RUN_MAINTENANCE` half is not bookkeeping: without it, another project's scheduled pipeline
would run these reports against that project with the agency grouped token, and file its findings in
the wrong place.

Those four reports retry a transient GitLab read. A read that times out or answers `429`, `502`,
`503` or `504` is tried up to three times, about 2 and then 8 seconds apart with up to a second of
jitter, and each attempt gets its own 30-second budget. A retry prints
`gitlab read retry: <call> attempt <n>/3 failed with …; waiting …ms` above the report's own lines,
and a read that fails all three names the call, the attempts and the last answer where that read
already ends the job. Once one read in a run has used its three attempts on a transient answer, the
rest of that run's reads are tried once, so an outage after the `webhook-deliveries` group listing
counts every project `unread` without costing three attempts apiece. The issue ledger, a comment and
the re-drive keep one attempt, as do the reads of the relay, the console and the agent tools.

## The daily roles

The steward, indexer, guardian, janitor and documentation sweep are not on pipeline schedules. Each
is a manual job on default-branch pipelines, and the relay plays it once a day in an off-peak window,
at each project's own minute (`relay/README.md`, "Daily roles"). A project asks for a role by naming
it in its `KIT_DAILY_JOBS` CI/CD variable, for example `guardian janitor`; a project without the
variable has none of these jobs. Every daily job is `needs: []`, so it can be played whatever the
earlier stages did, and `allow_failure: true`, because a `when: manual` job with
`allow_failure: false` blocks every later stage. A person can play the same job by hand.

`kit:janitor-survey` is the janitor's manual job for a person; `KIT_JANITOR_FOCUS` narrows it to a
path or area. A project gets one clean-up a day: `kit:janitor-review` prints `janitor-survey join` and
starts nothing when the day's survey has already run, while `kit:janitor-survey` may survey again once
it has ended. Either prints `janitor-survey skipped mr=!…` and starts nothing once the janitor has
opened an MR that UTC day. A merged `kit::refactor` MR starts no survey. Neither job
writes a `status::*` label outside a `kit::refactor` MR, and neither merges a non-refactor MR.

`kit:indexer-review` runs the deterministic map job and then the knowledge session in that one job,
because a map that failed must not be followed by a session reading yesterday's.
`kit:indexer-map` (`KIT_INDEXER_FORCE=1`, so it does not stop at an unchanged default branch) and
`kit:indexer-survey` are the manual halves on the default branch. The indexer has no MR lane and
writes no `status::*` label: its output is the page in the memory wiki. `kit:ensure-identities` in
the agency repository mints the `bot-indexer` user and the group-wide `KIT_TOKEN_INDEXER` variable
that the two jobs writing the wiki export in `script:` (`kit:indexer-review` and `kit:indexer-map`).
`kit:indexer-survey` dispatches without an export and works because the PAT is forwarded on session
create. When the `bot-indexer` identity exists but the variable does not, that script refuses to
mint a PAT unless it is given `--rotate`. Until the token exists, the daily job fails with that name
instead of writing the wiki as the bot.

## Which schedule belongs to which lane

A pipeline schedule is a GitLab row, not a line in the YAML: it outlives the bootstrap that created
it. This project carried a `Daily janitor survey (kit:janitor-survey)` row with no variables from an
older bootstrap, and every 07:03 it started a pipeline whose only jobs were `deploy` and `wait` — a
production rollout on an unchanged commit, one minute before the pipeline that did the real work.

Ownership is therefore the `kit:` job name in the description, read against the catalog in
`scripts/daily-lanes.ts`. One lane is left there, the webhook refresh (05:00,
`kit:refresh-webhooks`), which starts no session. `kit:ensure-webhook-daily` reconciles it:

- its own description: kept, created if absent, gate variable re-asserted;
- a different description naming one of its jobs, or a job the relay now plays
  (`RETIRED_JOBS`: the guardian, janitor, indexer and documenter jobs): deleted, with one line
  naming the id, the description, the job, and the row's gate variable or `gate=none`;
- a description naming another lane's job: untouched;
- a description naming a `kit:` job no lane owns: the job fails, naming the schedule id, before
  anything is deleted;
- a description naming no `kit:` job (the maintenance row reads `Daily maintenance (cleanup +
  steward)`): untouched.

Play it with `KIT_SCHEDULE_DRY_RUN=1` to get the preview: it reads the project, prints the same
lines the real pass would write, and changes nothing. From a checkout the same thing is a flag:

```bash
GITLAB_TOKEN=… CI_PROJECT_ID=102 node --experimental-strip-types \
  scripts/ensure-webhook-schedule.ts --dry-run
```

The job is `allow_failure: true`, so a reconcile that fails — on an unowned `kit:` row, or a refused
read — leaves the pipeline green: read the job log, not the pipeline status.
`scripts/daily-lanes-ci.test.ts` checks the catalog against both CI files, so a renamed scheduled
job fails a test instead of quietly dropping out of its lane.

## A handoff that outlasts a rollout

`kit:janitor-review`, `kit:guardian-review`, `kit:indexer-review`, and `steward-review`
dispatch a Rig session. A dispatch makes six calls and waits five times, 3:20–6:40 in total: the waits
are bounded by 10, 30, 60, 120 and 180 seconds, each jittered inside its upper half so the four lanes
do not retry in lockstep against the same runtime. Three 503s inside forty seconds was the old budget,
and it lost the night's review to a fourteen-minute outage.

A refusal (`401`, `403`, `404`) and a configuration error such as a missing
`KIT_TOKEN_JANITOR` or `KIT_TOKEN_INDEXER` exit `1` and are never retried: a credential problem has
to reach a person on its first answer. A handoff that still cannot reach the runtime exits `75`
(`EX_TEMPFAIL`), and each of those four jobs retries exit `75` twice — no `when` list, because
GitLab takes one or the other. Each retried attempt starts with the same read of the same session
name, so it finds the earlier attempt's session rather than creating a second one.

The template's Node bootstrap (`.kit_node`, for a runner with `nix` but no `node`) uses the same
exit code. It builds `nixpkgs#nodejs_26` from the agency flake input; if that fails, it tries once
more with an empty nix cache, because a broken `~/.cache/nix/gitv3` entry on a runner fails every
fetch of that input there (2026-12-12: every lane on agentix ended as `node: command not found`).
If both fail, the trace names the input and the job exits `75`, so the lanes retry it like a missed
handoff.

Budget the page guard against that: `steward-page` starts with the pipeline and waits 1800 s, and a
`steward-review` that spends the whole budget on attempt 1 and gets a session on attempt 3 can start
it around fourteen minutes in. On a retry night the page guard has less than its nominal half hour —
if it reports a missing page, check `steward-review`'s attempt count before believing it.

`steward-review` then follows the session it dispatched: after a confirmed handoff it reads the day's
page every 15 s for 720 s, and while the page is missing it reads that session. A live `idle` session
is prompted once; a `failed` or absent one is replaced once with a fresh session under the same name,
prompt, clone, environment and day context, because a failed session has nothing to wake. `running`
and `creating` are left alone. A recovery prompt the model provider refuses stops the poll on that
poll and fails the job with the provider's answer (exit 1), because no further poll can fix a
missing provider configuration or an empty balance; an ordinary refused prompt keeps polling. So
the dispatch job can last the handoff's ladder plus 720 s — 400 +
720 from the two constants, still inside the page guard's 1800 s — and otherwise the watch itself exits 0: the
red stays with `steward-page`, which is the only job that sees the whole half hour.

## Stalled merges

`stalled-merges` runs `node --experimental-strip-types scripts/report-stalled-merges.ts
--all-enrolled --min-age-hours 24 --lane-min-age-hours 12`. It reports on every project its token can
see with `.slopkit/config.ts` (or `.mjs`) on the default branch, the relay's own enrolment rule,
leaving out the integration suite's `slopkit/dev-agency/*`. Each project gets its own tracker issue,
ledger and re-drive cap, one after another; a project it cannot read is named, the others still run,
and the job exits non-zero with `projects=… failed=…`. For each project it reads the open merge
requests and asks two questions about work MRs (`kit::docs`, `kit::task`, `kit::epic`, `kit::spec`, `kit::protector`,
`kit::refactor`):

1. **Is the merge stranded?** The MR sits at `status::approved` or `status::deploy-approved` where
   the merge cannot proceed, oldest first, and its line names the refusal the merge endpoint would
   report first: a conflict from either signal beats a failed pipeline, because repairing CI leaves a
   conflicted merge just as unmergeable. A day's grace (`--min-age-hours`).
2. **Did the role the status label names ever run?** `!229` was ready for review for 18 h while
   every attempt to wake the developer answered 503: the relay noted the refusal, nobody was asked,
   and the console called it "reviewing". Twelve hours' grace (`--lane-min-age-hours`), kept as its
   own flag so neither horizon decides the other's answers.

The role is the one the relay's own label rule picks, not whoever commented, and "ran" means a note
from that role's `bot-*` identity after the status label's newest `add` — not a system note, not the
start note a run posts before its first read, and not the relay's `Dispatch to <role> failed: …`
sentence, which can be authored as the very role it reports. `kit::spec` at `status::ready` names no
role, and `human::question` or `status::blocked` say a person is holding it: neither is a finding.
A candidate whose label history or notes could not be read is counted `lane-unjudged` rather than
guessed at.

An approved stall is a waiting period of its own, keyed the same way: the merge request, the role the
same label rule picks, the approval label and its newest `add`. A stall the labels name no role for,
whose approval clock the label history cannot supply, which is a draft, or which carries
`human::question` or `status::blocked` is still named in the issue and is not driven — a key built
from a guess would be woken every night and never escalated.

### The nightly re-drive

Naming a lane that never started changed nothing on its own, because the relay is edge-driven: a
session that ended after its last event has no next event to wake it, and the dispatch preflight
refuses to prompt a role that already posted with no human write since (the loop guard doing its
job). So the second question also acts, once.

A finding from either question gets **one** re-drive per waiting period, where the period is the
merge request, the role and the newest `add` of the status label it carries — never the age, which
moves every night. Both questions' findings are one list: deduplicated by key before the cap and
ordered oldest first, so a week-old approval is not deferred behind three young lanes.

The job sends `POST /api/redrive` to the relay (derived from `KIT_WEBHOOK_URL` up to `/hooks/`) with
the project, merge request and role and nothing else, gated by `KIT_WEBHOOK_TOKEN`. The relay
composes the prompt, re-checks that no person holds the merge request, that the labels still name
that role, and that no session for it is live, then wakes the role through the ordinary dispatch
path with the preflight latch unlocked. The wake writes no label, merges nothing and undrafts
nothing; its 👀/✅ markers land on the merge request, since no comment carried it.

The two questions do not share a sentence. A lane wake says no note from the role has appeared since
the clock, which is true of a lane nobody was asked to work on. A stall wake says that the merge step
stopped at the clock, because a stalled approval is usually one the role wrote on and then stopped —
and it names the refusal its own read produces, from the merge request's conflict signals and its
newest pipeline by id. The request carries no reason, so the relay recomputes that word and names
none when its read yields none.

Every refusal and the live-session skip are decided before anything is created and answered
synchronously; the dispatch itself is answered *before* it finishes, because the relay is behind
Cloudflare and an origin slower than about 100 s gets a 524 with no body — which a cold create can
easily be. So a `sent` answer means the relay took the wake, not that a session came up: a dispatch
that fails after the ack leaves its failure note on the merge request, and the next night escalates
that clock.

What happened is recorded in the same issue, in `<!-- attempts:… -->` beside the lane list: per
waiting period, the clock, the UTC night and the outcome (`sent`, `skipped` with a reason, `refused`
with a reason, `escalated`). The rules the ledger drives:

- an accepted attempt from an earlier night turns tonight into a line naming the merge request as
  needing a person, and nothing is attempted for that key until the clock moves;
- a skip (live session) or a refusal (bad token, unreachable relay, no answer) is **not** an
  attempt: the next night tries again;
- a second run the same UTC night sends nothing for a key it already handled, whatever that
  outcome was;
- at most three findings are driven per night; the rest are named as deferred and are untried;
- attempts whose keys tonight's findings no longer hold are pruned, which can cost a key one further
  drive later and never an escalation.

With `KIT_WEBHOOK_URL`, `KIT_WEBHOOK_TOKEN` or a numeric `CI_PROJECT_ID` missing — or a URL with no
`/hooks/` path — the report still reads and files its ledger and exits 0. On a night that had a
finding to drive it says `redrive: cannot act (…)` in the trace and in the issue; on a night whose
findings all wait on a person there is nothing an unconfigured relay is stopping, so it says
nothing. `CI_PROJECT_ID` has to be the numeric id because the relay names the session
`agency-<projectId>-<iid>-<role>`; a `--project` path would name one no run ever had.

The trace prints `redrive: driven=… skipped=… escalated=… deferred=… refused=… already=…` once, just
before the `issue: …` line — not as the last line, because filing the ledger comes after it.

The lane answer has its own marker and its own heading in the issue
(`<!-- lanes:229:status::ready-for-review:reviewer:18 -->` above `Waiting on a role that never
ran:`), and the title of the issue it creates counts both findings as `Merge requests nobody is
moving (N)`; an issue a run already opened keeps the title it has. Each marker is compared
separately, so a night where only the lane list moved is news about the lanes, and a stale record
elsewhere is never read as a cleared lane.

**It does not go red.** A red nightly job is a job people mute. Both questions share one GitLab issue
labelled `kit::stalled-merges`, maintained by the runs that follow:

| Last state | This run | Result |
| --- | --- | --- |
| no issue | nothing to report | nothing |
| no issue | a stall or a lane | issue created, project members mentioned once |
| issue open | the same findings | no comment |
| issue open | a finding changed | one comment, description rewritten |
| issue open | nothing to report, both reads complete, every recorded merge request accounted for | issue closed |
| issue open | nothing to report, a recorded merge request unaccounted for | kept open, named, no comment |
| issue open | a lane candidate could not be judged | kept open, no comment |

The job exits non-zero only when the report itself could not run — a missing token, a missing project,
a bad `--min-age-hours` or `--lane-min-age-hours`. A finding is not a failure; a broken check is.

### Merged MRs that kept a status label

A merge clears every `status::*` label, whether it came from `mr_merge` or from the GitLab console
(the relay strips it on the merge webhook). What escapes shows up
here: since the recorded scan's timestamp the job also reads `state=merged` MRs and names each one
that still carries a status, as `merged-with-status <iid> <labels>` in the trace.

That list is the last of the compared markers (`<!-- merged-with-status:133,137 -->`, written after
the stall key and the lane list and before the `read:` and `scanned:` records), so the description
follows it while the thread stays quiet: a stale record is hygiene, not a stall, and it never keeps
the issue open or comments on its own. Without a recorded scan there is no "since" to ask about, so
the pass does not run at all. A refused read logs `merged-with-status unreadable` and counts as
none — the job stays green, like the rest of the report.

**Known limit — the window only moves when the description is rewritten.** The timestamp comes from
a description the report rewrites on a finding, on a clean night that advances its record, and when
it closes; a closed tracker stops rewriting it. In a project that stays quiet the marker stops
advancing, so an MR that merges and keeps a status after that window is not named until the next
rewrite. The record is still wrong in GitLab; this job is the alarm, not a backstop, and it reads
forward from the last scan it actually wrote.

The mention goes out once, at creation, and only to people who can act on it: group and project
access-token bots, `bot-*` agent identities, and `kit-relay` are filtered out. Agent issues are
reached by MR labels and comments, not by issue mentions, because the relay maps issue events to sync
only.

### A cleared backlog closes the tracker

A run that finds nothing closes the issue only when it can account for every merge request the last
clean scan recorded. The record is the approval-labelled open merge requests that scan read, kept in
its own description marker beside `scanned:`; `scanned:` stays as context and never overrides it.
Each recorded merge request is accounted for by one of four exits: it is in tonight's
approval-labelled read; a merge event inside the window names it; a close event inside the window
names it; or it is still open in tonight's open listing without an approval label. Anything else is
unexplained, and the reason names every unexplained merge request. A burst of project-wide merges
and closes outside the recorded set no longer keeps the tracker open, and neither does a merge
request relabelled while it stayed open.

A description written before that record existed reconciles in one night: the drop its `scanned:`
count implies is covered when that many distinct merge and close event names sit inside the window.
A partial cover keeps the issue open and names the uncovered drop.

Only a complete event read accounts for anything. A merge or close walk that stopped at its ten-page
budget is a lower bound, and an unreadable one names nothing; neither exit can cover a recorded
merge request or a legacy drop. On a night whose accounting is complete the description moves to
tonight's record even when the issue stays open (for an unjudged lane, or a first clean night with
no record yet), without a comment. A night with an unexplained merge request leaves the record where
it was, so the same record is judged again. A first clean night with no scan recorded at all closes
nothing and writes tonight's record.

The trace carries one `close-accounting:` line per clean-night decision naming the recorded set, each
accounted merge request with its exit, and the unexplained ones; no issue lookup is needed to answer
why a night stayed open.

Both counts are events, keyed on when they happened rather than on when the record last changed.
Merges come from `state=merged&merged_after=<at>` — the host's merge-date filter — and a row counts
when its `merged_at` is at or after the marker, compared as a time. Closures have no date filter on
this endpoint, so the candidates come from `state=closed&updated_after=<at>` and only rows whose
`closed_at` is inside the window count; a row the host also calls merged is skipped, so one merge
cannot be counted twice, and a closed record whose description changed inside the window counts for
nothing. Both walks stop at a ten-page budget, and a count that stopped early prints a `+` and is
used as the lower bound it is.

The counts are named, so a reader checks the tally from the issue: each counted merge request appears
in the trace as `merge-event !265 <merged_at>` (and `close-event !410 <closed_at>`), in the
description marker `<!-- counted:merged:265@2026-11-28T13:50:18Z -->`, and in a sentence beside the
number — `Since the last scan: 1 merged, 0 closed.` then `Merged inside the window: !265 at ….`. All
of it rides in `<!-- read:15 pages:1 merged:1 closed:0 -->` too. A count above twenty names its
first twenty and says how many it left (`…, and 980 more`, `merged:980-more` in the marker): the
number beside them keeps the tally checkable, and a busy night does not write a thousand trace lines
or a marker tens of kilobytes long. A count that cannot be read accounts for nothing and prints `?`
where the number would be — `merged-since=?` in the trace, `merged:?` in the description — because
"could not tell" and "none merged" are different answers and only one of them is a quiet night.

### What counts as a stall

A merge request is stalled when it carries an approval label, carries a work label, and one of these
holds:

- it has a conflict — either GitLab's `has_conflicts`, or `detailedMergeStatus: "conflict"`;
- its newest pipeline is `failed`, `canceled`, `manual` or `skipped`;
- `detailedMergeStatus` is `conflict`, `checking`, `blocked` or `pipeline`.

The listing is the only way in, so nothing else is a stall. `mergeable` merges this second;
`ci_must_pass` means the pipeline is green and only the button is missing; a null status means the
host did not say. New GitLab status strings are ignored rather than silently widening the report.

Two readings are deliberate, because both were seen on this project:

- **A conflict outranks a failed pipeline.** It is the refusal the merge endpoint reports first, and a
  reader who repairs CI still cannot merge. Either conflict signal counts; the listing's flag only
  lagging means a `false` proves nothing, not that a `true` is ignored.
- **A failed pipeline outranks `detailedMergeStatus`.** `checking` is a real, moving state only while
  GitLab is recomputing the merge ref. A host that never recomputes reports it forever: an MR sat on
  `checking` for eight days with a failed pipeline.
- **A missing approval time does not make an MR young.** `--min-age-hours` skips an MR approved
  minutes ago, and such an MR always has a recorded label event. No event means no evidence, not a
  recent approval, so the MR is counted at age 0 and reported.

`--min-age-hours 0` reports every stall. `--no-issue` prints without writing to GitLab, which is the
form to use locally:

```bash
node --experimental-strip-types scripts/report-stalled-merges.ts --project slopkit/agency --no-issue
```

The script never touches a merge request: no merge, no MR comment, no relabel, no draft change (it
reads merged MRs, it does not write them). Its writes are the issue it owns, the
`kit::stalled-merges` label it creates on first use, and — when the relay is configured — one
re-drive request per finding from either question, which the relay turns into a wake. It runs with the
group's `GITLAB_TOKEN`, not as a `bot-*` identity, and `--no-issue` stops before the re-drive as well.

## The default branch's head

`default-branch` runs `node --experimental-strip-types scripts/report-default-branch.ts` on the
maintenance schedule and prints one line:

```
default-branch: sha=fcb952f4 head=17412 success | last-red=17411 test-node (9 x TS2451) 4h40m ago | fleet=11/11
```

`sha` is the branch head, `head` the newest push to the branch and its result. `last-red` is the
newest failed push with a failed job: the job that failed, the error count from its trace with the
code that dominates it, and how long ago it was. A failed pipeline whose jobs all passed (a verdict
check on a green run) is skipped for the next older failed push that has one, and the line says
`last-red=none` when none does; a job list that cannot be read leaves that pipeline named with
`unknown`. When that pipeline does not sit on the branch head the segment says
`(at 16d1e8c0)`; when its finish time cannot be read it says `age unknown` rather than inventing
one.

`fleet` says whether every role's `latest` resolves at the registry route `rig` pulls, and never
claims a complete fleet unless every role answered present. A role the registry has no tag for, or
could not answer for, is named in the token instead (`fleet=MISSING:developer,janitor`, or
`fleet=UNREADABLE:reviewer`). The inventory reads presence only, not image age.

Schedules are not pushes. The maintenance crons run on `main` as well, so the newest pipeline on the
branch is usually tonight's schedule, and its red is a maintenance finding rather than a broken tree:
`17440` was red on a `kit:janitor-review` killed by runtime `503`s while `17437`, the newest push
on the same sha, was green. Both reads ask GitLab for `source=push`, so the line describes the tree
and nothing else.

A failed job that GitLab refused because an older deployment had already run is named as such,
because "red" and "broken" are different words:

```
default-branch: sha=848cd838 head=17376 success | last-red=17375 deploy (superseded, production=262627dd) 4h3m ago | fleet=11/11
```

The classification is GitLab's own: the job's `failure_reason` is `failed_outdated_deployment_job`.
The deployments API cannot make that call — a broken deploy and a superseded one both leave a failed
deployment beside an earlier success — so it is read only for the sha production runs.

The count needs one job's trace, so it is bounded: failed jobs only, a two-mebibyte read. A non-zero
oxlint summary wins; otherwise each error line counts, including the bare `ERROR:` lines a publish
helper prints. The runner's closing `ERROR: Job failed` is not an error it found and stays out. An
expired, oversized, or summary-less trace leaves the job named with no count, and the line still
prints. A report that drops its line because a log was large would be the 29-minute `publish-agents`
problem again.

**The job is green whatever the line says.** It exits non-zero only when it cannot read the default
branch at all — no token, no project, a refused branch or pipeline read — because that is a broken
check rather than a finding. It waits for nothing (`needs: []`), comments on nothing, wakes nobody,
and writes nothing but its own trace line.

## Webhook deliveries nobody saw fail

GitLab does not retry a delivery the relay answered `4xx` or `5xx`, so each one is a lost label
edge, merge cleanup or pipeline wake. On 2026-12-12 the relay had refused merge request events for
at least two days with `400 body too large` (agency !245, !248, !265, !288, rig !102; rig !102
merged and kept its `status::` label), and the relay log said only `handler error BodyTooLarge`.

Two things now name a refusal:

- **The relay**, at the moment it answers: one `relay: webhook refused status=… event=… project=…
  mr=!… bytes=… reason=…` line and a `webhook_refused` event (red in the console's event list, and
  durable with the rest of the events). A body refused before it is parsed has no project or merge
  request, only GitLab's `X-Gitlab-Event` and the declared size.
- **`webhook-deliveries`**, nightly: `scripts/report-webhook-deliveries.ts` reads GitLab's hook
  history (`hooks/:id/events?status=client_failure|server_failure`) for every relay hook in the
  group, so it also sees deliveries that never reached the relay (`internal error` when GitLab could
  not connect, a `502` or `503` in front of it):

```
webhook-deliveries: slopkit/agency hook=47 refused=85 (400 x73, internal error x9, 503 x3) kinds=merge_request_hooks x80,pipeline_hooks x3,issue_hooks x1,note_hooks x1 newest=2026-12-12T08:57:39Z mr=!248,!265,!288,!245,!168,!300
webhook-deliveries: projects=106 hooks=108 refused=138 in 9 project(s) since=2026-12-11T09:09:54Z unread=1
```

A refused merge-request update that changed a `kit::*` or `status::*` label is also driven once.
The report sends it through the relay's guarded `POST /api/redrive` route, newest event first and
at most three a night, so the lost edge gets the wake the relay never delivered. The maintenance
project's work merge requests stay with `stalled-merges`; a label set that names no role or waits
on a person, a role that already posted a note after the event, and merge-request notes it cannot
read are skipped and named, and candidates past the cap print as deferred. Each decision is one
`webhook-redrive:` line naming the project, merge request, role, event and outcome, placed after
the per-project counts and before the summary. With no relay URL, webhook token or maintenance
project id the report still counts and says it cannot act; if it cannot find the maintenance
project in the listing it says it cannot tell which project is its own and drives nothing. A night
with no refused label edge prints none of these lines.

Like `default-branch`, the job is green whatever it finds and exits non-zero only when it cannot
list the group. A hook whose history it could not read is named `unread`, never counted as clean.
A project another namespace shares into the group is left out: a listing row still returned for one
prints `webhook-deliveries: skip shared project=… (not a project of group …)`, and the summary counts
it as `shared=`, so an unreadable hook outside the group cannot read as a hook of the group's own.
It reads six projects at a time; a hundred projects take a few minutes.

## The identity roster

`identity-roster` runs `scripts/report-identity-roster.ts` on the maintenance schedule, as the group
token, and asserts every role the identity catalog declares against the forge. One trace line per
declared role:

```
roster bot-steward: user=present group=20/20 projects=slopkit/agency:40/40,slopkit/kit-memory:40/40,slopkit/kit-memory-flat-wiki:40/40,slopkit/kit-memory-tiered:40/40 token=present
roster bot-indexer: user=absent group=0/40 token=present findings=user=absent
roster bot-developer: user=present group=50/40 token=missing notes=group:50>40
```

A declared role the forge does not hold, or holds below its declared group or direct project level,
is a finding. A level above declared and the token variable's presence are notes on the line; the
variable read reports presence only and no value reaches the trace. Findings go to one ledger issue
labelled `kit::identity-roster`, opened on the first bad night, commented on and rewritten when the
finding set changes, and closed by the first clean night; a clean night opens nothing. Like
`default-branch`, the job is green whatever it finds and exits non-zero only when the roster cannot
be read, and then it touches no issue.

## What a `scope:` line means

`pipeline-scope` runs `node --experimental-strip-types scripts/report-pipeline-scope.ts` on every
non-schedule push to `main`, printing exactly one line:

```
scope: source=push from=7289f5b7 to=16644a1b files=2 code_paths=1 integration=expected
scope: source=push from=7289f5b7 to=16644a1b files=1 code_paths=0 integration=skipped (no code_changes path in 1 file)
scope: source=push from=7289f5b7 to=16644a1b files=0 code_paths=0 integration=unknown (compare failed: 404 Ref Not Found)
```

`files` is every path the push touched; `code_paths` is how many of them the `&code_changes`
anchor in `.gitlab-ci.yml` matches. `integration=expected` means the live workflow
(`test-integration-main`) ran along with the fast gate; `skipped` means the push was docs-only and
only the live workflow was ruled out — `test-node` runs on every non-schedule `main` push, whatever
the push touched. `unknown` means the check itself could not decide — a refused compare, or the
anchor missing from `.gitlab-ci.yml` — and names which.

**The job is green in every outcome, `unknown` included.** The rules deliberately do not red a
`main` pipeline for an absent expensive half: a red on every docs merge teaches people to ignore
red. `unknown` is a gap in the evidence, not a failed pipeline; escalate it when it persists on
pushes whose other jobs are green too.

It reads the compare from GitLab with the group's `GITLAB_TOKEN`, so it needs no `deploy` and waits for
nothing (`needs: []`). A missing token or project id prints no line at all — that is the condition
`stalled-merges` and `kit:assert-secrets` already catch on `main`.

## A stale `npmDepsHash`

`layers/agency/default.nix` and `layers/operator-kit/default.nix` each pin an `npmDepsHash` that must
match `package-lock.json`. When the lockfile moves and a hash does not, every `agents-agency-*` image
build fails deep inside `buildNpmPackage`, minutes in, with nothing in the message naming the file.

`agency-layer-npm` in `flake.nix` turns that into a named check. It realizes the two derivations that
carry the pins (`agents-agency-developer` for `layers/agency`, `agents-agency-operator-root` for
`layers/operator-kit`), so a stale hash fails within seconds and the message names which layer is
wrong:

```
FAIL: layers/agency npmDepsHash does not match package-lock.json (agents-agency-developer)
```

Both hashes live in Nix files while the lockfile lives in a third, so both roots are built from one
check. `flake-checks` selects its jobs on `layers/**`, `agents/**`, `flake.nix`, `flake.lock` and
`package-lock.json`; the lockfile entry is there so a lockfile-only MR still runs the check.

The fix is one edit per stale pin: `nix build .#agents-agency-developer` or
`nix build .#agents-agency-operator-root`, then copy the hash Nix prints into the matching
`default.nix`.

This is the same rule `docs/checks.md` states for a dependency bump, now enforced instead of
reviewed. Its companion is the first line `scripts/ci-publish-agents.sh` writes: `publish-agents
ref=… sha=… mode=dry-run|publish started=… cli=0.5.1 refs=name:tag`. A green MR job and a real
publish no longer read the same at the top of the trace.

`scripts/ci-publish-agents.sh --print-refs` prints the refs a run would write, one per line, before
it downloads a CLI or reads a credential: the offline way to see the shape a publish sends.

## A publish that a later merge cancels

The publish jobs run on a push to `main` that changed their inputs. A docs merge a few minutes after an
image merge used to cancel the running pipeline, publish included, and started no publish of its own:
the images stayed unpublished until the next image change. A push to `main` now cancels nothing
(`auto_cancel` in `.gitlab-ci.yml`).

Both publish jobs hold the resource group `kit-publish`, which lets one publish run at a time but
does not order them. When the older of two pipelines publishes last, it finds the newer commit's tag
on an image card, writes its own commit tag only and says so: `<commit> is newer than this commit and
has published: leaving latest alone`. The same goes for a publish job of an old pipeline that a person
retries. To take `latest` back to an old revision, revert the change on `main`.

Leave the resource group's process mode at `unordered`. Under `oldest_first` GitLab also waits for
publish jobs that have not started, and one old pipeline stopped at a manual job holds the lock for
good. On 28 December that stopped every publish for almost two hours. When a
publish job stays in `waiting_for_resource` with nothing running, list what it waits for:
`glab api projects/slopkit%2Fagency/resource_groups/kit-publish/upcoming_jobs`.

## A publish that outlives its budget

`publish-agents` writes every role under both tags with one `rig publish` call: the CLI evaluates
the workspace once per call, and publishes the images of a call in parallel. A role that fails does
not stop the others; the job names it (`ERROR: publish failed for agents: …`) and ends red.

A publish that hangs ends in a named line: `ERROR: publish 11 agent(s) as latest and <tag> exceeded
its <budget>s budget`. The budget (3000 s) stays well below the job's 2 h, because a `rig` call that
wedges used to leave one intent line and then nothing until the runner killed the job. The read-back
that follows says which tags were written before the budget ended the call.

Two things once made the chromium layer exceed its budget. The first was a silent source build:
`packages.layers-*-root` reused the kit's prebuilt root whenever the kit published one, and
`agent-browser` composes `chromium`. The kit built that root against its own slim-GStreamer chromium,
whose overlay changes the derivation hash, so the binary cache cannot serve it and the publish
compiled Chromium — an hour, and more disk than the runner has. `flake.nix` now computes a root locally
whenever its compose closure contains a layer this repo defines; the stock package substitutes from
`cache.nixos.org`.

The second is the upload: stock nixpkgs chromium is a 213 MB NAR and a 1.8 GB closure, which can
take longer than the publish of every role. So `publish-chromium` on the default branch runs
`scripts/ci-publish-agents.sh --layer chromium` with a budget sized for one cold closure, and
`publish-agents` waits for it. Once the NARs are in `repo.slopkit.dev/cache`, the role publish finds
the chromium card unchanged and skips the layer. The job is gated on `layers/chromium/**/*`,
`flake.lock`, `flake.nix` and its own script, so a push that cannot move the layer does not run it.

The failure it repaired: every browser image (developer, tester, reviewer, operator) stayed on its
build from before the chromium switch. The symptoms looked separate — a live integration run whose
tester took `testing` straight to `deploy-approved` because the image still carried the old prompt,
and `publish-agents` red on `main`. The read-back is where the image age is stated:
`read developer@latest status=200 verdict=stale`.

## A publish that proves the fleet

After its publish, a role or layer run asks whether every role's `latest` resolves. The missing
roles get one bounded publish of their agent `latest` and one re-read, even when the run was a layer
one. A role the registry could not answer for gets no repair. Any role still missing or unreadable
at the end reds the run and names the role, and the summary carries `fleet=` beside `freshness=`.
The nightly `default-branch` line uses the same read and stays green whatever it says.

## A dev shell with no engine

`layers/devenv` gives a session the `devenv` CLI, a `nix` engine, the caches and the package
registries it needs to enter a cloned project's dev environment. It used to leave `nix` to the
runtime, and that injection is optional: `ensure_store_nix` returns nothing when the host's nix is
not a `/nix/store` path, which a nix-portable launcher is not. All 33 janitor sessions in the
recorded corpus had `devenv` with no engine. Eight probed `which nix` and found nothing, twelve
recorded no `cargo`, and a survey told to run the project's own checks concluded the project had no
dev environment.

`agency-devenv-layers` in `flake.nix` realizes the developer, tester and janitor roots and asserts,
per role, that the image carries both executables, the layer's Nix config, and the four registries an
install dials (`registry.npmjs.org`, `index.crates.io`, `proxy.golang.org`, `pypi.org`). It also
asserts the compose list in both directions: those three roles have the layer, and the planner,
scaffolder, reviewer, documenter, steward, guardian and indexer do not. The Nix config half matters
as much as the binaries. The session runs as root with no `nixbld` group, so an inherited
`build-users-group` default breaks every `devenv` build.

The assertions are bare `test`, `grep -q` and `jq -e` calls under `set -e`, so a red trace says
`error: builder failed` and names no role. Run the check to see which one:

```
nix build --no-link --print-out-paths --inputs-from . '.#checks.x86_64-linux.agency-devenv-layers'
```

The build is not cheap: it materializes the tester, so it substitutes chromium from the cache the
default-branch `publish-chromium` job fills. `flake-checks` therefore keeps it behind the same path
gate as the other flake checks, and a `layers/devenv/` edit always runs it.

The fix lives in `layers/devenv/default.nix`: `packages` for a missing executable, `sandbox.network`
for a registry, `nix.conf` for the Nix settings, `lifecycle.keepPaths` for what a recycled session
should keep.

A registry on that list is a named host, not a wildcard domain: `registry.npmjs.org` is what an
install dials, while `*.npmjs.org` would also admit the website.

## A red `deploy` is exit 127 before it is a missing secret

`.deploy_guard` runs `scripts/assert-required-env.ts` ahead of the ship step, so a missing ref fails
`deploy` by name. That made a different failure look like the same one: the guard called `node`
directly, the agentix shell runner has `nix` and no `node` on `PATH`, and the job died with exit 127
before the guard could print anything. Two main pipelines were red that way with a "missing secret"
reading. The guard now loads Node 26 the way `.test_node` does — `nix build --no-link
--print-out-paths --inputs-from . nixpkgs#nodejs_26` into `PATH` — and exits 1 with
`node not found and nix unavailable` only when neither exists.

Read the trace's exit code before the variable names: exit 127 is a missing interpreter, exit 1 with
`MISSING <name>` is the missing ref the guard is there to report.

## The relay readiness gate: a newer `main` commit is not a dead relay

`scripts/wait-relay-ready.sh` decides one question: is this relay serving the pipeline's commit? It
reads `GET /health`, which the relay answers `ok <commit>`. It runs in three jobs: as the last step
of the setup in `test-integration` and `test-integration-main`, after `npm ci`, the runtime client
install, and the token and webhook guards, and before the workflow test starts; and as the last step
of `deploy_review`, after the push component's deploy step, where the job's success is the claim that
the preview it just stood up answers for the commit it deployed.

Three answers, and only the first passes:

- **fresh** — the served revision is the expected one, or the forge proves the expected one is an
  ancestor of it (`GET …/projects/:id/repository/merge_base`, with the token and project the job
  already holds). The second case is a newer `main` commit that contains this pipeline's commit: the
  relay is ahead of the pipeline, not behind it. The success line names both revisions.

  ```text
  relay ready: ok 447720df… (relay is serving a newer main commit than expected afe3673e…; forge merge base afe3673e…)
  ```

- **not fresh** — an answer arrived and names an older, unrelated, or other-branch revision, or the
  revision is not a commit id at all (a relay with no `RELAY_GIT_COMMIT` answers a bare `ok`). The
  attempt line is `relay healthy but wrong revision (got: ok …)`.
- **no answer** — the relay is not healthy, or the forge could not be asked. An unhealthy relay
  keeps the line this gate has always printed, `waiting for relay… (1/50)`; a forge that could not
  be asked prints `relay revision unverifiable (got: ok …, the forge timed out)`. Either way the
  gate keeps waiting.

No failure of the ancestry read can turn a broken relay green: a refused, rate-limited, timed-out,
unreachable, or credential-less forge answer is "not fresh yet", never a pass. A run with no CI
project, token, or API base says so once — `ancestry cannot be checked here … a newer revision reads
as a wrong one` — and then decides by equality alone, as this gate always did.

Ancestry is asked of the forge rather than of the local clone because CI clones are shallow: the
served commit is usually absent, and any depth guess would fail exactly like the race this tolerates.
The forge is asked at most once per attempt, and only when the served revision differs from the
expected one.

Every wait that ends without a fresh answer ends on stderr with `ERROR: relay not ready at …`,
followed by the relay's current `/health` body — except in preview mode, below, which has its own
line. `RELAY_STRICT_SHA=1` restores exact equality for a relay whose only meaningful answer is the
exact deployed revision; a descendant then takes the not-fresh path. `RELAY_READY_ATTEMPTS` and
`RELAY_READY_SLEEP_S` set the budget (50 × 6 s by default, 30 × 6 s in the review deploy), and an
attempt sleeps only what is left of its spacing after its own reads, so a slow forge cannot stretch
it. Each `/health` read is bounded by that spacing as well: a relay that accepts the connection and
never answers costs one attempt cycle instead of the job's timeout, which is what makes the budget
the number it claims.

`RELAY_PREVIEW=1` is the review deploy's mode, and it drops the ancestry half entirely: a preview
serves one commit, the one its deploy stamped, so readiness is exact equality and the forge is never
asked — the gate needs no token. The host is the `RELAY_PUBLIC_ORIGIN` that same job gave the app,
and the commit is `CI_COMMIT_SHA`, which `deploy.nix` stamps into the preview as `RELAY_GIT_COMMIT`.
A preview that never answers reds with its own line, naming the host and the commit and clearing the
branch rather than guessing at a cause:

```text
ERROR: preview https://kit-relay-rev-<slug>.slopkit.dev did not serve /health for the deployed commit 8979fda5… after 30 attempts: the review environment failed, the branch's code is not implicated. Stop the preview from its environment page, then re-run this job.
```

`stop_review` shares `deploy_review`'s `resource_group`, which is the condition GitLab puts on the
environment page's stop action; without it a wedged preview has no way out that does not need
`kubectl`.

## The integration test's "did the agent work" probe

`tests/workflow.integration.ts` waits for a `bot-*` role to act on an MR. A Rig session existing is
not acting — the session is created before the first turn — so the wait only stops when one of these
is true:

- a non-system MR note authored by that role's `bot-*` identity;
- a commit authored or committed by it;
- the session exists and its durable Flue stream holds at least one assistant turn.

A session that is absent, or present with no recorded turn, does not stop the wait; the test re-kicks
the label dispatch instead. Missing evidence is not quiet failure: with no runtime configured, a
session lookup that errors, or a stream that cannot be read, the probe answers "worked" with a warning
on the trace. The point is to stop counting a *known-empty* session as work, not to add a way for the
test to fail.

The turn count comes from `streamEntriesSince`, the same reader the relay uses to decide whether a
wake stayed silent, so the two cannot disagree about what a turn is. It counts both entry types a
turn produces, assistant text and tool outcomes, so a session that only ran tools is still evidence
of work.

One wait in the suite does not use this probe. On the draft spec the suite waits for the
scaffolder's handoff instead: a session with turns, a commit and a start note all appear before the
scaffolder has sized the spec, so none of them says which shape it chose. The handoff is the
scaffolder's report note or a label change under its own identity, both newer than the merge request
when the wait began. The labels read after the handoff then name the delivery path: a merge request
retyped to `kit::task` or `kit::epic` runs that stage on itself, and one still on `kit::spec` is
approved, merged and followed to the child its split opens, after a grace for a retype's kind label
to trail in.

## Why these live here and not in `docs/checks.md`

`docs/checks.md` covers the commands an author runs before pushing: `npm run lint`,
`npm run check:types`, `npm test`. Nothing on this page runs in that loop. `agency-layer-npm` runs in
CI and needs Nix; the three maintenance jobs run on a schedule and read GitLab. The shared rule is the
same, though: a condition that can be named should be named by a check, close to the change, rather
than discovered in a build trace or a week later by a person reading MR lists.
