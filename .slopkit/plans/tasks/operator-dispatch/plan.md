---
title: An operator's mention dispatches the role it names
status: "status::draft"
kind: task
spec: operator-dispatch
source_mr_iid: 209
mr_iid: 209
---
# An operator's mention dispatches the role it names

**Outcome:** a comment written by the operator's GitLab identity that names `@kit-<role>` starts that
role on the MR the same way a person's mention does, including a role that already posted there. Every
other bot note still starts nothing. A stopped or stalled session can be woken by the operator instead
of by whoever visits the MR next.
**Spec:** `.slopkit/specs/operator-dispatch/SPEC.md` (the whole document; the scaffolder sized it as this
one task, so there is no parent epic).

## Problem and evidence

The relay drops a note before it reads the note body:

- `relay/server.ts`, MR note branch: `if (isBotUsername(user?.username)) return null;`. `isBotUsername`
  matches every `kit-*` identity and every access-token bot (`group_<n>_bot_…`, `project_<n>_bot…`). The
  operator is `kit-operator` when it acts through a PAT, or an access-token bot when its credential is
  installed that way. Either way the comment is gone before `attrs.note` is examined.
- Removing the drop alone would not dispatch anything. `decidePreflight` in
  `src/agent-ci/preflight.ts` skips a role that already posted a `kit-<role>` note when no human label
  change, human note, or peer status handoff followed. Every operator write is a bot write, so none of
  the three predicates can be true for it. The wake would be resolved and then skipped, with a log line
  saying it was skipped to avoid a loop.
- The operator has no dispatch tool. `session_stop` deletes and stops there. Its docs say a stopped
  session "comes back through the next label-driven relay event, or from a fresh operator prompt"
  (`README.md`, session control), and the operator's own instructions say "do not re-dispatch it
  yourself" (`layers/operator-kit/AGENTS.md`).

So today an operator can stop a runaway session and then has to ask a person to type "retry" on the MR.
That request is the thing the operator exists to remove.

## In scope

- A comment authored by the operator's identity on an MR dispatches exactly the roles it names with
  `@kit-<role>`, and nothing else. Labels and the previous note's author add no roles for that note.
- A role that already posted on the MR is dispatched anyway, because the operator asked explicitly. The
  wake still carries the normal MR context: description, recent notes, label events, commits, and the
  re-run note that names the prior success.
- The operator's mention cannot dispatch the operator. A note naming only `@kit-operator` starts
  nothing; one naming the operator with another role starts only the other role.
- An operator note writes no label and does not clear `human::question`. A note with no `@kit-` mention
  dispatches nothing and posts no error note.
- Every other note path keeps today's rule: a note from any other bot, access-token bot, or `kit-*`
  role dispatches nothing, and the bot drop stays the default.
- The operator's instructions teach the mention as the way to start or restart a role, replacing the
  "do not re-dispatch it yourself" sentence. The docs that say a stopped session only returns on a
  label event or a new operator prompt name the mention as a third route.
- The dispatched wake is identifiable in the relay's log and event record as an operator request, not
  as an anonymous human note.

## Out of scope

- An operator tool, a new relay route, a direct runtime dispatch, or anything that bypasses a comment as
  the record of the request. The spec rejected the endpoint; the plan keeps it rejected.
- `session_stop` re-dispatching on its own. A retry is two deliberate steps on the MR, the stop and the
  mention, so the transcript and the MR agree on what was stopped and who was asked to run it again.
  The scaffolder raised this and no human has asked to change it.
- Operator dispatch from labels, pipelines, subscriptions, issue notes, commit comments, split,
  epic-split, wipe and document-mode events.
- Letting any other bot identity dispatch by mention, or letting the operator answer a
  `human::question`.
- Any change to the latch for wakes the operator did not cause.

## Risks and unknowns

The identity check is an authorisation rule, and this is the part worth reviewing hardest.

- The webhook claims who wrote the note. A note can carry the username `kit-operator` while coming from
  something else impersonating the payload, and a username comparison alone would accept it. The check
  must compare the operator's GitLab user id, resolved from `KIT_TOKEN_OPERATOR`, against the id in the
  webhook's `user` object. The check that proves it: a note whose username is `kit-operator` but whose
  id is not the token's user must still be dropped.
- The inverse mistake is just as bad. Trusting every bot note, or every `kit-*` note, lets any machine
  identity with a token dispatch agents. The check that proves the narrow rule: an access-token bot note
  naming `@kit-developer` dispatches nothing while the operator is configured.
- Fail closed. An unset `KIT_TOKEN_OPERATOR` or a failed `/user` read must leave the note dropped exactly
  as today, with a log line that names the reason and never the token. A failed read must not be cached
  as "not the operator", or one transient 502 disables dispatch until the pod restarts.
- The process-lifetime cache is per token value. If the cache holds one id and the variable rotates, a
  restart is not guaranteed soon, so the cache should key on the token (or on nothing else), and that
  turns rotation into a cache miss rather than a stale identity.
