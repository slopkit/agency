# Research: budget sizing for a cold-store CI build

Steward review, 2026-12-15. Sources read directly; snippets from search results are not relied on.

## Question

When a CI gate bounds an inner build call separately from the job timeout, how should that bound be
sized so a cache repair does not red every merge request?

## Local evidence

- [the publish script](../../../scripts/ci-publish-agents.sh) sets
  `BUILD_BUDGET="${KIT_PUBLISH_BUILD_BUDGET:-600}"` and prints every effective budget on the
  trace's second line. Its comment sizes the bound from "the warm path is 21 to 43 s" and says the
  dry run "builds one image and gets the shorter bound". The same bound is then used for
  `./rig agent build agency-developer --system "$SYSTEM"`.
- [the CI configuration](../../../.gitlab-ci.yml) gives `.publish_agents` `timeout: 2h` and gives
  `kit-publish-dry-run` only `RIG_PUBLISH_DRY_RUN: "1"`, so the dry run inherits the 600 s script
  bound inside a 7200 s job allowance. The `publish-chromium` job overrides its inner budget with
  `KIT_PUBLISH_ROLE_BUDGET: "4800"`, commented "A cold closure per tag call, well under the 3h
  backstop".
- [the publish tests](../../../src/ci/publish-agents.test.ts) already parse job blocks from the CI
  configuration (the chromium budget assertion) and run the script against a stub CLI (the
  budget-trip test at 1 s). No new seam is needed.
- Observed traces:
  - job `102904` (12-12 21:54, warm store): build call 11.99 s, job succeeded 14.34 s after the
    next minute, 84.9 s total.
  - job `103593` (12-14 23:43) and job `103695` (12-15 00:22), after the runner cache was cleared:
    each printed the 17-layer `agency-developer` chain and was killed at 600 s with exit 124,
    632.7 s and 619.3 s total.

## Primary sources

- **GitLab, CI/CD YAML syntax reference, `timeout` and `variables`**:
  https://docs.gitlab.com/ci/yaml/ (source:
  https://gitlab.com/gitlab-org/gitlab/-/raw/master/doc/ci/yaml/_index.md).
  `timeout` configures a job-level timeout that takes precedence over the project-wide setting and
  cannot exceed the runner's maximum. Job `variables` are available to the job's `script`, so a
  script-read budget can be set per job. This is the mechanism the `publish-chromium` job already
  uses and the dry-run job does not.
- **GitLab, Caching in GitLab CI/CD**:
  https://docs.gitlab.com/ci/caching/ (source:
  https://gitlab.com/gitlab-org/gitlab/-/raw/master/doc/ci/caching/_index.md).
  Cache is stored where the runner is installed (or in object storage for distributed caching),
  and the docs describe how to maximize availability and how S3 cache objects can be deleted by
  lifecycle rules. A warm cache is an optimization, not a precondition a merge gate can assume
  after a runner repair.
- **Nix Reference Manual, `nix.conf`**: https://nix.dev/manual/nix/2.24/command-ref/conf-file.
  Substituters let Nix fetch pre-built store paths; a store missing those paths builds the
  derivations locally. `max-silent-time` (the setting whose deprecated alias is `build-timeout`)
  defaults to 0, meaning no per-build cap, so the caller's `timeout` is the only bound on a cold
  build. (Same page also documents the deprecated `build-timeout` alias.)
- **Nix Reference Manual, HTTP Binary Cache Store**:
  https://nix.dev/manual/nix/2.24/store/types/http-binary-cache-store.
  A binary cache store serves store paths; a local store without a cache hit has to produce them.
- **Anthropic, "Building effective agents"**:
  https://www.anthropic.com/research/building-effective-agents.
  Recommends the simplest solution that works and says agents must gain ground truth from the
  environment at each step. A gate that cannot finish its first cold check gives neither the agent
  nor the human a verdict on the change, only on the runner's cache state.

## Findings

1. The dry-run build is the only caller of the script's `BUILD_BUDGET`; it is bounded at 600 s while
   the job is allowed 2 h. The default was calibrated against a warm store (21 to 43 s, measured
   47 s on 12-12) and has no headroom for the same 17-layer chain built cold.
2. The pipeline already has the right shape for cold closures: `publish-chromium` overrides its
   inner budget per job, with a comment naming the cold closure. Applying the same override to the
   dry-run job is the smallest change consistent with the configuration.
3. A job-level override keeps the script's 600 s default for local and other callers, and the
   existing trace `budgets:` line makes the effective value visible without a new message.
4. The existing publish layout tests can pin the override the same way they pin the chromium
   budget: above the script default, below the job timeout. No new test seam or secret is needed.
