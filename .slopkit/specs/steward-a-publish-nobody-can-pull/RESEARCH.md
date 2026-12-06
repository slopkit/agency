# Research: two records for one tag

Read for the 2026-12-06 steward spec (`steward-a-publish-nobody-can-pull`), re-read by the scaffolder
the same morning. Claims are quoted from the registry, from the job traces that own them, or from the
code that makes the decision. Commands were run from the runner on 2026-12-06 between 02:10Z and
02:30Z.

## Two addresses for the same tag

The publisher's own success line names one address:

```text
2026-12-05T09:08:18.800851Z 01O published https://repo.slopkit.dev/agents/agency-steward/tags/latest storePath=/nix/store/p6dhbibc0nppapbqmj58n1g467fg3amq-kit-agent-agency-steward-root cache=https://repo.slopkit.dev/cache uploaded=4 layers=(none new)
```

The address `rig pull` prints names another:

```text
Pull and run
rig pull https://repo.slopkit.dev/agents/agency-steward@latest
Create a session
rig session create --agent agency-steward --workdir-host "$PWD"
```

That is the card page for `agents/agency-steward@latest`. The tag page for
`agents/agency-steward/tags/latest` offers a different verb and a different address:

```text
Run it here
rig run https://repo.slopkit.dev/agents/agency-steward/tags/latest
```

`relay/dispatch.ts` creates every session with `agencyImageRef`, `<host>/agency-<role>:latest`
(`host` defaults to `repo.slopkit.dev`), so the fleet asks for a form the registry resolves to one of
these two. `scripts/ci-publish-agents.sh` writes `<host>/agents/agency-<role>:<tag>`; the check reads
the card, `<host>/agents/agency-<role>@<tag>` (`cardUrl` in `scripts/assert-publish-freshness.ts`).
The check's header comment records the 2026-12-03 probe that made the card the only readable form: "it
answers `name@tag` and 404s `name/tags/tag`". The tag route answers today.

## What the two records held

Read with `curl -s -o /dev/null -w '%{http_code}' -I` and `curl -sI | grep -i last-modified` against
`https://repo.slopkit.dev/agents/agency-<role>/tags/latest` and
`https://repo.slopkit.dev/agents/agency-<role>@latest`, at 02:06Z to 02:12Z:

| role | `/tags/latest` | card `@latest` |
|---|---|---|
| developer | 404 | 2026-11-29 21:06:32 |
| documenter | 2026-12-05 08:50:27 | 2026-11-29 21:08:38 |
| guardian | 2026-12-05 08:56:45 | 2026-11-29 21:09:36 |
| indexer | 2026-12-05 08:58:50 | 2026-11-29 21:10:32 |
| janitor | 404 | 2026-11-29 21:11:34 |
| operator | 404 | 2026-11-29 21:13:54 |
| planner | 404 | 2026-11-29 21:15:13 |
| reviewer | 404 | 2026-11-29 21:16:17 |
| scaffolder | 2026-12-05 09:07:05 | 2026-11-29 21:17:19 |
| steward | 2026-12-05 09:08:18 | 2026-11-29 21:18:10 |
| tester | 2026-12-05 09:09:47 | 2026-11-29 21:19:16 |

Six tags at 5 December, eleven cards at 29 November, five tags gone. The card page's "Published
versions" table agreed with the card: `latest this 2026-11-29`. The tag page's table agreed with the
tag: `latest this 2026-12-05` first, `a1fe4cce 2026-11-29` second, then the older ones.

The layer pair is the same split, with the layer's commit tag:

```text
layers/chromium/tags/5d4eb1b9  200  Sat, 05 Dec 2026 20:27:26 GMT
layers/chromium@5d4eb1b9       404
```

The publish wrote the tag at `20:27:26.123Z` and the card never appeared. Six hours later it is still
absent, so this is not a settle window that ran out.

A commit tag the fleet still has shows the asymmetry in the other direction:

```text
agents/agency-steward@a1fe4cce       200  Sun, 29 Nov 2026 21:18:33 GMT
agents/agency-steward/tags/a1fe4cce  404
```

