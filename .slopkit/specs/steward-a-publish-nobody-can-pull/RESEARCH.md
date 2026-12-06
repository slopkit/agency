# Research: reading a write back, and naming a red

Steward review, 2026-12-06. Collected for
[SPEC.md](SPEC.md). Two questions: what does a published standard say about reading your own write
back through a cache, and what does a mature control plane say about proving a fleet's state and
naming a failure? Every claim below is quoted from the document that owns it, then the local
measurement that motivated it.

Subagents are not available in this session, so the reading was done inline with `web_search` to find
sources and `curl` against the primary documents.

## 1. A write does not invalidate every cache in the path (RFC 9111)

`https://www.rfc-editor.org/rfc/rfc9111.txt`, §4.4 *Invalidating Stored Responses*:

> A cache MUST invalidate the target URI when it receives a non-error status code in response to an
> unsafe request method …

and, in the same section, the limit that matters here:

> Note that this does not guarantee that all appropriate responses are invalidated globally; a
> state-changing request would only invalidate responses in the caches it travels through.

§4.4 also defines what invalidation buys you at best: the entry is removed or "marked as 'invalid' and
in need of a mandatory validation before they can be sent in response to a subsequent request". An
intermediary that was not on the write path keeps serving what it stored, so a read issued
immediately after a successful write can legitimately return the pre-write answer. The RFC answers
"may this 404 be stale?" with **yes**; it does not decide how long to wait, which is the caller's
policy.

Applied: the registry read-back is a read through an unknown number of intermediaries, and the publish
that just succeeded is the only writer it can vouch for.

## 2. Eventual consistency blurs the status code, so bound the retries (AWS Builders' Library)

`https://aws.amazon.com/builders-library/timeouts-retries-and-backoff-with-jitter/`, Marc Brooker,
"Deciding when to retry":

> HTTP provides a clear distinction between client and server errors. It indicates that client errors
> should not be retried with the same request because they aren't going to succeed later, while server
> errors may succeed on subsequent tries. Unfortunately, eventual consistency in systems
> significantly blurs this line. A client error one moment may change into a success the next moment
> as state propagates.

Same article, on the shape of the retry:

> The most common pattern is an exponential backoff, where the wait time is increased exponentially
> after every attempt … implementations typically cap their backoff to a maximum value … our solution
> is to limit the number of times that the client retries, and handle the resulting failure earlier in
> the service-oriented architecture.

and on stopping:

> We avoid this amplification by retrying only when we observe that the dependency is healthy. We stop
> retrying when the retries are not helping to improve availability.

So the industry answer to "404 immediately after a write" is not "believe it" and not "retry
forever": it is a capped, bounded retry whose final answer is reported with the count and the window
it took. That is exactly the `--settle-s` decision in the spec.

## 3. A status must record the state it observed (Kubernetes API conventions)

`https://github.com/kubernetes/community/blob/master/contributors/devel/sig-architecture/api-conventions.md`,
"Typical Status Properties":

> observedGeneration represents the .metadata.generation that the condition was set based upon. For
> instance, if .metadata.generation is currently 12, but the .status.conditions[x].observedGeneration
> is 9, the condition is out of date with respect to the current state of the instance.

> Some resources report the `observedGeneration`, which is the `generation` most recently observed by
> the component responsible for acting upon changes to the desired state of the resource. This can be
> used, for instance, to ensure that the reported status reflects the most recent desired status.

The generalization: a component that asserts "this is absent" should be able to say which write it
observed, and a reader should be able to tell that the assertion is behind the write. The publish
check's `absent` has no such field today — it means "the registry did not answer for this tag at one
instant", and the print is read as "the tag does not exist".

## 4. Inventory is a query, not an inference (OCI Distribution Spec)

`https://github.com/opencontainers/distribution-spec/blob/main/spec.md`, "Listing Tags":

> To fetch the list of tags, perform a `GET` request to a path in the following format:
> `/v2/<name>/tags/list` … Assuming a repository is found, this request MUST return a `200 OK`
> response code. The list of tags MAY be empty if there are no tags on the repository.

The registry we publish to is not the OCI conformance suite, but the lesson holds and is cheap: ask the
registry what tags it holds instead of inferring the fleet's inventory from the tags this run happened
to write. The spec's `latest 11/11` line is that query over the eleven roles the fleet pulls.

## 5. A page should say what is broken, not only that something is (Google SRE Book)

`https://sre.google/sre-book/monitoring-distributed-systems/`, "Symptoms Versus Causes":

