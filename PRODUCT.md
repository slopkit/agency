# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

`relay/ui/` — a bundled SPA served by the existing kit-relay pod, with a JSON + SSE API on the
same origin. Prototypes in `docs/prototypes/relay-console/` are static HTML/CSS/JS.

## Users

SlopKit's operator (one human, several enrolled projects). They are usually not at a desk: they
check in from a phone between other work, and they open a laptop when something needs a real
decision. Their job is to keep a fleet of agency agents moving without reading every MR.

Today they do this by opening GitLab per project, opening each MR, reading notes, and guessing
whether an agent is working, stuck, or waiting for them. Nothing tells them what needs *them*.

## Product Purpose

The relay console is the single surface for managing the execution of an agency spec: what the
agents are doing, what is blocked, what needs a human decision, and how to answer it. It succeeds
when the operator can triage the whole fleet in under a minute on a phone and resolve anything
that needs a person without opening GitLab.

GitLab is the backend and the escape hatch: the console never becomes a worse code host, and any
action that the console does not cover is one tap away from GitLab.

## Positioning

Agency work is a state machine over merge requests — `kit::spec` → `kit::epic` → `kit::task`, with
nine statuses and a ten-round review budget — and no existing tool renders that machine. GitLab
renders MRs as independent objects, so a spec's execution is invisible as a whole. The console's
unique object is the **spec run**: one spec, its epics, its tasks, the agents on them, and the
round counter, read live from GitLab labels, plan frontmatter, and the Flue durable stream.

## Constraints

- **Authority.** GitLab labels are the only source of truth for status. Plan files are the source
  of truth for parentage. Relay memory is never a source of truth (it clears on pod restart).
- **Writes.** Human comments, approvals, and status changes are posted as the signed-in user via
  GitLab OAuth. Agent orchestration (start/stop session) uses the relay's own credentials. The
  merge gate is the human's GitLab approval, mirrored by the relay into `human::approved`; an
  approval cast by a `kit-*` identity is refused, and a merge reconciles the label from the approval
  GitLab holds — logging a merge nobody approved rather than inventing one.
- **Blocked is one-way for agents.** `status::blocked` has no outbound edge in the state machine;
  only a human can move an MR out of it. The console is the intended escape hatch.
- **Activity is summary-first.** The console shows status, round count, and the last round's shape,
  then links to the Rig runtime UI for the full conversation.
- **Mobile parity.** Every write action is available on a phone.
- **Secrets never reach the browser.** The relay proxies GitLab; the browser holds only a signed
  session cookie.

## Open decisions

None outstanding for v1. Deferred: a console-hosted chat (a grill runs in its own window), spec
authoring, thread resolution, multi-replica relay, and durable relay event history.
