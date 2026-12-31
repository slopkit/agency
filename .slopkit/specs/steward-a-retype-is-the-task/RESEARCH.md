# Research: a retyped spec is the task, and a timed-out read loses the night

Research for the steward spec of 2026-12-31. Sources are the primary documentation of two agent
vendors, one engineering guide on retries, and the repository's own rules and records.

## An agent's path is not fixed, so an evaluation must accept the paths the rules allow

Anthropic's *Building effective agents* separates workflows, which follow a fixed path, from agents,
which do not:

> "Agents can be used for open-ended problems where it's difficult or impossible to predict the
> required number of steps, and where you can't hardcode a fixed path."

Source: Anthropic, *Building effective agents*,
https://www.anthropic.com/engineering/building-effective-agents

OpenAI's *Evaluate agent workflows* says the same on the testing side, and puts the check at the
handoff, not at the start of the agent's work:

> "Define checks for the final response and for important intermediate actions, such as a tool call
> or handoff."

> "Use traces to diagnose failures in individual runs. Turn those failures into repeatable tests so
> you can detect regressions when you change a prompt, tool, or workflow."

Source: OpenAI API docs, *Evaluate agent workflows*,
https://developers.openai.com/api/docs/guides/agent-evals

The repository's own rule already allows two paths for the same spec:

> "Tiny … **Retype this MR to `kit::task`** with `mr_retype` — no spec merge, no split, no second MR"

> "A **tiny** brief does not need a merge: `mr_retype kind=task` turns this spec into the task that
> implements it, keeping the branch and history."

Source: `src/skills/scaffolding/SKILL.md` (changed on 2026-12-22 in `!373`,
`agency/convert-single-spec-mr-to-epic-in-place`), and `src/agents/scaffolder.ts`.

## A handoff is the event to wait on, not the first turn

The same OpenAI guide names the handoff as the intermediate action worth checking. The repository's
integration harness ends its wait for a role when a note, a commit or a session turn is found
(`src/integration/agent-work.ts`, `didWork`). A session exists and has a turn as soon as the role
starts, which is what let the 11:36:26 wait end before the scaffolder's 11:41:55 retype in project
1160.

The guidance about durable waiting on an event rather than polling an intermediate state is
factor 8 of 12-Factor Agents:

> "Specifically, certain types of tool calls may be reason to break out of the loop and wait for a
> response from a human or another long-running task like a training pipeline. … durable sleep /
> pause / 'wait for event'"

Source: HumanLayer, *12-Factor Agents*, factor 8 *Own your control flow*,
https://github.com/humanlayer/12-factor-agents/blob/main/content/factor-08-own-your-control-flow.md

## A timeout on an idempotent read is retried, with backoff and jitter

AWS's Builders' Library entry on timeouts, retries and backoff with jitter names the risk of
retrying everything at once and the reason for jitter:

> "If errors are caused by load, retries can be ineffective if all clients retry at the same time.
> To avoid this problem, we employ jitter. This is a random amount of time before making or
> retrying a request to help prevent large bursts by spreading out the arrival rate."

Source: AWS Builders' Library, *Timeouts, retries, and backoff with jitter*,
https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/

The maintenance reports are the reason the retry is bounded and loud at the end: the report's own
contract says a red job is the only signal that GitLab never answered.

> "The job is green whatever the lines say, like `default-branch`: it exits non-zero only when it
> could not list the group's projects at all."

Source: `scripts/report-webhook-deliveries.ts` header.

The repository's shared GitLab request path sets one 30-second budget per request and makes one
attempt:

> `export const GITLAB_REQUEST_TIMEOUT_MS = 30_000;`

Source: `src/gitlab/http.ts`.

## What the day's records show

- `test-integration-main` jobs `142440` (pipeline `25580`, 03:38:49Z), `143994` (`25742`,
  10:13:24Z) and `144690` (`25744`, 10:15:08Z) took the retype path and failed. Their child
  projects are 1155, 1160 and 1162. Notes in 1155 and 1162 say the spec was retyped in place
  ("Retyped this MR to a `kit::task` … a spec merge and a split would only add an empty step";
  "Downgraded this spec to `kit::task` in place"), and 1162's `!1` went on to
  `status::deploy-approved` through planner, developer and tester.
- Job `142467`, the second run of `test-integration-main` in pipeline `25580`, took the split path
  (project 1156) and passed. On the same day the same fixture produced both outcomes.
- Nightly report jobs that died on a GitLab read timeout in the last seven days: `116494`
  `stalled-merges` (12-25), `116496` `webhook-deliveries` (12-25), `119308` `stalled-merges`
  (12-26) and `142154` `webhook-deliveries` (12-31). The last one failed 30 seconds after its first
  call (`could not list slopkit: The operation was aborted due to timeout`) and turned schedule
  `25548` red while the other six jobs were green. The same job on 12-30 (`136255`) took 150 s over
  158 projects and passed.
- The earlier steward spec of 2026-12-26 (`steward-a-provider-refusal-replaces-the-session`, Out of
  Scope) recorded `stalled-merges` failing on 12-25 and 12-26 and `webhook-deliveries` on 12-25 for
  the same reason and left it unowned.
