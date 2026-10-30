---
mr_iid: 95
---
# Three sources of truth, none of them checked against the other

This repo has three places that report what happened: the merge request's `status::*` label, the
merge request's pipeline, and the nightly issue `#4`. On 2026-10-29 and the small hours of 2026-10-30
all three disagreed, in ways no job reports.

- a green pipeline was posted as a stall and its green job then lost its own log;
- an approved `kit::docs` MR was never merged, and a freshly merged one proves the merge path works;
- a spec and an epic merged on 2026-10-14 with a split note on one and no task MR for either;
- a scheduled production deploy sat in a resource queue until the next pipeline and nothing timed out;
- two roles filed pages under a doubled wiki path where the next run does not look, so
  the guardian read 10-27 as its latest work for two days.

Every one of these is a written state that no check reads back. The fix is not a new report. It is to
make three existing things compare themselves: the report against the MR, the label against the
merge, the page against its location. And to give one existing scanner a roster.

Continues the 2026-10-29 review (`!93`) and the four before it (`!92`, `!88`, `!87`, `!82`).
Everything those own is listed under *Out of scope* and is not re-opened here. No item below touches
a file another open draft touches, except one line of `.gitlab-ci.yml` in an item that says so.

## Evidence base

Read from this checkout at `main = bd46642b` (2026-10-29T19:47Z) on 2026-10-30 between 02:03Z and
02:20Z, i.e. during the maintenance run itself. Jobs are at
`https://gitlab.techtailors.net/slopkit/agency/-/jobs/<id>`; quotes are copied from traces and from
the MR/issue APIs. Secrets are named only.

Maintenance pipeline `16270` (schedule, 02:03:11Z, complete at the time of writing):

```
77691 deploy           success  154.5s, finished 02:05:48  (production now answers ok bd46642b)
77690 wait             success    6.7s
77693 stalled-merges   success   67.7s
77695 steward-review   success   73.7s
77694 kit:assert-secrets success 63.8s
77692 cleanup-projects failed    72.0s   ("deleted=0 failed=167", 167 × 403)
```

### 1. The nightly report cites a pipeline it cannot see, and a stall whose evidence expires

`77693` printed and filed:

```
stalled !65 status::approved pipeline 352h
```

`GET /projects/102/merge_requests/65` at 02:20Z answers `detailed_merge_status: "mergeable"`,
`has_conflicts: false`, and its only pipelines are `15881`/`15882`, both `failed`, created
2026-10-15T09:42Z. So the row is right about the failure and wrong about the MR: the head sha has
never had a green pipeline, and `!92` item 3 already owns *listing* that. What is new is the other
half.

The report is a pure read of GitLab. It cannot see its own pipeline, so it cannot notice that the
same night's `deploy` turned green. That is the first successful production deploy since 2026-10-27
(`77521` and `77546` on 10-29 both died `exit status 127`; `77691` succeeded in 154s). The newest fact
in the repo about `deploy` is a `deploy` job, and it is written after the report has finished.

Worse, the report's own evidence is not durable. `GET /projects/102/jobs/77689/trace` answers
`Content-Length: 0`. `77689` is `test-integration` on `refs/merge-requests/85/head`, failed
2026-10-29T22:30Z with `ERROR: relay not ready at https://kit-relay-rev-plan-relay-operator-start-…
expected commit 8d8df078`. The same failure on `77678` (pipeline `16267`, same ref, 19:53Z) is still
readable, `waiting for relay… (50/50)` then `ERROR: relay not ready … (expected commit 8d8df078)`,
`curl: (22) … 503`. And `77696`, my read-only retry of that job, was in iteration 10 of the same 50 at
02:11Z. A stall report that cites a trace does not get to assume the trace exists.

**Proposed change.** No new job and no new file in the report. In `scripts/report-stalled-merges.ts`,
one pass over *this pipeline's* jobs when `CI_PIPELINE_ID` is set (the maintenance schedule runs with
`needs: []`, so `deploy`, `wait` and `kit:assert-secrets` are already finished or running and
`GET /pipelines/:id/jobs` returns them), emitted before the stall lines:

```
this-run deploy=success wait=success kit:assert-secrets=success cleanup-projects=failed
stale-claim !65 pipeline as of deploy success 77691 (2026-10-30T02:05:48Z): no MR pipeline on sha,
claim is about the MR, not this deploy
```

