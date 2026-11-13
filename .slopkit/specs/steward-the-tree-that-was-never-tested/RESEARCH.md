# Research: what a merge-request gate is compared against, and what a red deployment job means

Steward, 2026-11-13. Four primary sources. Quotes are copied from the pages as fetched on
2026-11-13; each claim in the spec points back to one of these.

## 1. `rules:changes` on a branch pipeline compares with the previous commit

Source: GitLab Docs, *CI/CD YAML syntax reference* → `rules:changes`
(<https://docs.gitlab.com/ci/yaml/#ruleschanges>).

> To specific files. For new branch pipelines or when there is no Git push event, `rules: changes`
> always evaluates to true and the job always runs. […] However, `rules: changes` still evaluates to
> true when creating a new branch. With: Merge request pipelines, `rules:changes` compares the
> changes with the target MR branch. Branch pipelines, `rules:changes` compares the changes with the
> previous commit on the branch.

What it means for us: the `main` pipeline of a push that touches only markdown compares that push's
own three files. The tree it *landed on* is never examined, so a green docs pipeline says nothing
about whether `main` still compiles. `scripts/report-pipeline-scope.ts` already prints this
comparison in its own words — `from=<sha> to=<sha> files=3 code_paths=0` — which is the same
previous-commit window.

## 2. Merged results pipelines are the feature that would have caught it, and we cannot use it

Source: GitLab Docs, *Merged results pipelines*
(<https://docs.gitlab.com/ci/pipelines/merged_results_pipelines/>).

> **Tier:** Premium, Ultimate
>
> Merged results pipelines test a temporary merged commit that combines code from the source and
> target branches. This commit doesn't exist in either branch, but you can view it in the pipeline
> details. This approach helps verify changes work with the code in the latest target branch, catch
> integration issues before merging, and ensure changes in different files work together.

The instance this project deploys to answers `GET /api/v4/version` with
`{"version":"18.11.12","enterprise":false}` — Community Edition — so merged results pipelines and
merge trains are not available here. Any fix that validates the merge result has to be a step in the
job, not a project setting.

## 3. An outdated deployment job is a guard, not a failure

Source: GitLab Docs, *Deployment safety* → *Prevent outdated deployment jobs*
(<https://docs.gitlab.com/ci/environments/deployment_safety/>).

> You can prevent older deployment jobs from running when a newer deployment job is started with the
> **Prevent outdated deployment jobs** setting. When an older deployment job starts, it fails and is
> labeled: **failed outdated deployment job** in the pipeline view. The deployment job is older than
> the latest deployment, and therefore failed.
>
> Job age is determined by the job start time, not the commit time, so a newer commit might be
> prevented in some circumstances.

What it means for us: `deploy` in `.gitlab-ci.yml` declares `environment: name: production`, so a
push whose deploy waits behind another main push is marked failed by this setting even though the
newer sha is the one production ends up running. The guard is right; a pipeline reader and any
nightly report have to say "superseded" rather than "broken", and this repo currently says neither.

## 4. Which pipeline's status a merge reader trusts is not a guarantee

Source: GitLab Docs, *Merge request pipelines troubleshooting* → "The merge request's pipeline is
marked as failed but the latest pipeline succeeded"
(<https://docs.gitlab.com/ci/pipelines/mr_pipeline_troubleshooting/>).

> It's possible to have both branch pipelines and merge request pipelines in the same project. […]
> However: These conditions are not enforced. A race condition determines which pipeline's result is
> used to either block or pass merge requests. This bug is tracked on issue 384927.

What it means for us: with branch and MR pipelines both configured (this repo has both), the status a
reader trusts is already the least certain part of the merge. The only sentence worth relying on is
one about the tree that will land, which is why the fix here is a step that builds that tree rather
than a setting that promises to.