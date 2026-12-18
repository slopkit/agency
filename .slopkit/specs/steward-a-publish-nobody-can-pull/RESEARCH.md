# Research: the fleet's inventory, and the line that cannot name a red

Read for the 2026-12-06 steward spec (`steward-a-publish-nobody-can-pull`), rewritten by the scaffolder
on 2026-12-12 after main fixed the card address. Claims are quoted from job traces, from the registry,
or from the code that makes the decision. Commands ran from the runner on 2026-12-12 between 02:06Z and
06:30Z.

## The address main already fixed

`scripts/assert-publish-freshness.ts` on `main` builds one card address for every kind:

```ts
export function cardUrl(
  host: string,
  kind: "agents" | "layers",
  name: string,
  tag: string,
): string {
  const image = kind === "agents" ? `agency-${name}` : name;
  return `https://${host}/${kind}/${image}/tags/${tag}`;
}
```

Its comment records the history: "Both kinds keep a tag card at `name/tags/tag`, which is where the CLI
has written cards since slopkit/rig 0.5.1 … the `name@tag` cards it did find are the 0.4.x writes,
frozen at 2026-11-29".

Two commits made that change: `514a07d` (layers, 2026-12-06) and `a417e1e` (agents, 2026-12-09). The
second one names the failure it repaired: "job 100799 published all 22 tags and still reported
`freshness: 0/22` (every `latest` STALE, every commit tag ABSENT)".

The legacy cards still answer. Their JSON is the frozen one:

```text
agents/agency-steward@latest/card.json          image=.../agents/agency-steward@latest
                                                compose has no slopkit-feedback
agents/agency-steward/tags/latest/card.json     image=.../agents/agency-steward/tags/latest
                                                compose includes slopkit-feedback
```

`slopkit-feedback` arrived in `main` on 2026-12-11, so a card without it cannot be current. The
`@latest` route is a 0.4.x leftover; nothing in this repo should read it.

## A green read, then the 5 December state

Job `101484` (pipeline `20103`, 2026-12-11) published every role and read the `/tags/` cards:

```text
2026-12-11T08:58:05.288961Z 01O read developer@latest status=200 verdict=moved last-modified=Fri, 11 Dec 2026 08:40:55 GMT
2026-12-11T08:58:05.752263Z 01O read steward@latest status=200 verdict=moved last-modified=Fri, 11 Dec 2026 08:55:49 GMT
2026-12-11T08:58:05.837419Z 01O publish freshness: 22/22 tag(s) satisfied since 2026-12-11T08:24:37.000Z
2026-12-11T08:58:05.864018Z 01O publish-agents summary: roles=11 failed_calls=0 attempted=22 skipped=0 layers_reused=15 layers_not_reused=1 freshness=ok
```

At 02:06Z to 02:12Z on 2026-12-12 the same eleven `/tags/latest` routes answered:

| role | `/tags/latest` |
|---|---|
| developer | 404 |
| documenter | 2026-12-05 08:50:27 |
| guardian | 2026-12-05 08:56:45 |
| indexer | 2026-12-05 08:58:50 |
| janitor | 404 |
| operator | 404 |
| planner | 404 |
| reviewer | 404 |
| scaffolder | 2026-12-05 09:07:05 |
| steward | 2026-12-05 09:08:18 |
| tester | 2026-12-05 09:09:47 |

Read with `curl -s -o /dev/null -w '%{http_code}' -I` and `curl -sI | grep -i last-modified` against
`https://repo.slopkit.dev/agents/agency-<role>/tags/latest`.

The six timestamps are the writes of job `98145` on 5 December, and the five 404s are the five roles
whose `latest` call failed in that run (see below). So the route answered the state of the 5 December
catalog, eleven hours after a green run had read the 11 December state, and about seven hours before the
04:59 publish rewrote all eleven at 05:03 to 05:27. The read carries no cache header of its own; a fresh
read at 06:19 answered the 12 December values, with and without a cache-busting query.

