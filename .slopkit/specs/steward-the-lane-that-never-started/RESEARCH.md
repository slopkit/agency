# Sources for a lane that never started

Read 2026-11-16 for [`SPEC.md`](SPEC.md). Each quote was copied from the page named beside it, not
from a summary of that page.

## Level-based control, and why the resync exists

Kubernetes design principles, control logic section.
<https://github.com/kubernetes/design-proposals-archive/blob/main/architecture/principles.md>

> Functionality must be *level-based*, meaning the system must operate correctly given the desired
> state and the current/observed state, regardless of how many intermediate state updates may have
> been missed. Edge-triggered behavior must be just an optimization.

> Assume an open world: continually verify assumptions and gracefully adapt to external events and/or
> actors.

Kubernetes API conventions, on spec and status.
<https://github.com/kubernetes/community/blob/main/contributors/devel/sig-architecture/api-conventions.md>

> In other words, the system's behavior is *level-based* rather than *edge-based*. This enables
> robust behavior in the presence of missed intermediate state changes.

> The system is level-based rather than edge-triggered, and should assume an Open World.

`controller-runtime` cache options, the `SyncPeriod` doc comment.
<https://github.com/kubernetes-sigs/controller-runtime/blob/main/pkg/cache/cache.go>

> SyncPeriod determines the minimum frequency at which watched resources are reconciled.

> A period sync happens for two reasons:
> 1. To insure against a bug in the controller that causes an object to not be requeued, when it
> otherwise should be requeued.
> 2. To insure against an unknown bug in controller-runtime, or its dependencies, that causes an
> object to not be requeued ...

> If you want 1. to insure against missed watch events, or 2. to poll services that cannot be watched,
> then we recommend that, instead of changing the default period, the controller requeue, with a
> constant duration `t`, whenever the controller is "done" with an object, and would otherwise not
> requeue it ...

The second paragraph is the one that matters here. The periodic pass is not for the fast path; it is
for the events that never arrived. This repository's relay is edge-triggered from end to end: a wake
arrives as one webhook, the trigger is retried for 25 seconds, and after that the state exists only in
a note nobody's reader counts as work.

## Retry guarantees, and why re-driving is a separate decision

Temporal, "What is idempotency? And why it matters for durable systems".
<https://temporal.io/blog/idempotency-and-durable-execution>

> Temporal provides built-in retry logic for Activities, and since Activities are just events in the
> Workflow history, Temporal is able to guarantee "at least once" execution.

> Temporal recommends Activities be idempotent, or at least if they aren't, that executing an Activity
> more than once does not cause any unexpected or undesired side effects.

Temporal retry policy reference.
<https://docs.temporal.io/encyclopedia/retry-policies>

> Maximum Attempts = ∞

> limiting maximumAttempts to 1 and using normal Activities (not Local Activities) will guarantee "at
> most once" execution, meaning zero times is also possible.

So a durable system's default is "keep asking until someone reports success", and it costs nothing
because the repeated action is idempotent. This repository's wake is not idempotent: the supervisor has
no idempotency key for `prompt`, which is why
[`steward-the-lanes-that-never-ship`](../steward-the-lanes-that-never-ship/SPEC.md) forbids retrying a
prompt that may have landed, and why the spec under this file reports a lost wake instead of resending
it. The quoting is deliberate: it is the argument for the boundary, not for the omission.

## What this changed in the spec

- The report's new question is a level check, asked of the current label state, over a period longer
  than the relay's own retry window, because the failure it looks for is exactly "the event was
  consumed and lost".
- The split note is an event-time record, kept because the level check cannot see a merged merge
  request at all.
- Automatic re-drive stays out of scope until a wake can be sent twice safely, which is a runtime
  capability this repository does not have.
