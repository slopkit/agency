---
title: A session is named in the runtime session module only
status: "status::draft"
kind: task
parent: relay-wake-mechanism-seams
spec: janitor-wake-mechanism-seams
source_mr_iid: 252
split_from_mr_iid: 252
mr_iid: 259
---
# A session is named in the runtime session module only

**Outcome:** every session name the dispatcher produces is derived in `src/runtime/session.ts`,
beside the parser the console reads, so a maintainer changing how a session is named edits one
module and its test and the dispatcher only asks for the name. Every name produced today is
produced identically.

**Epic:** `.slopkit/plans/epics/relay-wake-mechanism-seams/plan.md`, task 4 of 5. Tasks 1 to 3
land before this one.

## Problem and evidence

`relay/dispatch.ts` names sessions itself. `todayUtc` (`:176`), `stewardSessionParts` (`:180`),
`mentionConversationKey` (`:201`) and `sessionNameFor` (`:207`) contain the UTC date resolution,
the conversation key, and the branch that picks a shape from the role. At `:136` the same file
re-exports four builders whose real home is `src/runtime/session.ts`.

That module already parses the shape back (`parseAgencySessionName`, `:44`), and
`relay/console/live.ts:14` reads the name through it. So the reader sits beside the writer, and the
derivation does not. `docs/checks.md:76` names `src/runtime/session.ts` as the one home of the
session name shape, which is true of the shape and false of the derivation it documents.

Two costs, both with a receipt. Changing how the steward session is dated means editing the
dispatcher; changing how the shape is written means editing the runtime module. And the dispatcher's
re-export block makes the runtime module's builders look like dispatcher exports, which is how the
second writer got there in the first place.

Only `relay/dispatch.test.ts` imports a re-exported name from the dispatcher (`:5`, `:6`, `:9`).
`relay/server.ts:35` and `src/cli/*` already import from `src/runtime/session.ts`, and
`relay/operator-api.ts` imports `defaultConversationId` and `startOperatorSession`, neither of which
moves.

## In scope

- The derivation moves beside `parseAgencySessionName` and the day and conversation builders that
  already live there: the role-to-shape choice, the steward date resolution, the mention key, and
  the MR and push names.
- One UTC date per dispatch serves both the steward session name and the steward session's
  conversation id.
- The dispatcher's forwarding re-export of the moved names goes, and the two test imports that
  relied on it move with it.
- The name cases move to the runtime module's test. None is deleted.
- The `defaultConversationId` case that compares its MR key with the mention key stays, now
  importing the key from its new home, so the two derivations cannot drift unnoticed.
- `docs/checks.md` names the derivation's home, for the derivation as well as the shape, and the
  comment on `assertConversationId` stops crediting the relay as the deriver.

## Out of scope

- Any new name shape, prefix or naming rule. No name the dispatcher produces today changes bytes.
- The parser's grammar. The steward day, operator conversation and indexer conversation names stay
  outside it.
- `defaultConversationId`, the operator start and its CLI. Its MR branch builds the same
  `<mrIid>-<projectId>` string as the mention key, and that duplication stays, guarded by its test.
- The indexer's create-context `date` field, and the steward create settings (repo URL, project
  path, default branch). Those are create-time env and belong to the steward create, not to naming.
- Where a name is used. The silence watch, the recovery ladder and the session index keep receiving
  the name from the dispatcher, which is why tasks 1 to 3 are not reopened.
- The console, the CLI callers and the supervisor API.

## Risks and unknowns

**The round trip only covers the MR grammar.** `parseAgencySessionName` deliberately returns null
for `agency-steward-<date>`, `agency-operator-<id>` and `agency-indexer-<id>`
(`src/runtime/session.test.ts:62`). A proof that asserted a round trip for those would force a
grammar change and break the console's grouping. The check is the existing null case staying green
while the new round-trip cases cover MR and push only.

**The steward date is resolved once and read twice.** `stewardSessionParts` returns `date` and
`name`, and the steward create uses `steward.date` for `stewardConversationId` as well
(`relay/dispatch.ts:989`, `:1011`). A split that resolves the date again for the name names one day
and opens the conversation of another when a create crosses UTC midnight. The check is a steward
create with `KIT_STEWARD_DATE` set whose created name and create context carry the same date, plus
one resolution per dispatch at the call sites.

**The date source can multiply.** Today the steward name reads `KIT_STEWARD_DATE`, else the wall
clock, while the indexer's context date reads the injected `deps.now`. A move that has the name read
a different clock changes a name near midnight. Keep the precedence, and let the function take the
fallback instant as an argument so the near-midnight case is a fixed input rather than a test that
races the clock. No dispatcher call site passes anything new.

