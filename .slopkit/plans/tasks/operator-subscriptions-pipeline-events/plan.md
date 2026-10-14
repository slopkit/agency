---
title: relay accepts pipeline events and prompts the subscribed session
status: "status::draft"
kind: task
parent: operator-subscriptions
spec: operator-agent
source_mr_iid: 41
split_from_mr_iid: 41
---
**Parent epic:** `operator-subscriptions` (MR !41). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M3 (source MR !36).

**Outcome:** a pipeline event on an enrolled project matches the stored subscriptions and prompts the operator session with a short factual line; an MR event matched by a subscription rides the existing MR path instead of dispatching a second session; an event the operator caused never re-prompts it.

**Blocked by:** the store and tools task (sibling draft MR) — the routing reads that store.

Plan: `.slopkit/plans/tasks/operator-subscriptions-pipeline-events/plan.md`

- `src/gitlab/client.ts` (`ensureProjectWebhook`): add `pipeline_events: true`; the PUT path makes a re-run an update. Assert it (create + update) in `src/gitlab/client.test.ts`; update `src/cli/ensure-webhook.ts` only if it asserts the body.
- `relay/server.ts`: a `pipeline` / subscribed-`merge_request` branch beside the agent branch, with the store read and the prompt as `RelayDeps` seams.
- Ack `204` before the prompt (same reason as the push path: four webhook timeouts auto-disable the hook).
- Missing operator session → skip and log, never create one; bot actor (`isBotUsername`) → no prompt, with a comment at the call site.
- Reuse the MR branch for a matched MR event — never a second dispatcher.
- Prompt: project, object (`pipeline #NNN` / `MR !12`), action/status, url, ref, then `You are subscribed to this object. Decide whether to act; you may ignore it.`

**The MR must name the per-project `kit:ensure-webhook` re-run step** — an idle project's hook row stays stale until then, and no acceptance item may depend on a hook that was never re-registered.
