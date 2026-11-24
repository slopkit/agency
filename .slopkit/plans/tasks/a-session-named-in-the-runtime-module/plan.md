---
title: A session is named in the runtime session module only
status: "status::draft"
kind: task
parent: relay-wake-mechanism-seams
spec: janitor-wake-machinery-seams
source_mr_iid: 252
split_from_mr_iid: 252
mr_iid: 259
---
# A session is named in the runtime session module only

**Epic:** `.slopkit/plans/epics/relay-wake-mechanism-seams/plan.md`, task 4 of 5. Tasks 1–3 landed
first.

## Problem and evidence

The relay derives session names in its own file (`relay/dispatch.ts:207` with the steward date parts at
`:180` and the mention key at `:201`), re-exporting the runtime module's name builders beside them
(`:136`). `src/runtime/session.ts` already writes the name shape and parses it back
(`parseAgencySessionName`), and `docs/checks.md` names it as the one writer for the direction the
console reads. So a name has two writers today, and the reader lives with only one of them.

## In scope

- One derivation of the names the dispatcher produces — the steward date parts, the mention key, and the
steward, operator, indexer, MR and push names — beside the parser in the runtime session module.
- The dispatcher asks for the name instead of building it, and the module-lifetime cache or prefix logic
that today lives with the derivation moves with it.
- The existing name cases move to the runtime module's test, including the relay-side cases; none is
  deleted.
- The `docs/checks.md` session-name row is true of the derivation as well as the shape.

## Out of scope

- Any new name shape, prefix, or naming rule. Every name produced today is produced identically after.
- The console, the CLI callers and the supervisor API.
- Where a name is *used* (silence watch, recovery, session index) — those keep taking the name as an
  input from the dispatcher; only the derivation moves.
- Removing an export a production caller still imports.

## Risks and unknowns

- **A re-export with no caller is a second home by another route.** After the move, the dispatcher's
  re-export block at `relay/dispatch.ts:136` becomes a forwarding alias nobody imports; the tests import
  from the runtime module instead. Check: `git grep -n "from \"./dispatch"` and each imported name's
  real home.
- **The push name is a shape of its own.** `agencySessionName(projectId, 0, role)` is the push form the
  parser treats specially; a move that normalises it changes what the console reads. The check is the
  parse-back case for MR, push and conversation names the epic's Proof section requires.
- **Date parts can drift across midnight.** The steward name uses a UTC date from the injected clock; a
  move that reaches `process.env` or `Date.now()` instead of the injected clock changes a name near
  midnight. The check is a fixed-clock case.

## Dependencies

Task 3 (`.slopkit/plans/tasks/a-wake-prompt-written-in-one-module/plan.md`) — the same file's import
surface is rewritten there. Task 5 waits on this one.

## Approach

The derivation joins the module that already parses and writes the shape, so a name can only change in
the file its reader shares. The dispatcher keeps calling for a name at the same points, so no module in
tasks 1–3 is reopened.

Rejected: a new relay-side `session-names` module. That leaves the writer and the parser in two places,
which is the condition that produced the second writer.

## Acceptance criteria

- A change to how a session is named lands in `src/runtime/session.ts` and its test, and nowhere in the
  relay dispatcher.
- Every name the dispatcher produces parses back to the same project, the same MR (or `push`) and the
  same role it was built from.
- The steward day, operator conversation and indexer conversation names are byte-identical to `main`'s.
- No production import breaks; the webhook server, the operator CLI and the supervisor-facing code keep
  resolving the names they import today.
- No forwarding re-export remains from the relay dispatcher for a moved name nobody imports.

## Proof

- `npm test`, `npm run check:types` and `npm run lint` on the branch, suite total unchanged from `main`.
- A case in the runtime session module's test builds each name the dispatcher produces — MR, push,
  steward day, operator conversation, indexer conversation — and asserts `parseAgencySessionName` returns
  the same project, slot and role. The MR body quotes it.
- The assertion-set comparison from the epic's Proof section is empty, or the MR body declares each
  changed assertion as a behaviour delta.

## Open decisions

None.