> Your monitoring system should address two questions: what's broken, and why? The "what's broken"
> indicates the symptom; the "why" indicates a (possibly intermediate) cause.

and, on keeping the human-facing signal simple:

> Similarly, to keep noise low and signal high, the elements of your monitoring system that direct to
> a pager need to be very simple and robust. Rules that generate alerts for humans should be simple to
> understand and represent a clear failure.

`last-red=19611 publish-chromium (no count: no error summary in the trace)` names a job and explicitly
declines to say why. The trace had the why.

## Local measurements

All reads taken from the agentix runner on 2026-12-06 between 02:06Z and 02:09Z.

### The tags the fleet pulls

```text
$ for r in developer documenter … tester; do curl -sI \
    "https://repo.slopkit.dev/agents/agency-$r/tags/latest"; done
developer    404
documenter   200 last-modified: Sat, 05 Dec 2026 08:50:27 GMT
guardian     200 last-modified: Sat, 05 Dec 2026 08:56:45 GMT
indexer      200 last-modified: Sat, 05 Dec 2026 08:58:50 GMT
janitor      404
operator     404
planner      404
reviewer     404
scaffolder   200 last-modified: Sat, 05 Dec 2026 09:07:05 GMT
steward      200 last-modified: Sat, 05 Dec 2026 09:08:18 GMT
tester       200 last-modified: Sat, 05 Dec 2026 09:09:47 GMT
```

The catalog index (`https://repo.slopkit.dev/`) links `agents/agency-developer/tags/a1fe4cce` — and
the same for janitor, operator, planner, reviewer — where it links `tags/latest` for the other six.

### The write that landed before the read that missed it

Job `98688`, pipeline `19611`, 2026-12-05:

```text
20:27:26.123Z rig: layer chromium: writing card :5d4eb1b9
20:27:26.249Z published …/layers/chromium/tags/5d4eb1b9 … uploaded=0 layers=chromium
20:27:28.189Z read chromium@5d4eb1b9 status=404 verdict=absent
20:27:28.189Z ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag
20:27:28.210Z publish-agents summary: … freshness=red
```

The same URL on 2026-12-06:

```text
$ curl -sI https://repo.slopkit.dev/layers/chromium/tags/5d4eb1b9
HTTP/2 200
last-modified: Sat, 05 Dec 2026 20:27:26 GMT
```

Two seconds of separation between the card write and the 404; the same tag serving the card's own
timestamp five hours later.

### The write that was still invisible two minutes later

Job `98145`, pipeline `19528`, 2026-12-05:

```text
09:08:18Z  agency-steward :latest written (that timestamp is what the tag serves today)
09:10:28Z  read steward@latest status=200 verdict=stale last-modified=Sun, 29 Nov 2026 21:18:10 GMT
09:10:29Z  publish-agents summary: roles=11 failed_calls=16 attempted=22 … freshness=red
```

So the lag is not one metric with one value: two seconds was not enough for the chromium card, and two
minutes was not enough for `steward:latest`. That is why the spec's window is 300 s and not "one more
try".

### The failures behind the five missing tags

Same job, the publish calls themselves:

```text
error: layer 'osmani-security' file 'references/security-checklist.md' source is missing
ERROR: publish failed for repo.slopkit.dev/agents/agency-developer:latest
error: layer 'base' source directory is missing; cannot publish a flake archive
ERROR: publish failed for repo.slopkit.dev/agents/agency-developer:292be79e
```

The first failed `:latest` for developer, janitor, operator, planner and reviewer — the five that serve
no `latest` now. The second failed the commit tag for all eleven. Both originate in `rig publish`; the
spec keeps them out of scope and only makes their effect visible.

### The error line the reader does not count

Job `98688`'s trace, fetched and matched against the reader's pattern
(`/^\s*(?:×|error TS\d{4}:|\w*Error:)/`, epilogue `ERROR: Job failed` excluded):

```text
lines 76
ERROR:-style 1
current ERROR_LINE 0
sample "ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag"
```

One failure line, zero matches, hence `(no count: no error summary in the trace)`.

## What this changes about the proposal

The first draft of the spec was "retry the read-back". The sources and the measurements moved it:
a retry alone would not have caught that five roles lost their `latest`, and it would have kept the
reader's silence. The settled shape — bounded settle window, inventory assertion after every publish,
and an error pattern that matches the line the publisher writes — is one correction applied where a
single call was treated as proof of a finished effect.
