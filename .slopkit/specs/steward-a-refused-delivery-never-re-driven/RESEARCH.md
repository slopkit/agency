# Research: recovering refused webhook deliveries

Fetched 2026-12-18 for `SPEC.md` in this directory. Claims are quoted from the page that owns them.
Discovery came from Brave searches for GitLab webhook failed-delivery handling and for level-
triggered reconciliation; the local evidence is from this checkout and GitLab's hook API.

## GitLab, webhooks

<https://docs.gitlab.com/user/project/integrations/webhooks/>

> The Recent events section displays the requests that GitLab recorded for a webhook in the last
> two days.

> HTTP status code: Green for 200 - 299 codes Red for other codes internal error for failed
> deliveries

> GitLab automatically disables project or group webhooks that fail four consecutive times. To
> view auto-disabled webhooks: ... Temporarily disabled if they fail four consecutive times ...
> Disabled if they fail 40 consecutive times.

> Temporarily disabled webhooks are initially disabled for one minute, with the duration extending
> on subsequent failures up to 24 hours. After this period has elapsed, these webhooks are
> automatically re-enabled.

> To send the request again with the same data and the same Idempotency-Key header, select Resend
> Request. If the webhook URL has changed, you cannot resend the request. You can also resend the
> request programmatically through the project webhooks API.

Read against this project: a run of failed deliveries is not just individual lost events; it also
risks the hook being disabled, which would stop every event for that project until it re-enables.
Nothing in the fleet reads the hook's `alert_status` today. The report reads failed events for
twenty-four hours, well inside GitLab's retention, and sees the full `request_data` that a resend
would reuse.

## GitLab, project webhooks API

<https://docs.gitlab.com/api/project_webhooks/>

> `status` ... Response status code of the events, for example: `200` or `500`. You can search by
> status category: `successful` (200-299), `client_failure` (400-499), and `server_failure`
> (500-599).

> In each event, `request_data` is the request body sent to the webhook.

> Resend a project webhook event ... Resend a specific project webhook event from the past seven
> days. GitLab resends the event with its logged `request_data`. GitLab replaces any value that is
> only an email address with `[REDACTED]`, so the resent body can differ from the original. You
> can't resend an event whose request body was not logged. For these events, `request_data` is
> `{"oversize": true}` or `{"non_object": true}`, or `request_data` is `{}` and `response_status`
> is `internal error`. This endpoint has a rate limit of five requests per minute for each
> authenticated user for a given project. All webhooks in the same project share the limit.

Read against this project: GitLab keeps the event id, response status, trigger and request body,
and offers an official resend. The rate limit forces a bound (three per run is under one project's
five-a-minute budget). The resend's limitation is that it replays the logged body with its old
labels; the relay's guard on current state lives only in the re-drive route, not in a raw replay.

## Local evidence: why a re-drive, not a resend

- [report-webhook-deliveries.ts](../../../scripts/report-webhook-deliveries.ts) fetches failed
  events for every relay hook, keeps `created_at`, `trigger`, `response_status` and `request_data`,
  and `summarizeHook` reduces them to counts, statuses, kinds and at most eight merge-request
  numbers. It never reads the label change or calls anything to act.
- [gitlab-payload.ts](../../../src/relay/gitlab-payload.ts) already exports the pure
  `hasKitOrStatusLabelChange` and `labelDelta` readers the relay uses to decide whether an update
  carries a `kit::*`/`status::*` edge.
- [redrive.ts](../../../relay/redrive.ts) accepts only `{projectId, mrIid, role}`, re-reads the
  merge request, labels, history and session, refuses a closed/merged, person-held, role-mismatched
  or live-session case, and answers before dispatching. It writes no label and merges nothing.
- [dispatch.ts](../../../relay/dispatch.ts) has the raw-delivery hazard: a trigger that answers 409
  for an existing session name deletes that session and retries once, so a replayed event that
  races a live session can discard its transcript. The re-drive route's live-session check is the
  guard that avoids it.
- [stall-redrive.ts](../../../src/integration/stall-redrive.ts) already contains
  `requestRedrive` and the endpoint derivation from `KIT_WEBHOOK_URL` that the report can reuse.
- [unstarted-lanes.ts](../../../src/integration/unstarted-lanes.ts) already has the report-note
  test (`roleDidWorkSince`) the nightly stall report uses to decide a role already ran.

## Kubernetes, controllers

<https://kubernetes.io/docs/concepts/architecture/controller/>

> In Kubernetes, controllers are control loops that watch the state of your cluster, then make or
> request changes where needed. Each controller tries to move the current cluster state closer to
> the desired state.

> In robotics and automation, a control loop is a non-terminating loop that regulates the state of
> a system.

Read against this project: the safe recovery is a level read of the merge request's current
labels and session state, not replaying an old event body. The nightly cadence is the cost: a
refused edge is recovered the next run, which is the same cadence as the existing nightly re-drive.

## Anthropic, building effective agents

<https://www.anthropic.com/research/building-effective-agents>

> During execution, it's crucial for the agents to gain "ground truth" from the environment at each
> step (such as tool call results or code execution) to assess their progress.

> When building applications with LLMs, we recommend finding the simplest solution possible, and
> only increasing complexity when needed.

Read against this project: GitLab's failed-delivery log is the environment's ground truth about
which events were lost; the simplest action is the existing guarded re-drive route, not a new
replay endpoint or a second dispatcher.

## What this does not settle

- Whether the relay's 50m CPU / 128Mi memory, single replica, is what stalled on 17 December. No
  pod metrics or events were read; the fix here recovers a refused edge regardless of cause.
- Whether a merge, close, push, pipeline or note refusal can be made safe to replay. Merge split
  bypasses preflight and push sync writes the pushed ref's tree; those need their own guards.