The second line is the useful one: it separates "the MR has no green pipeline of its own" from "the
deploy is failing", using the deploy's own timestamp. The rule to pin in a unit test beside the
existing ones in `src/integration/approved-merge-latency.test.ts`: a claim that names a pipeline must
say which pipeline, and a claim whose evidence is older than this run says so.

Alternative considered and rejected. Making the MR pipeline the source of truth (`!65`'s
`head_pipeline`) instead of the label-specific read. `!92` item 3 already replaces that read for the
listing; duplicating it here would make two drafts disagree about the same field.

### 2. An approved `kit::docs` MR is never merged, and the MR beside it proves the merge path works

`!94` (`kit::docs`, `status::approved`, reviewer-approved 2026-10-29T19:57:32Z, pipeline `16264`
`success`, `detailed_merge_status: mergeable`) is open at 02:20Z, 6.5 hours after approval. Nothing
merged it and nothing will. `roleFromLabels` (`src/agents/identities.ts:272`) maps `kit::docs` +
`status::approved` + no `kit::preview` to `documenter`, so the *next* documenter wake would merge it,
and no documenter session has ever been started on `!94`. The label event that would have dispatched
one (`kit-reviewer` adds `status::approved` at 19:57:31Z) is a peer transition, and the documenter that
woke at 19:48:34Z on the same MR posted the pre-review note and exited.

That the merge path itself works is not in doubt. `mr_merge` is granted to the documenter
(`src/tools/acl.ts:30-37`), a documenter merged `!83` (`agents/documenter/kit-mr-2857-documenter`:
"**Merged MR !83** and left the note"), and the merge gate at
`src/tools/core/gitlab-actions.ts:403-415` allows exactly `!94`'s state
(`docsMerge = role === "documenter" && kit::docs && status::approved && !kit::preview`).

The same predicate holds for `!65` (`status::approved` since 2026-10-15T09:47Z, 352h) and, until it was
merged by hand on 10-23, for `!59`. Three MRs, one lane, one predicate satisfied for 6.5 and 352 hours
respectively.

**Proposed change.** Do not add a lane. Give the lane's existing scanner three lines. In
`src/integration/approved-merge-latency.ts` and the report that already prints it, a `kit::docs`
MR that is `status::approved`, has no `kit::preview`, is `mergeable`, has a green pipeline, and whose
computed lane role is `documenter` becomes a row:

```
mergeable-but-unmerged !94 status::approved 6h role=documenter (last status change by kit-reviewer)
mergeable-but-unmerged !65 status::approved 352h role=documenter (last status change by kit-reviewer)
```

Acceptance: after this lands, `!94` and `!65` appear in `#4` on the next run. Whether the remedy is
"wake the documenter when a peer approves a `kit::docs` MR" (the same relay hole `!93` item 3 asks
about from the `changes-requested` side) is open question 1. The observation does not depend on that
answer, and neither does the fix to the reason string, which today says `pipeline` about `!65`.

### 3. A spec and an epic merged, and neither split produced a task MR

