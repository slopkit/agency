---
title: A publish nobody can pull, and a red nobody can name
kind: spec
mr_iid: 282
---
# A publish nobody can pull, and a red nobody can name

Steward review, 2026-12-06 (pipeline `19645`, scheduled 02:03:12Z, sha `5d4eb1b9`), with the registry
read again by the scaffolder the same morning. Every number, command and trace line quoted here is in
[RESEARCH.md](RESEARCH.md).

## Problem Statement

A publish leaves two records on `repo.slopkit.dev` for the same tag: the tag address in its own success
line, and the pull card. They no longer agree, and no job reads both.

Today `agents/agency-steward/tags/latest` answers 200 with `Last-Modified: Sat, 05 Dec 2026 09:08:18`,
which matches the publish that wrote it. `agents/agency-steward@latest`, the address the card page prints
for `rig pull`, answers 200 with `2026-11-29T21:18:10`. The layer publish from
pipeline `19611` wrote `layers/chromium/tags/5d4eb1b9` at `20:27:26` on 5 December; `layers/chromium@5d4eb1b9`
answers 404.

The eleven `latest` records, read between 02:06Z and 02:27Z:

| role | `/tags/latest` | card `@latest` |
|---|---|---|
| developer | **404** | 2026-11-29 21:06:32 |
| documenter | 2026-12-05 08:50:27 | 2026-11-29 21:08:38 |
| guardian | 2026-12-05 08:56:45 | 2026-11-29 21:09:36 |
| indexer | 2026-12-05 08:58:50 | 2026-11-29 21:10:32 |
| janitor | **404** | 2026-11-29 21:11:34 |
| operator | **404** | 2026-11-29 21:13:54 |
| planner | **404** | 2026-11-29 21:15:13 |
| reviewer | **404** | 2026-11-29 21:16:17 |
| scaffolder | 2026-12-05 09:07:05 | 2026-11-29 21:17:19 |
| steward | 2026-12-05 09:08:18 | 2026-11-29 21:18:10 |
| tester | 2026-12-05 09:09:47 | 2026-11-29 21:19:16 |

Six tags moved on 5 December. Not one card did. Five tags have no record at all, and every card still
names 29 November, so the pull address offers an image a week older than the last publish.

The check that should have caught this reads only the card, and the publish reports only the tag, so
neither side is ever contradicted. Job `98145` (2026-12-05 08:37Z) is the run that wrote the six tags:

- The read-back called all eleven `latest` cards `stale` and all eleven commit tags `absent`, ending
  `0/22 tag(s) satisfied`, `failed_calls=16`, `freshness=red`. Six of those `stale` cards belong to tags
  the run had just written; five belong to tags whose publish call had failed, and the trace cannot tell
  the two apart.
- Sixteen publish calls failed upstream. The commit tag failed for every role with `layer 'base' source
  directory is missing; cannot publish a flake archive`. The `latest` call failed for developer,
  janitor, operator, planner and reviewer with `layer 'osmani-security' file
  'references/security-checklist.md' source is missing`. Those are the five roles whose tag record is
  now gone.

The next evening's publish went no further. Job `98688` (`19611`, 2026-12-05 20:18Z) published
`chromium:5d4eb1b9`: rig exited 0 with `failed_calls=0` and wrote the tag at `20:27:26.123Z`. The
read-back at `20:27:28.189Z` answered `status=404 verdict=absent`, because it read the card, and
`publish-agents` was skipped because the job it needs had failed. The tag is still there. The card is
still absent.

A verdict failure and a publish failure are different events, and the pipeline cannot tell them apart.

The last line a human reads about that red cannot say what happened either. `default-branch` job
`98904` printed:

```text
last-red=19611 publish-chromium (no count: no error summary in the trace) 5h34m ago
```

The trace holds `ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag`. The reader's error
pattern does not match a line that begins `ERROR:`, so it counted 1 such line and matched 0. This is
the second night in a row the line says the numbers are missing while they are present (steward review
2026-12-04, finding 2).

## Solution

A publish ends by proving what the fleet can pull. Each tag is read at both addresses, the publish's
and the fleet's, and a red line names which one did not move. Every publish prints the fleet's pull
cards, and a card the run itself wrote gets one re-publish and one re-read. A red default branch quotes
the error its trace carries.

## Delivery shape

- Size: medium
- Shape: single-task
- Rationale: one verdict over two existing records, one inventory read and one reader rule, each added
  where the pipeline already looks. No schema, no new job, no new secret.

## User Stories

1. As the steward reading a red default branch, I want each tag read at the address the publish reports
   and the address the fleet pulls, so a publish whose card did not move is named as that, not as a
   stale tag.