So neither address is a superset of the other, and reading one cannot answer "what will the fleet pull".

## The run that wrote the six tags (job 98145)

The publish loop named the ref it wrote, one line per call, then read the card back:

```text
2026-12-05T09:08:18.695139Z 01O rig: writing card :latest
2026-12-05T09:10:28.887624Z 01O read steward@latest status=200 verdict=stale last-modified=Sun, 29 Nov 2026 21:18:10 GMT
2026-12-05T09:10:28.919046Z 01O read steward@292be79e status=404 verdict=absent
2026-12-05T09:10:28.986944Z 01O publish freshness: 0/22 tag(s) satisfied since 2026-12-05T08:37:22.000Z
2026-12-05T09:10:29.013964Z 01O publish-agents summary: roles=11 failed_calls=16 attempted=22 skipped=0 layers_reused=2 layers_not_reused=0 freshness=red
```

The card was written at 09:08:18 and the read at 09:10:28 answered 29 November. The tag record for the
same ref answers 5 December.

The sixteen failed calls are two upstream archive errors:

```text
2026-12-05T08:48:42.899150Z 01O error: layer 'base' source directory is missing; cannot publish a flake archive
2026-12-05T08:47:25.708425Z 01O error: layer 'osmani-security' file 'references/security-checklist.md' source is missing
```

`grep -c` over the fetched trace: 11 `layer 'base' source directory is missing` lines and 5
`osmani-security` lines. The five roles with no tag record are the ones whose `latest` calls failed.

## The next evening (pipeline 19611)

Job `98688` published one layer:

```text
2026-12-05T20:27:26.123951Z 01O rig: layer chromium: writing card :5d4eb1b9
2026-12-05T20:27:26.200484Z 01O rig: writing catalog
2026-12-05T20:27:26.249475Z 01O published https://repo.slopkit.dev/layers/chromium/tags/5d4eb1b9 storePath=/nix/store/3y7za2rj9i806zpwzdsq99863mf23qfp-kit-layer-chromium-root cache=https://repo.slopkit.dev/cache uploaded=0 layers=chromium
2026-12-05T20:27:28.189562Z 01O read chromium@5d4eb1b9 status=404 verdict=absent
2026-12-05T20:27:28.189764Z 01E ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag
2026-12-05T20:27:28.210749Z 01O publish-agents summary: layers=1 failed_calls=0 attempted=2 skipped=0 layers_reused=0 layers_not_reused=0 freshness=red
```

The pipeline's jobs, from the API:

```text
98688 publish-chromium failed script_failure
98687 publish-agents skipped
```

So one card read that disagreed with the tag cost the fleet that night's role publish. The tag it wrote
is still served.

## The reader that cannot name the error

`default-branch` job `98904` printed:

```text
2026-12-06T02:03:35.035057Z 01O default-branch: sha=5d4eb1b9 head=19611 failed | last-red=19611 publish-chromium (no count: no error summary in the trace) 5h34m ago
```

Job `98688`'s trace holds exactly one line the reader should count and the runner's closing line:

```text
ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag
ERROR: Job failed: exit status 1
```

The pattern in `scripts/report-default-branch.ts`:

```ts
const ERROR_LINE = /^\s*(?:×|error TS\d{4}:|\w*Error:)/;
const RUNNER_EPILOGUE = /^\s*ERROR: Job failed/;
```

`ERROR:` is not `error TS…`, and `\w*Error:` needs the mixed-case `Error:`, so the first line matches
nothing. The test at `scripts/report-default-branch.test.ts` already pins the epilogue exclusion.

## What the check does today

`checkPublishFreshness` reads one URL per tag (`readTag`), classifies it with `classifyTagAnswer`, prints
`probeLine`, and prints `failureLine` for a verdict that is not `moved`, `already-published` or
`unchanged`. There is one read per tag and no second address, no inventory, and no re-read.

`docs/maintenance-checks.md` § "A publish that outlives its budget" already treats a stale card as the
image-age signal (`read developer@latest status=200 verdict=stale`), so the card is the documented
authority. It is not the record the publish reports, which is the gap this spec closes by reading both.
