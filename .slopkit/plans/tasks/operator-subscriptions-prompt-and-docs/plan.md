---
title: the operator prompt explains the subscription loop
status: "status::draft"
kind: task
parent: operator-subscriptions
spec: operator-agent
source_mr_iid: 41
split_from_mr_iid: 41
mr_iid: 52
---
**Parent epic:** `operator-subscriptions` (MR !41). SPEC: `.slopkit/specs/operator-agent/SPEC.md`, M3 (source MR !36).

**Outcome:** the operator's standing instructions explain the loop in its own words — how a
subscription arrives as a prompt, that it may ignore one, that idle is normal, that it must name the
project it is acting on before it acts, and what it does about a stuck agent.

**Blocked by:** nothing hard. The text is only *exercised* once the relay sibling task (!51, the
routing) lands, so land this after or with it rather than before. Nothing here reads the relay code,
so writing it first is not wrong — just unverifiable end to end.

Plan: `.slopkit/plans/tasks/operator-subscriptions-prompt-and-docs/plan.md`

## Scope

Two files, text only. No source change. The operator is **not a Flue agent**: `agents/agency-operator/`
composes `unslop gitlab opencode devenv operator-kit` and declares no `FLUE_AGENT_MODULE`. There is
no `src/agents/operator.ts` and this task must not create one. Its standing instructions live in
`layers/operator-kit/AGENTS.md` (`files."AGENTS.md" = { mergeable = true; }` in
`layers/operator-kit/default.nix:142`), merged over the operator's session root.

The sibling tasks that make the loop real — the `session_subscribe` tool, `pipeline_events` in
`ensureProjectWebhook`, the relay branch that prompts the session, and the bot-actor guard — are
task 1 and task 2 of the epic. This task documents the contract they implement; it does not change
them.

## Files

- **`layers/operator-kit/AGENTS.md`** — one new short section (below). Keep the existing
  three-bullet voice; do not restructure the file.
- **`docs/superpowers/plans/2026-10-14-operator-subscriptions.md`** (new) — one paragraph in the
  same style as the other plan docs in `docs/superpowers/plans/`. Link `AGENTS.md`; do not copy it.

## Approach

### 1. `layers/operator-kit/AGENTS.md`

Add a section — heading `## Subscriptions` — of roughly these points, written as the operator's own
instructions, not as a description of the operator:

- A subscription arrives as a prompt. The relay prompts this session when an object it is subscribed
  to changes; the prompt names the project, the object, the action/status, the url and the ref. It is
  a knock at the door, not a task you must complete.
- Ignoring one is allowed. Nothing is owed; no status must change, no note must be posted. Say in one
  line that you looked and chose not to act, or say nothing.
- Idle is the normal state. Most of the time there is nothing to do and that is expected; do not
  invent work to look busy.
- Before you act on anything, say which project and which object (MR, pipeline, branch) you are
  acting on. This is already a bullet in the file for projects; extend it to objects.
- Your own writes do not come back to you. The relay drops bot actors, so a push or a status write
  you make does not re-prompt this session; do not wait for an echo, and do not loop on one.
- A stuck agent: check its transcript (`session_transcripts`) to see where it stalled, then — **if
  `session_stop` is on `main` when this lands** — stop the session and let the normal label-driven
  dispatch recreate it; **otherwise** say in the project what the agent is stuck on and ask a human to
  re-trigger it. The tool does not itself re-dispatch, so either way the retry is the normal dispatch.
  Keep the sentence tool-agnostic if unsure; the epic's M4 introduces `session_stop`.

Keep it to a short section, not an essay. The existing bullets (`say which project you are acting
on`, token authority) stay where they are; the new section covers the loop around them.

### 2. `docs/superpowers/plans/2026-10-14-operator-subscriptions.md`

One paragraph, mirroring the tone of the neighbouring docs:

- The accepted event kinds: `pipeline` and `merge_request` (an `all` subscription covers both);
  `push`, `note` and `issue` are not subscribable.
- The rule: a subscription hit **prompts** the operator session, it never **creates** one. A missing
  session is skipped and logged, not created.
- The per-project re-run: `ensureProjectWebhook` gains `pipeline_events`, so `kit:ensure-webhook`
  must be run once per enrolled project after the routing task lands; until then a project's hook is
  stale and pipeline subscriptions there look broken without being broken.
- Link `layers/operator-kit/AGENTS.md` for the operator-facing side; do not restate it.

## Acceptance

- [ ] `layers/operator-kit/AGENTS.md` has a section stating, in the operator's own words: a
      subscription is a knock, ignoring one is allowed, idle is normal, name the project and object
      before acting, its own writes do not come back, and what to do about a stuck agent.
- [ ] The stuck-agent sentence matches what exists on `main` at merge time (the recovery that exists
      today, or `session_stop` if that sibling task has merged).
- [ ] The `docs/` paragraph names the accepted event kinds, the "prompt, never create a session"
      rule, and the per-project `kit:ensure-webhook` re-run, and links `AGENTS.md`.
- [ ] No source file changes; `npm run check:types`, `npm test`, `npm run lint` stay green.

## Verify

- Read `layers/operator-kit/AGENTS.md` end to end: it still reads as one voice, the new section does
  not contradict the existing bullets, and nothing describes the operator in the third person.
- Confirm the docs paragraph links the layer file and does not duplicate it.
- The checks are the package CI (`npm ci`, `npm run check:types`, `npm test`) plus `npm run lint`;
  this task changes no code, so they are a regression guard, not new coverage.

## Out of scope

- The relay routing, the `session_subscribe` tool and the bot guard (epic tasks 1 and 2).
- `session_stop` itself — this task names it in prose, it does not implement it (M4).
- Any change to `agents/agency-operator/` or a Flue module; the operator has none.