2. As an operator, I want every publish to print the fleet's pull cards and to put back a card the run
   itself wrote, so the age of the fleet's image is visible at the job that caused it.
3. As an agent woken on a red default branch, I want the line to quote the error its trace carries, so I
   know what to fix without opening the job.

## Implementation Decisions

**The verdict is about the pair.** Each tag is read twice: the card (`<host>/agents/agency-<role>@<tag>`)
and the tag record (`<host>/agents/agency-<role>/tags/<tag>`). `moved` still means the card names this
run. A fresh tag record with an old or missing card is `card-behind`, because the publish worked and
`rig pull` still hands out an older artifact. A stale card with no tag record is `tag-missing`, and the
line says what the fleet still pulls. A card and a tag that are both older than the run are `stale`;
neither present is `absent`; an unanswered read stays `unreadable`. The probe line prints both reads, so
the trace shows the disagreement even when the run is green.

**No settle window.** The evidence for one was a card read two seconds after a write of the other
record, and six days later that card still names 29 November. A re-read inside a window would print the
same verdict and cost the job minutes. The only re-read is the one after a repair. The existing
`--skew-s` tolerance does not change: it compares the run's start with a record's timestamp.

**Every publish prints the fleet's cards.** After the loop the run reads `latest` for all eleven roles
and prints one line: `latest 11/11` when every card names this run, or one line per role that does not
(`CARD-BEHIND steward:latest card=2026-11-29 tag=2026-12-05`). A card or tag behind this run for a
target the run published gets one re-publish of `latest` and one re-read; still behind is a red job
naming the role and the side that is behind. A card another target owns is named and never republished
from here: the chromium job runs first, the role publish is what owns a role card, and a failed
chromium job skips that publish through the pipeline's `needs` edge.

**The catalog is shared state.** A publish rewrites it, so the chromium layer job reads the fleet
inventory too, and the assertion is written once and used by both jobs.

**A verdict failure and a publish failure stay distinguishable.** The job's exit status keeps meaning
"this run's tags are not what the fleet pulls". The inventory line means "this role's card is not what
the fleet pulls". Neither may be the only signal.

**The two addresses are one tag in two forms.** The publisher reports
`<host>/agents/agency-<role>/tags/<tag>`; `rig pull` prints `<host>/agents/agency-<role>@<tag>`, which is
what the check reads. Neither may be rewritten into the other to make a verdict agree.

**The default-branch reader counts a bare `ERROR:` line.** The error pattern also matches `ERROR: …`,
with the runner's closing `ERROR: Job failed` still excluded. The trace excerpt in
[RESEARCH.md](RESEARCH.md) is the fixture shape.

## Testing Decisions

- Pair verdict: the freshness check already takes its fetch as an injected function, and the pair read is
  two calls through it. One test drives each verdict with a fabricated pair: both fresh (`moved`), tag
  fresh with an old card (`card-behind`), tag absent with an old card (`tag-missing`), both old
  (`stale`), neither present (`absent`), one read unanswered (`unreadable`). It asserts the verdict and
  the detail that names the side.
- Inventory: one test over a fake registry read and a fake publish call, at the seam where the run
  already asks one decision between publish calls. One role behind out of eleven must produce its named line, exactly one
  re-publish, and one re-read; a card owned by another target must be named and not republished; still
  behind after the repair must be the red.
- Reader: one test over a captured trace whose only failure is `ERROR: ABSENT …`, following the existing
  trace fixtures, plus the existing epilogue case to prove `ERROR: Job failed` is still excluded.

## Out of Scope

- Why the two records disagree. Whether the publish loses the card write, a reader serves a cached copy,
  or the catalog is rebuilt from one of them: this spec names the split and refuses to call it a
  finished publish. The write path belongs to `slopkit/rig`.
- rig's archive errors. `layer 'base' source directory is missing` and `osmani-security … source is
  missing` come from `rig publish` in `slopkit/rig`. This spec makes their result visible, not their
  cause fixed.
- Who is woken for a red default branch. That is `agency!236`, still open.
- The image tag scheme (commit tags beside `latest`), the pull policy, and which record a session should
  resolve. Changing any of them is a larger decision than the evidence here supports.
- Widening the merge or pipeline gates. No label, status, or merge rule changes.

## Further Notes

Rejected: trusting the tag record alone. It would turn this run green while the pull address still names
a week-old artifact, which is the failure this spec exists to catch.

Rejected: a settle window. The two-second card read was not a lag; the card never caught up, and the
same card is still six days behind. Reading the same record again cannot fix a check that reads the
wrong record.

The reason this is a spec and not a one-line patch: the two defects share one belief, that a single read
of a single record is evidence of a finished effect. A verdict over two records and a trace reader that
counts the line it was given are the same correction in two places, and shipping either alone leaves the
other silent.
