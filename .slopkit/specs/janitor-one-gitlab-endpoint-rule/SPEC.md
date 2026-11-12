---
mr_iid: 192
---
# One rule for which GitLab a CI helper talks to

## Problem Statement

The CI helpers each decide for themselves which GitLab API they talk to, and
they answer in three different ways. Read on the default branch:

- Six call sites prefer `CI_API_V4_URL` and fall back to
  `https://${GITLAB_HOST}/api/v4`: [check-agent-access.ts](../../../scripts/check-agent-access.ts),
  [ensure-agent-identities.ts](../../../scripts/ensure-agent-identities.ts),
  [ensure-agent-members.ts](../../../scripts/ensure-agent-members.ts),
  [ensure-labels.ts](../../../scripts/ensure-labels.ts),
  [reconcile-project-hooks.ts](../../../scripts/reconcile-project-hooks.ts), and
  [pipeline-schedule.ts](../../../scripts/pipeline-schedule.ts).
- Five build only `https://${GITLAB_HOST}/api/v4` and ignore `CI_API_V4_URL`
  entirely: [cleanup-projects.ts](../../../scripts/cleanup-projects.ts),
  [remove-archived-projects.ts](../../../scripts/remove-archived-projects.ts),
  [report-pipeline-scope.ts](../../../scripts/report-pipeline-scope.ts),
  [report-stalled-merges.ts](../../../scripts/report-stalled-merges.ts), and
  [assert-steward-page.ts](../../../scripts/assert-steward-page.ts).
- The rule the package already owns ([env.ts](../../../src/gitlab/env.ts))
  prefers `GITLAB_HOST` and reads `CI_API_V4_URL` only when the host is absent.

In today's pipelines the three agree by configuration, not by construction.
`CI_API_V4_URL` is GitLab's predefined variable, and the `GITLAB_HOST` set in
eight jobs names the same instance. On a GitLab where the API answers under a
different URL (an external URL behind a proxy, a mirror, a self-host whose API
host differs), one nightly job scans one instance while another deletes
projects on a second. The report that justifies a deletion then describes the
other instance. Each script's test pins its own string, so the suite stays
green while the pipeline disagrees with itself.

The cost of the next change is already recorded. `docs/checks.md` calls a GitLab
endpoint change in the scripts "a second edit" on top of the shared rule. A
script author also has no rule to import, which is how a fourth spelling gets
written.

## Solution

One function answers which GitLab API this process uses, and every CI helper
asks it. The difference that was accidental becomes a named choice. A pipeline
trusts `CI_API_V4_URL`, because that is the instance which dispatched the job. A
session trusts `GITLAB_HOST`, because a `CI_API_V4_URL` inherited from a
runtime can name another host. After the change, a new host variable, a URL
prefix change, or a new script is one edit. The endpoint a report scanned is
the endpoint the rest of the pipeline used.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: eleven call sites and one rule, no new dependency, no interface
  outside this package. The proof is uneven rather than absent: two helper tests
  assert a whole endpoint, the rest assert only request paths and would stay
  green under either base URL. Section Testing Decisions says exactly which
  cases are new, so the task carries that work instead of discovering it.

## User Stories

1. As an agency maintainer, I want one function to say which GitLab API a
   process talks to, so a new instance variable is one edit rather than eleven.
2. As a person reading a nightly report, I want the instance a report scanned to
   be the one the rest of the pipeline touched, so its numbers cannot describe a
   different GitLab than the deletions they justify.
3. As the next person writing a CI helper, I want to import the endpoint rule
   instead of copying a fallback string, so I cannot add a fourth spelling.

## Implementation Decisions

- The rule keeps two named modes in the module that already owns it. In
  pipeline mode `CI_API_V4_URL` wins and `GITLAB_HOST` is the fallback. In
  session mode `GITLAB_HOST` wins and `CI_API_V4_URL` is the fallback. The
  default stays session mode, so no agent, tool, or relay caller changes.
- Naming the mode is the decision. Neither precedence was ever considered; each
  was whatever its first author typed. The two become one function with an
  explicit argument instead of two silent implementations.
- Both modes trim a trailing slash and fall back to the same default instance
  when neither variable is set. That is what `gitlabApiUrl` does today, so a
  pipeline with neither variable behaves like a local run.
- A helper that already accepts an injected environment keeps that parameter
  and passes it through. The rest read the process environment through the same
  function. No helper keeps its own host constant.
- A helper that builds a URL by hand from a host string receives the endpoint
  base instead of the host, so the `/api/v4` segment is appended once and in the
  rule. `assert-steward-page.ts`'s `pageUrl(host, path)` is the one such
  signature today; its test states the host it passes in and moves with it.
- Every URL the helpers build keeps its current shape. Only the base URL's
  provenance changes.
