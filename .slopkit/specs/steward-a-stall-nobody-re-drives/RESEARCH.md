# Research: re-driving a stall from a level read

Fetched 2026-11-24 for `SPEC.md` in this directory. Claims are quoted from the page that owns them.
Discovery came from a Brave search for level-triggered reconciliation and for dead-letter handling;
no claim below rests on a search snippet.

## Kubernetes, controllers

<https://kubernetes.io/docs/concepts/architecture/controller/>

> In robotics and automation, a control loop is a non-terminating loop that regulates the state of
> a system.

> When you set the temperature, that's telling the thermostat about your desired state. The actual
> room temperature is the current state. The thermostat acts to bring the current state closer to
> the desired state, by turning equipment on or off.

> In Kubernetes, controllers are control loops that watch the state of your cluster, then make or
> request changes where needed.

Read against this project: the nightly report is the level read, and its findings are the gap
between current and desired state. What it lacks is the second half of the loop, the action. The
part that does not transfer is the cadence. A Kubernetes controller's loop does not terminate, so it
can hold attempts in memory and try again seconds later. A daily job cannot. Attempt state has to
survive in something a reader can also see, which is why the spec counts attempts from the ledger
notes rather than from a process variable or a new store.

## Google Cloud Pub/Sub, dead-letter topics

<https://docs.cloud.google.com/pubsub/docs/dead-letter-topics>

> To manage undeliverable messages that subscribers can't acknowledge, ... After an approximately
> configured number of delivery attempts, Pub/Sub can forward the undeliverable message to a
> dead-letter topic.

> In the Maximum delivery attempts field, specify an integer between 5 and 100.

> Pub/Sub forwards undeliverable messages on a best-effort basis.

Read against this project: delivery is at-least-once, the attempt count is explicit and bounded, and
the message leaves the retry path once the bound is reached so a person can look at it. That is the
shape of the escalation decision here: a second night in which the re-drive changed nothing stops
the retries and names a person. The bound is deliberately far below 5, because each attempt is a
full agent session on a shared branch, not a message handler call.

## GitLab CI/CD YAML reference, `retry`

<https://docs.gitlab.com/ci/yaml/#retrywhen>

> `retry:max` is the maximum number of retries, like `retry`, and can be `0`, `1`, or `2`.

> If not defined, defaults to 0 and jobs do not retry.

Read against this project: this repository's own pipeline treats retries as something declared and
capped, never as a default. The nightly re-drive should be the same kind of object. It runs only for
a finding the report produced, only once per merge request per night, and never for a merge request
a person holds.

## What this does not settle

- Duplicate work. A re-drive is a second attempt at work that may already be finished on the branch.
  The sources above assume an idempotent handler. Here the guard is the session state read: a role
  whose session is `running` or `creating` is skipped, and the prompt carries the notes and commits
  so the role can see what it already pushed. That guard is a decision, not something a source
  proves.
- Whether one night is the right interval. A controller retries in seconds, Pub/Sub in a
  redelivery window. A day matches the report's own cadence and the cost of a wake, and the second
  night is the point where a person is cheaper than a third attempt.