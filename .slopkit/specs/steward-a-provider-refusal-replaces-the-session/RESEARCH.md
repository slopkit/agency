# Research notes, 2026-12-26

Sources read directly (primary docs) and what they support in the spec.

## DeepSeek API error codes

URL: https://api-docs.deepseek.com/quick_start/error_codes/

Fetched text, 2026-12-26:

- `402 - Insufficient Balance`: **Cause**: You have run out of balance. **Solution**: Please check
  your account's balance, and go to the Top up page to add funds.
- `429 - Rate Limit Reached`: Cause: You are sending requests too quickly, or have exceeded a
  concurrency or QPS limit. Solution: Please pace your requests reasonably.
- `500 - Server Error`: Cause: Our server encounters an issue. Solution: Please retry your
  request after a brief wait and contact us if the issue persists.
- `503 - Server Overloaded`: Cause: The server is overloaded due to high traffic. Solution:
  Please retry your request after a brief wait.

Use: 402 is a billing condition that a retry cannot cure; 500 and 503 are the retryable class. The
spec treats 402 as terminal and names it.

## Google SRE Book, Addressing Cascading Failures

URL: https://sre.google/sre-book/addressing-cascading-failures/

Fetched text:

- "Always use randomized exponential backoff when scheduling retries."
- "Limit retries per request. Don't retry a given request indefinitely."
- "Consider having a server-wide retry budget."
- "Use clear response codes and consider how different failure modes should be handled. For
  example, separate retriable and nonretriable error conditions. Don't retry permanent errors or
  malformed requests in a client, because neither will ever succeed."

Use: classify provider answers before retrying; a 402 is not retried, a session fault is replaced
at most once.

## Google SRE Book, Handling Overload

URL: https://sre.google/sre-book/handling-overload/

Search result text: a per-request retry budget of up to three attempts; if a request has already
failed three times, let the failure bubble up to the caller.

Use: the relay keeps one retry and one replacement, then reports. It does not loop.

## Google Cloud Monitoring, Create metric-absence alerting policies

URL: https://docs.cloud.google.com/monitoring/alerts/metric-absence

Search result text: metric-absence alerting policies "send notifications when a monitored time
series has no data for a period of time that you specify."

Use: a daily role that reports `verdict=accepted` but produces no tool call needs an alert on the
absence of work, not only on a failed job. The spec turns the missing work into the job's own
failure and names the provider answer.

## Local evidence read

- Pipeline `22709` (`schedule`, 2026-12-26T02:04:19Z), jobs `119307` `cleanup-projects` success
  (`archived=5 failed=0`, `deleted=5 failed=0`) and `119308` `stalled-merges` failed
  (`read=2 approved=2 pages=2 merged-since=16 closed-since=0 lanes=5 lane-findings=0
  lane-unjudged=0`, then `redrive !383 ... refused: HTTP 502`, then `The operation was aborted
  due to timeout` at 02:09:03Z). Issue #6 was updated at 02:08:37Z before the failure.
- Pipeline `22797` (`push`, 2026-12-26T08:05:41Z on `main`): `test-integration-main` success
  (1791s), `deploy` success, `publish-agents` success, `steward-review` and `steward-page`
  running while this review was prepared.
- `113470`, `115724`, `116130`, `116499` `steward-review` traces: `create ... verdict=accepted`,
  then `watch prompt=refused session=idle ... FlueError: dispatch(...) failed: 402: {"message":
  "Insufficient Balance ...","type":"insufficient_balance_error",...}`.
- `113471`, `114763`, `116131` `steward-page` traces: `MISSING roles/steward/daily/<date>.md ...
  after 120 attempt(s)` in 1830 to 2143 seconds. `116500` terminated at attempt 71.
- Session aggregates for `kit-cron-steward-2026-12-22/23/24/25` show 0 tool calls; 12-21 shows 86.
- Guardian and janitor cron sessions on 12-22, 12-24 and 12-25 show 0 tool calls; the jobs
  `113489`, `113552`, `116208`, `116233`, `116516`, `116525` succeeded with `verdict=accepted`.
- `!395` notes at 02:01:33Z (reviewer) and 08:06:29Z (tester), `!397` notes at 08:51:53Z and
  08:55:46Z (developer), `!396` note at 23:47:30Z on 12-25 (developer): dispatch failure notes
  carrying `Provider is not configured: deepseek` or `session ... has no filesystem`.
- `!395` note by `wsosnowski` at 08:00:09Z: the old reviewer session could not start with
  `Provider is not configured: deepseek` and was replaced; the reviewer posted at 08:02:12Z.
- Open `kit::*` merge requests: `!399` (`kit::refactor`, `status::documented`, mergeable,
  pipeline `22775` success), `!397` (`kit::task`, `status::changes-requested`, conflict), `!396`
  (`kit::task`, `status::ready`, draft status), `!395` (`kit::task`, `status::approved`, conflict,
  pipeline `22690` success).