- Token precedence is untouched. Every helper already resolves `GITLAB_TOKEN`
  then `GITLAB_GROUP_ACCESS_TOKEN`, which is what the shared token rule does.

## Testing Decisions

Observe the behaviour where the code already allows it, and say plainly where it
does not yet.

The rule, proven in the module that owns it:

- Beside the existing environment tests. Pipeline mode and session mode each
  pick their winner when both variables are set, each fall back to the other
  variable, and the default instance is unchanged.
- The case that would have caught the divergence sets `CI_API_V4_URL` and
  `GITLAB_HOST` to two different instances and asserts each mode's answer.

The helpers, by what their tests can see today:

- `reconcile-project-hooks.test.ts` and `assert-steward-page.test.ts` assert
  whole endpoints. They keep those assertions, and they are the two places a
  mode swap is already observable.
- `cleanup-projects`, `remove-archived-projects`, `report-pipeline-scope`,
  `report-stalled-merges`, `ensure-agent-members`, and `ensure-agent-identities`
  assert request paths against a stubbed `fetch`. Those tests stay green under
  either base URL, so they prove no regression and not the swap. Each gets one
  case that disagrees the two variables and asserts the endpoint it called.
- `ensure-labels.test.ts` exercises only `labelPayload` and never touches the
  endpoint. It gets a case that proves which instance a label write lands on.
- `pipeline-schedule` has no test file. Its `scheduleApi(env)` already takes the
  environment, so it is the cheapest case in the set and the one that must
  exist before its call site is believed.
- `check-agent-access` and the four module-level constants
  (`ensure-agent-identities`, `ensure-agent-members`, `ensure-labels`,
  `check-agent-access`) have to read the endpoint at call time before any test
  can vary it. That read is part of the swap, not extra scope.

Proof for the work: `npm run check:types`, `npm test`, and `npm run lint` pass;
the two whole-endpoint helper tests keep the endpoint they assert today; the
mode case pins both precedences; and every helper named above has a case that
fails if it reads the other variable's instance.

## Migration order

Each step ships green, and nothing changes for a pipeline where the two
variables agree.

1. Teach the shared rule both modes, defaulting to today's session precedence.
2. Move the six `CI_API_V4_URL`-first helpers to pipeline mode, one script per
   commit. Their endpoint does not change; their tests keep the URL they assert.
3. Move the five host-only helpers to pipeline mode. Their endpoint changes only
   when `CI_API_V4_URL` is set and names another instance. That is a correction,
   and the task MR names it rather than presenting a pure refactor.
4. Delete each helper's host constant and fallback in the same change as its
   call site, so no helper carries two endpoints at once, and update the
   one-home row in `docs/checks.md` so the next script author finds the rule.

## Risks

- On a mirror or a proxy whose predefined URL is not the API host, pipeline
  mode points the five host-only helpers at the dispatching instance. That is
  the intent, but it is a behaviour change for anyone who relied on the host
  variable overriding the pipeline. The task MR must say so beside the CI
  variables.
- The relay and the tools read the shared rule. Adding a mode must not change
  the default. A default that followed the pipeline would make a relay pod adopt
  an inherited `CI_API_V4_URL`.
- Four helpers resolve the URL in a module-level constant
  (`check-agent-access`, `ensure-agent-identities`, `ensure-agent-members`,
  `ensure-labels`) that runs at import, so a test cannot vary it and the mode
  argument cannot be observed. Reading it at call time from the injected
  environment is the swap, not a refactor to postpone.
- Some helpers append project and MR paths directly and some append a suffix.
  The base URL's trailing-slash handling must stay identical to today's, or a
  path becomes `//`.
- Cleanup and report helpers print the endpoint they used. Keep that line, and
  let it name the same instance the job used.

## Out of Scope

- The helpers' hand-rolled request, error, and pagination code. This spec moves
  the base URL only; a later spec may move request shape.
- The relay's own `/api/v4` appending and the console OAuth base URL. They read
  a different variable set for a different reason.
- Token precedence, the admin-token override pattern, and which job assigns
  `GITLAB_TOKEN` in its script block.
- Pipeline schedule payloads, cron definitions, and the job variable blocks.
- The GitLab view overlay and the `gitlab-overlay/` tree.

## Further Notes

Rejected alternative: point all eleven helpers at today's shared rule unchanged.
It is right for a session and wrong for a pipeline whose dispatching instance is
`CI_API_V4_URL`. Adopting it would be a behaviour change presented as a
refactor, and on a mirror it would aim a nightly cleanup at the wrong instance.

Left alone, and worth its own spec: the overlay's UI logic exists twice. A
tested TypeScript twin and the JavaScript copy the GitLab view actually loads.
The tests prove the twin, not the shipped file, so the overlay can drift with
every test green. Choosing one home needs a build decision for the Haml overlay,
so it is not folded into this work.
