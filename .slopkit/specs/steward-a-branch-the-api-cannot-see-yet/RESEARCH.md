# Research: a pushed branch the API cannot see yet

Research for the steward spec of 2026-12-30. Sources are vendor documentation, an upstream issue
with its fix, retry guidance from a primary engineering source, and the forge's own records.

## GitLab: a cached branch list reports an existing branch as missing

GitLab's merge request troubleshooting page, section "Error: source branch `<branch_name>` does not
exist when the branch exists":

> "This error can happen if the GitLab cache does not reflect the actual state of the Git
> repository. This can happen if the Git data folder is mounted with noexec flag."

The documented check and remedy are the repository's cached branch names and expiring them:

> `project.repository.branch_names.include?('affected_branch_name')`
>
> `project.repository.expire_branches_cache`

Source: GitLab Docs, *Troubleshooting merge requests*,
https://docs.gitlab.com/user/project/merge_requests/merge_request_troubleshooting/

A GitLab support article covers the window right after a push: "Immediately after a push, the cache
may briefly lag behind the actual repository state, causing GitLab to report the source branch as
missing. If a merge request creation request arrives during this window, GitLab reports the source
branch as missing." (Summary as returned by search; the page itself was behind a bot check and was
not read in full.) Title and URL: *Intermittent "Source branch does not exist" when creating merge
requests*,
https://support.gitlab.com/hc/en-us/articles/29678927524380-Intermittent-Source-branch-does-not-exist-when-creating-merge-requests

GitLab issue #348565, `"Source branch does not exist" when it actually exists`, describes the same
symptom from a push followed by an MR create and notes the cache:

> "MR widget displays `Source branch does not exist. Please restore it or use a different source
> branch` when the branch actually exists."

> "Clearing the Redis branches cache by executing
> `Project.find_by_full_path('project_path/project').repository.expire_branches_cache` …"

Source: https://gitlab.com/gitlab-org/gitlab/-/issues/348565

## A real client hit the same race and fixed it by scoping the retry

Renovate issue #44498, "GitLab: MR creation race `400 source_branch does not exist` immediately
after a successful push (no retry)":

> "When Renovate pushes a branch and immediately creates the merge request, GitLab occasionally
> rejects the MR-create call with: `POST /api/v4/projects/:id/merge_requests => 400 {"message":
> {"source_branch": ["does not exist"]}}` even though the preceding `git push` returned success …
> The MR `POST` is sent only tens of milliseconds after the push completes, before GitLab (Gitaly)
> has made the new ref visible to the API — a classic eventual-consistency race."

The merged fix commit (`2546afa0`, referenced from the issue) carries this message:

> "fix(platform/gitlab): retry MR creation on transient source_branch race … Extend the existing
> `calculateRetryDelay` hook … to also retry this `400 source_branch does not exist` case, reusing
> got's bounded exponential backoff."

Source: https://github.com/renovatebot/renovate/issues/44498

## Retry guidance: the client/server line blurs under eventual consistency

AWS Builder Center, Marc Brooker, *Timeouts, retries, and backoff with jitter*:

> "HTTP provides a clear distinction between client and server errors. It indicates that client
> errors should not be retried with the same request because they aren't going to succeed later,
> while server errors may succeed on subsequent tries. Unfortunately, eventual consistency in
> systems significantly blurs this line. A client error one moment may change into a success the
> next moment as state propagates."

> "In almost all cases, our solution is to limit the number of times that the client retries, and
> handle the resulting failure earlier in the service-oriented architecture."

> "We stop retrying when the retries are not helping to improve availability."

Source:
https://builder.aws.com/content/3EumjoZascWd1oZiEgL8ORlv3qE/timeouts-retries-and-backoff-with-jitter

## Agentic best practice: a red pipeline is agent ground truth

> "During execution, it's crucial for the agents to gain 'ground truth' from the environment at
> each step (such as tool call results or code execution) to assess their progress."

Source: Anthropic, *Building effective agents*,
https://www.anthropic.com/engineering/building-effective-agents

The fleet's nightly report and the merge gate read a red `main` pipeline as ground truth about the
tree. When the red is a cache lag in the test harness, the ground truth is wrong and the nightly
report names `last-red` for it.

## What the agency's own records show

Eight `main` push pipelines failed in `test-integration-main` at `[6]` with
`POST /projects/<id>/merge_requests → 400: {"message":{"source_branch":["does not exist"]}}`
since 2026-12-19:

| pipeline | job | date | job duration (s) | push event for `spec/demo` | job gave up |
| --- | --- | --- | --- | --- | --- |
| `24974` | `137513` | 2026-12-30 | 130.7 | 09:14:55.339Z (project 1142) | 09:14:49.868Z |
| `24612` | `134838` | 2026-12-29 | 305.5 | 15:37:22.348Z (1132) | 15:37:09.375Z |
| `23811` | `128234` | 2026-12-28 | 114.0 | 03:09:47.093Z (1106) | 03:09:38.737Z |
| `23523` | `125812` | 2026-12-27 | 332.1 | 17:54:03.278Z (1101) | 17:53:39.428Z |
| `22911` | `120876` | 2026-12-26 | 257.7 | 12:56:38.322Z (1088) | 12:56:26.530Z |
| `22900` | `121067` | 2026-12-26 | 237.9 | 12:09:30.305Z (1087) | 12:09:22.816Z |
| `20924` | `106575` | 2026-12-19 | 180.3 | — | — (project 1042) |
| `20824` | `105586` | 2026-12-19 | 170.6 | — | — (project 1041) |

- Total job time on the eight failures: 1729 seconds.
- The six projects from 12-26 onward still show the `spec/demo` branch in their branch list today
  (`1142` commit `73a70894`, `1132` `0d0b37c5`, `1106` `f0e3fc8b`), so the push that the MR create
  called missing had in fact created the branch.
- In `137513` the four retries are logged at `09:14:34.380`, `09:14:38.309`, `09:14:42.436`,
  `09:14:45.911` and the job fails at `09:14:49.868`; the push event for the branch is recorded at
  `09:14:55.339`, 5.5 seconds after the job stopped waiting.
- `report-default-branch.ts` printed `last-red=24612 test-integration-main (1 error) 10h25m ago`
  in the 02:03 job `136254` on 2026-12-30, so a cache lag is named as the last red on `main`.

## What the harness does today

The integration test's merge request create helper retries only the exact 400 message four times
with a two-second sleep (`tests/workflow.integration.ts`): `if (!staleBranch || attempt >= 5)
throw error;`. It does not check whether the branch exists through the branches API first, and the
harness already has a bounded poll with elapsed logging (`pollUntil` / `waitFor` in
`src/integration/workflow-wait.ts` and `tests/workflow.integration.ts`) used for every other wait in
the same job.
