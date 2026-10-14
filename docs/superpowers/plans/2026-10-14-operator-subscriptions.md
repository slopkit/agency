# Operator subscriptions

The operator watches MRs and pipelines a human asked it to watch. The tool is
`session_subscribe`, and the store, tools and relay routing behind it are the
epic's tasks 1 and 2. This page is the contract those pieces implement.

**What can be subscribed.** `pipeline` and `merge_request`, or `all` to cover
both. A pipeline subscription can pin one ref, an MR subscription one iid; left
open, it means the whole object on that project. `push`, `note` and `issue`
events are not subscribable.

**A hit prompts, it never creates.** When a matching event arrives, the relay
prompts the operator session that owns the subscription with the project, the
object, the action or status, the url and the ref, then the standing line that
the operator decides whether to act. If that session does not exist, the relay
skips the delivery and logs it. It does not create a session, and it does not
error the webhook. An event the operator caused itself is dropped before the
prompt, so its own writes do not bring it back.

**Per-project re-run.** `ensureProjectWebhook` gains `pipeline_events`, and a
project's hook only picks that up on the next relay contact with the project.
Run `kit:ensure-webhook` once in each enrolled project after the routing task
lands. Until then that project's hook carries no pipeline events, and a
pipeline subscription there looks broken without being broken. The hook
registration is a PUT, so re-running is an update, not a duplicate.

**The session tools.** The loop turns on `session_subscribe` and
`session_unsubscribe`. The operator also carries `session_transcripts` (read
another session's Flue history, aggregates for a window with excerpts on
request) and `session_stop` (delete a session to abort its run and wipe it).
These reach the session as OpenCode adapters declared in
`layers/operator-kit/default.nix`, one per tool in the `operator` row of
`src/tools/acl.ts`, and the set is asserted in
`src/tools/opencode/adapters.test.ts`.

To the operator itself, this loop is its standing instructions, not this page:
see `layers/operator-kit/AGENTS.md`, section `## Subscriptions`.
