---
title: "Operator subscriptions: MR and pipeline changes arrive as prompts"
status: "status::draft"
kind: epic
spec: operator-agent
source_mr_iid: 36
split_from_mr_iid: 36
---
**What to build:** A `subscribe` tool that registers the session against a project + object, the relay learns to accept pipeline events and to route subscription hits back to the operator session as a prompt, and the operator's prompt explains the loop.

**Blocked by:** Epic `operator-session-lifecycle` (M2).

**Source:** `.slopkit/specs/operator-agent/SPEC.md`, M3 (MR !36).

## Delivery shape

- Size: medium
- Shape: epic + tasks (at most 3 when this MR merges)
- Rationale: the subscription loop is independently testable and independently useful once the operator session exists.

## Approach

- `session_subscribe` tool: the operator names a project and what it wants (`mr`, `pipeline`, `all` on a project, optionally one MR iid or ref). Subscriptions persist in the Flue Postgres the session already has, keyed by session name. `session_unsubscribe` is the other half; the tool is idle if persistence is unavailable, and says so rather than failing silently.
- The relay learns `pipeline_events`. `ensureProjectWebhook` adds `pipeline_events: true`, so `kit:ensure-webhook` must be re-run in each enrolled project after this lands — call that out in the plan and in the MR note, do not assume it happens.
- On a matching event the relay prompts the operator session, not a per-MR role. The prompt is a short factual line: project, object, action, url, and the MR/ref, so the operator decides what to do. Route through the existing `RuntimeClient.prompt`. Reuse the MR-update path for MR events rather than adding a second dispatcher.
- The operator's prompt (`src/agents/operator.ts` blurb + `sharedInstructionsForRole`) explains the loop in the operator's own words: how a subscription arrives, that it may ignore one, how to stop a stuck agent and let re-dispatch retry it, and that it must say which project it is acting on before it acts.
- Guard against feedback: an event caused by the operator's own action must not re-prompt it forever. The relay already skips bot actors for notes; extend that to subscriptions and say so in the plan.

## Risk to handle

A subscription that fires on the operator's own writes burns tokens in a loop. The relay-side actor guard is the fix and it needs a test.

## Files (starting points)

- `src/tools/subscribe.ts` (new), `src/tools/acl.ts`, `src/tools/types.ts`
- `relay/server.ts`, `relay/dispatch.ts`
- `src/gitlab/client.ts` (`ensureProjectWebhook`), `src/cli/ensure-webhook.ts`
- `src/subscriptions/*` (new store), tests alongside each.

## Acceptance

- [ ] After subscribing to a project's pipeline events, a pipeline that finishes on that project prompts the operator session with the project, status and pipeline url.
- [ ] Subscribing to one MR prompts on that MR's updates and not on another MR's.
- [ ] An event the operator caused does not re-prompt it.
- [ ] `ensureProjectWebhook` registers pipeline events; the plan names the re-run step.

## Verify

- Unit: subscription match/skip logic.
- Integration: extend `tests/workflow.integration.ts` with one case that a subscription hit prompts the operator session; keep the existing MR flow green.
