---
title: the operator prompt explains the subscription loop
status: "status::draft"
kind: task
parent: operator-subscriptions
spec: operator-agent
source_mr_iid: 41
split_from_mr_iid: 41
---
**Parent epic:** `operator-subscriptions` (MR !41). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M3 (source MR !36).

**Outcome:** the operator's standing instructions explain the loop in its own words — how a subscription arrives as a prompt, that it may ignore one, how it treats a stuck agent, and that it must name the project it is acting on before it acts.

**Blocked by:** nothing hard, but the text is worth landing only once something can send the prompt (the relay sibling task).

Plan: `.slopkit/plans/tasks/operator-subscriptions-prompt-and-docs/plan.md`

- The operator has **no Flue module** (`agents/agency-operator/` composes `opencode`/`operator-kit`, no `FLUE_AGENT_MODULE`), so there is no `src/agents/operator.ts` and this task must not create one.
- Its prompt lives in `layers/operator-kit/AGENTS.md`: one short section on the loop — a subscription is a knock not a task, ignoring one is allowed, idle is normal, name the project and object before acting, its own writes do not come back, what it does about a stuck agent (the `session_stop` reality on `main`, or `session_stop` if that sibling task has merged).
- One paragraph in `docs/` naming the accepted event kinds, the "prompt, never create a session" rule, and the per-project `kit:ensure-webhook` re-run. Link `AGENTS.md`; do not duplicate it.

No source change is expected; the checks must stay green and the section must be readable as the operator's own instructions.