**The same MR key is built in two places.** `defaultConversationId` (`:173`) and
`mentionConversationKey` (`:204`) both produce `<mrIid>-<projectId>`. The epic keeps
`defaultConversationId` beside the operator start, so this task moves only the mention key. A diff
that "unifies" the two has crossed the epic's boundary; the equality case at
`relay/dispatch.test.ts:2194` is what catches the drift.

**The moved key validates through a guard that documents its caller.** `mentionConversationKey`
goes through `assertConversationId`, whose comment names the relay as the deriver. The module is a
leaf and imports nothing, so there is no cycle, but leaving the comment alone adds a third stale map
next to the two `docs/checks.md` rows this epic is moving.

**Address churn is test-only.** No production importer reads a moved name from the dispatcher, so
the spec's "every export stays importable from its current address" narrows here to "every
production importer still resolves". The check is `git grep -n "from \"./dispatch"` under `relay/`
and each moved name's real import site; a production importer appearing in that grep is a plan
change, not a test fix.

## Dependencies

Task 3 (`.slopkit/plans/tasks/a-wake-prompt-written-in-one-module/plan.md`) lands first. It
rewrites the dispatcher's import block and splits the flat test harness, which is exactly the region
this task edits. At the time this plan was written tasks 1 to 3 were still open (!257, !255, !258),
so the derivation's call sites are still in one 1,900-line dispatcher; after task 3 merges they sit
in the lifecycle module's create paths and the dispatcher forwards the name. The moved module takes
the same shape either way, but a branch written against today's file and merged afterwards conflicts
in the import block, so rebase onto the task 3 merge before review.

Task 5 (`a-create-time-env-has-one-home`, !256) follows this one.

## Approach

The derivation joins `src/runtime/session.ts`, beside `parseAgencySessionName` and the builders it
already exports: `agencySessionName`, `agencySessionPrefix`, `agencyStewardSessionName`,
`agencyOperatorSessionName` and `agencyIndexerMentionSessionName`. The dispatcher keeps one call that
asks for a name from the work's identifying fields, and hands the resolved date to the steward
create so the name and the conversation id come from one value.

The steward parts split along the line the epic already draws. The date-and-name half moves; the repo
URL, project path, default branch and project id stay with the steward create, because they are
create-time settings and task 5 owns create-time env.

Rejected: a relay-side `session-names` module. It leaves the writer and the parser in two files,
which is the condition that produced the second writer.

Rejected: putting the mention key in `src/agent-ci/conversation-id.ts`, beside
`assertConversationId` and the two conversation-id builders. The key is a conversation id, but its
only two consumers are the two name builders, and the epic's rule is that a maintainer changing a
name reads one file. The key stays with the names it builds.

## Acceptance criteria

- A maintainer changing how a session is named, whether the role-to-shape choice, the steward date,
  the mention key or a shape, lands in `src/runtime/session.ts` and its test. The relay dispatcher
  keeps no derivation: no UTC date resolution, no conversation key, no branch that picks a shape
  from a role.
- For every MR role the dispatcher creates, the name it creates parses through
  `parseAgencySessionName` back to the same project id, the same MR iid and the same role. The push
  form parses back to the same project, `"push"` and the same role.
- The steward day, operator conversation and indexer conversation names the dispatcher creates are
  byte-identical to `main`'s for the same inputs, and still parse to null.
- A steward wake resolves one UTC date and uses it for both the session name and the session's
  conversation id, including when `KIT_STEWARD_DATE` is unset.
- No forwarding re-export of a moved name remains. The webhook server, the operator API, the
  operator and steward CLIs, the console and the session-stop tool resolve every name they import
  today, from the same module as today.
- `defaultConversationId` keeps its home and its behaviour, and its MR key still equals the moved
  mention key.
- A reader following `docs/checks.md` to change how a session is named lands in the runtime module,
  and the guard that validates a conversation id names the runtime module as the deriver.

## Proof

- `npm test`, `npm run check:types` and `npm run lint` on the branch.
- Added cases in the runtime module's test: the MR and push round trip for each MR role; the
  steward day name with `KIT_STEWARD_DATE` set and with a fixed fallback instant on either side of
  UTC midnight; the operator and indexer conversation names byte-identical to today's literals; the
  mention key refusing an id a session name cannot carry. The MR body quotes the round trip and the
  two-clocks case.
- The existing steward create case keeps its name and conversation-id assertions, quoted in the MR
  body for one `KIT_STEWARD_DATE`, which is the one-date-per-dispatch evidence.
- The `defaultConversationId` describe keeps its equality assertion against the moved key, quoted
  in the MR body.
- Assertion-set comparison against `main`: no assertion removed or weakened, additions listed in the
  MR body.
- Grep receipts in the MR body: no `stewardSessionParts`, `sessionNameFor`, `todayUtc` or
  `mentionConversationKey` definition under `relay/`; the dispatcher's re-export line gone; every
  importer of a moved name pointing at the runtime module.

## Open decisions

None.