`!44` (`kit::spec`, "merged role fixes never reach the live forge…") was merged 2026-10-14T05:16:19Z.
Its scaffolder note ten seconds earlier reads "Split complete. **Size/shape:** medium → one epic (no
milestone, no task MRs at this stage)". The epic it names is `!45`, merged at 05:39:43Z by
`wsosnowski`, eleven seconds after the scaffolder's merge comment was posted on it. `!45` carries no
agent note after 05:19:04Z (the planner's deepen pass), so nothing recorded whether the epic split.

I checked the scaffolder's own record of its splits. `roles/scaffolder/projects/` in
`slopkit/kit-memory` holds one folder per split, named `<projectId>-mr<iid>`. There are six, and five
are the integration test's `demo-spec-*` runs. There is no `102-mr44` or `102-mr45` folder, and no
`kit::task` MR in the project whose title names either plan's tasks. `!44` also still carries
`status::ready`, which is the label state that asks a scaffolder to split it.

This is the failure `!68` describes for specs: a merged plan that never splits strands its whole fix.
`!68` merged 2026-10-23 as a `kit::spec`, so its own split was due then, and no epic for it exists
either. `!69` and `!75` merged the same evening (`kit::spec`, `status::draft`) and have produced no
child MR.

**Proposed change.** One pass in the existing nightly report, no new job. For every MR merged in the
last 30 days carrying `kit::spec` or `kit::epic`, list it when the project has no MR naming it as
parent and the merged MR carries no agent note recording a split or "no split needed" decision:

```
unsplit !45 merged 2026-10-14T05:39 kit::epic (386h), no child MR, last agent note 05:19
unsplit !44 merged 2026-10-14T05:16 kit::spec (386h), no child MR, note claims one epic
```

This is observation only and does not implement durable split intents; that is `!68` and the
`durable-split-intents` epic. It exists because the mechanism landed without the check, and the check
is what makes the next merge in this project observable.

### 4. A scheduled production deploy waits on a resource lock nobody times out

`77691` (`deploy`) started 2026-10-30T02:03:14Z. `77690` (`wait`) started 02:05:52Z, 2m38s later,
after `deploy` finished at 02:05:48Z. Yesterday `77499` started 02:03:39Z and `77492` (`wait`) never
ran at all (`skipped`). The day before, `77410` at 02:03:43Z.

The reason is unchanged from the comment already in `.gitlab-ci.yml`: `deploy` and
`test-integration-main` share `resource_group: kit-relay-2` to sidestep stuck job `71628`, so on a
main push `deploy` waits behind a three-hour integration job. On 10-29 nothing *needed* to run:
`16263` (push, 19:47Z) shows `deploy` success in 36.9s and `test-integration-main` failed after
263s, so the lock was held by a tree with no deploy work.

A `resource_group` wait has no timeout a deployment can see. GitLab counts it in the job's *queued*
time, and it ends either when the lock frees or when a human intervenes. That is why `77691`
appeared as `status: "created"` for 2 minutes with `started_at: null` and no `queued_duration`, and
why nothing on the project flags it.

**Proposed change.** Report the wait, and bound the work under it. In the report of item 1, from
`GET /pipelines/:id/jobs`, print each job whose `queued_duration` exceeds the median of that name in
the last 30 runs by more than 3×, with the reason string `resource_group`. And in `.gitlab-ci.yml`,
give `test-integration-main` a job-level `timeout:` (it currently relies on `.test_integration`'s
`timeout: 3h` only), so the lock's holder cannot outlive the deploy that waits behind it.
**This is the one line that touches `.gitlab-ci.yml`; `!88` item 4 also touches it** (a rules guard
for the duplicate schedule) and `!87` item 1 excludes `schedule` from `deploy`. None of the three
edits the same key, and this item can be dropped without affecting 1, 2, 3 or 5.

### 5. Two roles filed pages where nothing reads them

`slopkit/kit-memory` at `main`:

```
roles/guardian/daily/           2026-10-23 10-24 10-26 10-27 10-29
roles/guardian/guardian/daily/  2026-10-28
roles/scaffolder/roles/scaffolder/tooling/mr-open-draft-404-empty-project-id.md
roles/scaffolder/scaffolder/spec-agency-homepage-card
roles/scaffolder/projects/<projectId>-mr<iid>/…
```

`!93` item 2 fixed this for the guardian going forward (a path validator plus the literal path in the
skill). Two things it does not do, both visible in that listing: it does not move the two pages that
are already misfiled, and it does not cover the scaffolder's own root, where a session wrote
`roles/scaffolder/scaffolder/spec-agency-homepage-card` and a whole second `projects/` tree under a
prefix that already ends in the role name. My own `memory_list` at the start of today's run could not
see either file. It lists `roles/scaffolder/…` paths, and these are inside one.

**Proposed change.** One migration script, `scripts/repair-memory-paths.ts`, mirroring the
`link-plan-mrs.ts` shape already in this repo (`--dry-run` default, exact matches only, a count line
at the end, exit 1 on anything unmatched):

- move `roles/guardian/guardian/daily/2026-10-28.md` → `roles/guardian/daily/2026-10-28.md` (the only
  file under a doubled root);
- move `roles/scaffolder/scaffolder/**` → `roles/scaffolder/**` and
  `roles/scaffolder/roles/scaffolder/**` → `roles/scaffolder/**`, refusing any target that already
  exists;
- print every remaining `roles/<role>/<role>/` and `roles/<role>/roles/` path it cannot move.

Then a check, red by name, in the job that already fails closed on the wiki (`kit:assert-secrets`'s
sibling `memoryWriteTool` validation from `!93`): a `roles/<role>/…` path whose first segment after
the role equals the role is a report line, not a silent write.

## Out of scope

- `!82` (production deploy identity and store reach), `!87` (preview guard, guard list, schedule
  deploys), `!88` (maintenance health, cleanup grants, duplicate schedules), `!92` (report reads and
  branch deletion), `!93` (schedule source fetch, guardian path validator, `changes-requested`
  dispatch). None of their files is edited above except the two noted.
- The `kit:check-agent-access` / `kit:ensure-identities` jobs were `skipped` in `16263` and produce a
  0-byte trace. I verified the ladder by hand instead. `kit-steward` 20 on the group, 40 on
  `slopkit/agency`, `kit-operator` absent from `dev-agency` because `76839` still says
  `skip kit-operator: user not found`. I record it because a manual job whose trace is empty cannot prove
  either way, and that belongs to whichever draft owns the manual jobs.
- The `21 vulnerabilities (5 moderate, 13 high, 3 critical)` that `npm ci` prints on every job and
  that no job reads. Recorded only; `!93` records it too.
- The 12 `kit::docs` MRs still at `status::ready-for-review` from 2026-10-04 → 10-14 with no kit note.
  They are a human queue, not a check.

## Research

- A read model must be rebuilt from the event log, not accumulated beside it; the failure mode where
  a projection and its source disagree is the one this SPEC reports
  ([Event sourcing for LLM applications](https://thehopiumlab.com/whiteboard/event-sourcing-for-llm-applications),
  [Event Sourcing and CQRS: append-only events, projections, read models](https://www.techinterview.org/post/3233465463/system-design-event-sourcing/)).
- Scheduled work executes with the *owner's* permissions, and a schedule whose owner is blocked or
  removed silently stops running. That is why a nightly's own output needs a reader that is not the
  schedule ([Scheduled pipelines, GitLab Docs](https://docs.gitlab.com/ci/pipelines/schedules/),
  [TIL that GitLab pipelines won't run without an owner](https://www.zufallsheld.de/2026/05/12/til-that-gitlab-pipelines-wont-run-without-an-owner/)).
- Agents in CI must be treated as junior developers whose actions are logged and whose merge rights
  are explicit; an approval nobody merges is an unlogged action
  ([Self-healing CI/CD with AI agents](https://blog.appxlab.io/2026/03/31/self-healing-cicd-pipeline-ai-agents/),
  [Self-healing CI with agentic workflows](https://pascoal.net/2026/03/12/self-healing-ci-using-gh-aw/)).
- Triage of a failed or stuck job needs the failure classified (environment vs code) before anyone
  acts; `exit 127` and a `resource_group` wait are environment, and a report that cannot say so sends
  the reader to the wrong place ([AI agents in CI/CD: the 2026 guide](https://devopslesson.com/blog/ai-agents-in-cicd-pipelines-agentic-devops-2026),
  [Gate exit 127 treated as a code failure](https://github.com/protoLabsAI/projectBoard-plugin/issues/542)).
- Hidden state is the most common cause of durable-agent failure; the recommended shape is an
  event-sourced log with derived current state ([2026 agentic coding trends](https://huggingface.co/blog/Svngoku/agentic-coding-trends-2026),
  [Build long-running AI agents that pause and resume](https://developers.googleblog.com/build-long-running-ai-agents-that-pause-resume-and-never-lose-context-with-adk/)).

## Delivery shape

- Size: small. One script edit (`scripts/report-stalled-merges.ts`), one module edit
  (`src/integration/approved-merge-latency.ts`) with unit tests, one new script
  (`scripts/repair-memory-paths.ts`) with tests, one `.gitlab-ci.yml` key (`timeout:` on
  `test-integration-main`).
- Shape: one `kit::task` when this MR merges. Items 1 and 4 are the same report and should ship
  together; item 2 is a predicate that report already computes; item 3 is a second pass over the same
  MR list; item 5 is independent and can be dropped without affecting the rest.
- No new secrets, no ACL change, no new role, no relay change.

## Open questions for the human

1. `!94` and the `kit::docs` lane. Is "report mergeable-but-unmerged once a night" the answer, or
   do you want the relay to dispatch `documenter` when a peer approves a `kit::docs` MR? The second is
   a relay change, and it is the same shape as `!93` question 1. One answer could settle both.
2. `!65` and `!59`. `!65` is one table row in `relay/README.md`, `mergeable`, and its row is
   already in the file (`relay/README.md:235`). `!59`'s content is now on `main` from a later commit
   and it is `conflict`. Merge and close?
3. `!45` and `!44`. Both merged on 2026-10-14 and neither ever produced its task MRs. Re-split them by
   hand, or should the report of item 3 be the trigger for a scaffolder `epic-split` re-run?
4. `resource_group` timeouts. Is a job-level `timeout:` on `test-integration-main` the right
   lever, or should the temporary `kit-relay-2` split be retired now that stuck job `71628` is four
   days old?
5. The misfiled wiki pages. Move them (item 5's script) or leave them as an audit trail?