## A publish reads only what it wrote

Job `98688` (pipeline `19611`, 2026-12-05 20:18Z) published one layer and read one layer:

```text
2026-12-05T20:27:27.962962Z 01O publish freshness host=repo.slopkit.dev started=2026-12-05T20:18:19.000Z targets=layer:chromium tags=latest,5d4eb1b9
2026-12-05T20:27:28.210749Z 01O publish-agents summary: layers=1 failed_calls=0 attempted=2 skipped=0 layers_reused=0 layers_not_reused=0 freshness=red
```

A chromium run never reads a role tag. `publish-agents` was skipped from that pipeline because the
layer job failed, so the only job that would have read the roles did not run:

```text
98688 publish-chromium failed script_failure
98687 publish-agents skipped
```

Nothing in a layer-only pipeline looks at `agents/agency-<role>/tags/latest`. The 12 December 02:03
schedule (`default-branch`) is the one job that runs every day whatever the push gate says, and its line
carries no fleet fact.

## The red line that cannot count

`default-branch` job `98904` printed:

```text
2026-12-06T02:03:35.035057Z 01O default-branch: sha=5d4eb1b9 head=19611 failed | last-red=19611 publish-chromium (no count: no error summary in the trace) 5h34m ago
```

Job `98688`'s trace holds exactly one line the reader should count, plus the runner's closing line:

```text
ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag
ERROR: Job failed: exit status 1
```

The pattern on `main`:

```ts
const ERROR_LINE = /^\s*(?:×|error TS\d{4}:|\w*Error:)/;
const RUNNER_EPILOGUE = /^\s*ERROR: Job failed/;
```

`ERROR:` is not `error TS…`, and `\w*Error:` needs the mixed-case `Error:`, so the first line matches
nothing. A publish failure prints its own lines in the same shape (`ERROR: publish failed for
repo.slopkit.dev/agents/agency-developer:latest`), so a failed publish is reported as a trace with no
error summary. The existing test at `scripts/report-default-branch.test.ts` pins the epilogue exclusion.

## Why the 5 December state is the one that comes back

Job `98145` (2026-12-05 08:37Z) wrote six `latest` tags and failed sixteen publish calls:

```text
2026-12-05T08:48:42.899150Z 01O error: layer 'base' source directory is missing; cannot publish a flake archive
2026-12-05T08:47:25.708425Z 01O error: layer 'osmani-security' file 'references/security-checklist.md' source is missing
2026-12-05T09:08:18.695139Z 01O rig: writing card :latest
2026-12-05T09:10:28.986944Z 01O publish freshness: 0/22 tag(s) satisfied since 2026-12-05T08:37:22.000Z
2026-12-05T09:10:29.013964Z 01O publish-agents summary: roles=11 failed_calls=16 attempted=22 skipped=0 layers_reused=2 layers_not_reused=0 freshness=red
```

`grep -c` over the fetched trace: 11 `layer 'base' source directory is missing` lines and 5
`osmani-security` lines; sixteen failed calls is eleven commit tags plus five `latest` calls. The five
roles whose `latest` failed are exactly the five that answered 404 on 12 December.

The trace also shows what the old read-back saw at 09:10 on 5 December, when it read the legacy cards:

```text
2026-12-05T09:10:28.887624Z 01O read steward@latest status=200 verdict=stale last-modified=Sun, 29 Nov 2026 21:18:10 GMT
2026-12-05T09:10:28.919046Z 01O read steward@292be79e status=404 verdict=absent
```

Both lines are the wrong address. At the `/tags/` route the six writes were there.

## What the code does today

- `checkPublishFreshness` reads one card per tag of the run's own targets, classifies it against the run
  start, prints a probe line and a red line, and the script exits 1 on a failure. There is no fleet read
  and no repair.
- `report-default-branch.ts` reads GitLab only. It has one fetch seam and a fixture-driven test file.
- The registry read needs no credential: every `curl` above ran without a token.