- If `KIT_TOKEN_OPERATOR` is ever pointed at a person's PAT, that person's notes become mention-only and
  stop clearing `human::question`. That is a deploy mistake, not a code path, so the mitigation is a
  sentence in the relay's env documentation and the operator identity check in `kit:assert-secrets`,
  not more code.
- A forced wake is not deduplicated. Two deliveries of the same operator note produce two prompts to the
  same session, because the session name is stable. A human mention has exactly the same exposure today,
  so this adds no new failure mode and needs no new guard.
- The re-run sentence in the built message currently asserts that a human changed something after the
  prior note. For a forced wake that claim is false and would mislead the agent into looking for a human
  change that is not there. The forced variant must say the operator requested the run.

## Dependencies

None to start. `KIT_TOKEN_OPERATOR` already reaches the relay pod (`deploy.nix` env), no new secret,
host, route or runtime capability is needed. The live check after deploy needs the operator identity to
exist (`kit:ensure-agent-identities`), which it does. The tests inject the identity resolver, so they do
not need the token.

## Approach

Three rules, each in the place that already owns it.

The bot drop stays the default, and one narrow exception precedes it. The note branch learns, before it
drops, whether the actor is the operator. That question is answered by a small module that reads
`/user` with the operator PAT and caches the answer. The module returns "not the operator" for an unset
token, a failed read, and a mismatched id, and logs which of those happened. It enters the handler the
way the other network reads do, as an injected dependency, so the note-dispatch tests can decide the
answer without HTTP.

Role resolution for an operator note is mentions only. `resolveDispatchRoles` already owns what a note
dispenses and already has one narrowing flag (`ignoreStateRole` for merged and closed MRs). Adding a
mentions-only mode there is cheaper than a second parser at the call site and keeps one tested answer to
"which roles does this event dispatch". The operator role comes back out of that list before dispatch,
because `@kit-operator` on a human's note must keep starting the operator conversation and `@kit-operator`
on the operator's own note must start nothing.

The latch bypass belongs in the preflight decision, not in a skipped preflight call. Bypassing preflight
would lose the MR context the agent needs and would change what a wake looks like for every reader of the
prompt. Instead the work item carries the fact that the request was explicit, the preflight input carries
it, and `decidePreflight` returns the full message without the already-posted skip. Conversation-scoped
roles need nothing here: they already bypass the latch.

Rejected: a second relay endpoint plus an operator tool (duplicates the dispatch path, adds a URL and an
authorisation check to the operator session, and hides the request from the MR); a username allowlist
(breaks on an access-token credential); trusting any bot note (any machine identity could dispatch).

## Acceptance criteria

- An operator-authored MR comment naming `@kit-developer` on an MR whose last note is `kit-developer`'s
  own wakes the developer with the MR description, recent notes, commits and a re-run line that says the
  operator asked for it.
- The same note on an MR where the named role has never run wakes it as a first run.
- An operator-authored MR comment with no `@kit-` mention wakes no role and writes no note.
- An operator-authored MR comment naming only `@kit-operator` wakes nothing; naming `@kit-operator` and
  `@kit-reviewer` wakes only the reviewer.
- An operator-authored comment on an MR with `human::question` set wakes the named role and leaves the
  label set.
- An ordinary access-token bot note, and a `kit-*` role note, naming roles wakes nothing, as today.
- A webhook note whose username is the operator's but whose user id is not the one behind
  `KIT_TOKEN_OPERATOR` wakes nothing.
- With `KIT_TOKEN_OPERATOR` unset, or the identity read failing, an operator-style note wakes nothing,
  and the relay logs the reason without the token; the next note after a failed read tries the read
  again.
- A human `@kit-<role>` mention keeps today's latch: a role that already posted and has no human change
  since is still skipped.
- The relay's dispatch log and event record distinguish an operator-requested wake from a human note.
- The operator's instructions and the relay documentation describe dispatching by mention and no longer
  claim a stopped session can only return on a label event or a fresh prompt.

## Proof

- `relay/server.test.ts`, in the note-dispatch group that already mocks the runtime and the preflight
  dependency: one case per acceptance bullet above, asserting which roles were dispatched and which
  labels were written. The `human::question` case asserts the label write was not attempted.
- A resolver test at the module boundary with a stubbed `fetch`: cached hit makes one request for two
  notes, a 502 is not cached and the next call retries, an unset token never calls out.
- `src/agent-ci/preflight.test.ts`: an explicit request with a prior `kit-<role>` note returns
  `skip: false` and a message containing the prior note reference and the operator wording; the same
  input without the flag keeps today's skip; role resolution tests cover mentions-only.
- `npm run check:types`, `npm run lint`, `npm test` pass, and nothing in the wake-expectation or
  failure-note tests changed, which is the proof that mode and reply expectations are untouched.
- After deploy, the first real operator mention should leave a `relay:` line naming the actor verdict
  and the resolved roles. That line is the live confirmation; this MR cannot produce it.

## Open decisions

None. The spec settles the identity rule, the mentions-only resolution, the operator self-exclusion and
the `human::question` behaviour, and the stop-then-mention shape stays as the scaffolder described it.
