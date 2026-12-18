---
title: Every publish proves the fleet, repairs one missing latest, and a red counts its error
status: "status::draft"
kind: task
spec: steward-a-publish-nobody-can-pull
source_mr_iid: 282
split_from_mr_iid: 282
mr_iid: 317
---
# Every publish proves the fleet, repairs one missing latest, and a red counts its error

**Outcome:** every publish run reads every role's `latest` at the route `rig` pulls; a missing one is republished once and re-read, and a tag still missing ends the job red naming the role. The nightly default-branch line carries the same inventory (`fleet=11/11` or `fleet=MISSING:developer,janitor`) and stays green whatever it says. A red default branch whose trace holds only a bare `ERROR:` line reports a count instead of `no count: no error summary in the trace`.

**Spec:** `.slopkit/specs/steward-a-publish-nobody-can-pull/SPEC.md`. Delivery shape: medium, single task.

## Problem and evidence

On 11 December job `101484` read every role's `latest` and ended `22/22 tag(s) satisfied`, `freshness=ok`. At 02:12 on 12 December the same eleven routes answered the 5 December state: developer, janitor, operator, planner and reviewer answered 404, the other six answered timestamps from 5 December. A publish reads back only the targets it wrote, and a chromium run reads only its layer, so no job between the 04:59 publishes looks at the fleet. A missing `latest` is named when a session reads it and never repaired.

The nightly `default-branch` line has no fleet fact, so a rollback between publishes is invisible until someone pulls an image.

That line also cannot count a bare `ERROR:` line. Job `98904` printed `last-red=19611 publish-chromium (no count: no error summary in the trace)` over a trace whose only failure was `ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag`. Every failed publish prints `ERROR: publish failed for <ref>`, so every publish failure reads the same way.

## In scope

1. One inventory read for the eleven roles the workspace holds, asking whether each role's `latest` route resolves. Presence, not freshness: it never compares timestamps. The registry read is injected so tests need no registry, it needs no credential, and it uses the address builder and host the freshness read-back already owns.
2. The publish run calls the inventory after its loop. A missing role gets one bounded publish of its `latest` only, under the same budget and naming the loop's bounded calls use, and one re-read. A role still missing after that ends the run non-zero naming it. A chromium layer run repairs a missing role `latest` the same way, because it is the only writer that sees the fleet that day, and publishes `latest` only. A run that stopped on ref shape before writing any tag keeps its current skip: no inventory read and no repair, and it is already red.
3. The publish summary line states the fleet inventory beside `freshness=`.
4. The nightly default-branch report appends `fleet=11/11` or `fleet=MISSING:<roles>` to its one line. It writes nothing and a missing tag never changes its exit status.
5. The trace reader counts a bare `ERROR: …` line as an error, reports that count on the line, and keeps the runner's closing `ERROR: Job failed` excluded.

## Out of scope

- Why the registry can answer an older state than the last green publish. That belongs to `slopkit/rig`.
- The card address and the legacy `@` alias. Main fixed the address; the alias belongs to the registry.
- rig's archive errors on 5 December; the repair covers their result.
- Who is woken for a red default branch (`agency!236`).
- The image tag scheme, pull policy, or any new job, secret or schema.

## Risks and unknowns

1. **A registry that answers something other than 404 (error, 5xx).** Presence is the route resolving; an unreadable answer is not proof the tag exists. Counting it as present would let a broken read pass the gate. Check: fixtures with an error answer on one role; the publish run must not end green on it and the nightly line must not say `fleet=11/11`. Fallback: name the unreadable role in the line, make no repair publish for it, and end the publish run red.
2. **Repair on a layer run turns green into red over a role the layer run never built.** The repair publishes the role's committed image at this workspace, which can take up to the role budget, and a failed repair call is a red the layer run's own publish did not cause. Check: a layer fixture with one missing role makes exactly one `latest` publish for that role, never a commit tag, and names the role and budget if it trips. Fallback: none; the spec wants the chromium run to repair a missing role.
3. **Counting `ERROR:` counts more than the reader should.** A tool that prints `ERROR:` lines as noise would inflate the count. The oxlint summary still wins when present, so the new match only matters on traces with no summary. Check: the captured 98688 trace counts one, and the existing epilogue-only trace stays `no count`.
4. **A transient 404 triggers a needless repair publish.** Accepted by the spec: the re-read after one repair decides the verdict, and a settle window was rejected for printing the same answer minutes later.

## Dependencies

None.

## Approach

One inventory module carries the workspace role list, the card address and the injected registry read, so the publish script and the nightly report cannot drift on the role list or the route. The publish script calls it after its loop, funnels each missing role through its existing bounded publish helper for `latest` only, re-reads once, and folds the result into its exit decision and summary. The nightly report calls the same module and only formats the answer into its line. `countErrors` extends its error-line pattern to the runner's `ERROR:` shape while keeping the closing `ERROR: Job failed` exclusion.

Rejected: a separate watch job (the spec asks for no new job), letting the nightly repair (it must stay read-only), a settle window, and reading timestamps or totals for presence.

## Acceptance criteria

- Given ten of eleven role `latest` routes resolve and one answers 404, a publish run names the missing role, publishes that role's `latest` once with no commit tag, re-reads, and ends green when the re-read resolves.
- Given a role whose `latest` still does not resolve after the one repair publish, the publish job exits non-zero and names the role.
- Given every role's `latest` resolves, the inventory makes no publish call and the summary says `fleet=11/11`.
- Given a chromium layer run where a role `latest` is missing, the run publishes that role's `latest` once and re-reads, and never publishes that role's commit tag.
- A role whose `latest` resolves without a fresh timestamp counts as present; the inventory never reads timestamps.
- The nightly default-branch line carries `fleet=MISSING:<comma-separated roles>` when any are missing and `fleet=11/11` when none are, writes nothing, and exits 0 in both cases.
- Given a trace holding `ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag` and `ERROR: Job failed: exit status 1`, the red line reports one error instead of `no count: no error summary in the trace`.
- Given a trace holding only `ERROR: Job failed: exit status 1`, the reader still reports no count.
- Existing read-back verdicts, exit codes, layer reuse reporting, ref-shape stop and summary fields are unchanged.

## Proof

- `npm test`, `npm run check:types`, `npm run lint` in `devenv shell`.
- Inventory seam test with a fake registry read and a fake publish call: ten of eleven present gives one MISSING line, exactly one publish of the missing role's `latest`, and a re-read; still missing gives the red; all eleven gives `fleet 11/11` and no publish.
- Nightly report test at its fetch seam with a fake registry read: the rendered line carries both `fleet=11/11` and `fleet=MISSING:developer,janitor`, and a missing role leaves the exit code 0.
- Reader test over the captured 98688 trace counts one error; the existing epilogue test still proves `ERROR: Job failed` is excluded.
- Publish harness test with a stubbed `rig` proving the repair call targets the missing role's `latest`, and a refused-shape run makes no repair call.
- After merge, the next 02:03 `default-branch` run on `main` prints `fleet=…` on its line.

## Open decisions

The wording the nightly line uses when the registry read errors instead of answering 404 (for example `fleet=unknown`), so long as it is not `11/11` and the job stays green. The developer picks it.
