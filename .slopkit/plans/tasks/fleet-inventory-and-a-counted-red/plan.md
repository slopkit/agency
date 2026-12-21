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

**Outcome:** every publish run reads every role's `latest` at the route `rig` pulls; a missing one is republished once and re-read, and a tag still missing, or a role the registry could not answer for, ends the job red naming the role. The nightly default-branch line carries the same inventory (`fleet=11/11` or `fleet=MISSING:developer,janitor`) and stays green whatever it says. A red default branch whose trace holds only bare `ERROR:` lines reports a count instead of `no count: no error summary in the trace`.

**Spec:** `.slopkit/specs/steward-a-publish-nobody-can-pull/SPEC.md`. Delivery shape: medium, single task.

## Problem and evidence

On 11 December job `101484` read every role's `latest` and ended `22/22 tag(s) satisfied`, `freshness=ok`. At 02:12 on 12 December the same eleven routes answered the 5 December state: developer, janitor, operator, planner and reviewer answered 404, the other six answered timestamps from 5 December.

The only fleet-shaped read today is the freshness read-back in `scripts/assert-publish-freshness.ts`. It builds the card address `<host>/<kind>/<image>/tags/<tag>`, but `scripts/ci-publish-agents.sh` passes it only the targets the run just wrote, and a `--layer chromium` run passes only its layer. No job between the 04:59 publishes reads the other roles, so a rollback is invisible until a session pulls a missing image.

The nightly line in `scripts/report-default-branch.ts` says nothing about the fleet. Its trace reader also cannot count a bare `ERROR:` line: `ERROR_LINE` matches `error TS####:`, `…Error:` and `×`, not `ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag`. Job `98904` printed `last-red=19611 publish-chromium (no count: no error summary in the trace)` over that trace, and every failed publish prints `ERROR: publish failed for <ref>`, so every publish failure reads the same way.

## In scope

1. **Inventory read.** Reads every role directory under `agents/` (the same list the publish loop and the freshness read-back take from the tree), asking whether `<host>/agents/agency-<role>/tags/latest` resolves. The card address is built by the read-back's existing builder and the host is the existing publish host. A 2xx is present, 404 is missing, and any other status, missing answer, or thrown read is unreadable. Presence only: it never reads or compares `last-modified`. The registry read is injected, so tests need no registry, and the read sends no credential.

2. **Publish run checks and repairs.** Both role runs and layer runs call the inventory after their publish loop, including when the loop recorded failures. A run that stopped on ref shape before publishing any tag keeps its current skip: no inventory read, no repair, already red. A dry run keeps publishing nothing and reading nothing.
   - Each missing role gets exactly one bounded publish of `agents/agency-<role>:latest` under the existing role budget and its existing naming, then one re-read of the inventory. This is an agent ref even when the run is a layer run, and it never publishes the commit tag.
   - The repair happens once per missing role whether or not the loop already tried that role.
   - An unreadable role gets no repair publish.
   - After the re-read, any role still missing or unreadable ends the run non-zero naming the role or roles.

3. **Summary line.** The publish summary carries the fleet beside `freshness=`: `fleet=11/11` when every role is provably present, `fleet=MISSING:<roles>` when any are missing, and a spelling that never reads as complete when any are unreadable or the inventory could not run. The exact unreadable spelling is an open decision. When the inventory could not run (no Node), the run already reds on the read-back and must not print `fleet=11/11`.

4. **Nightly report.** The default-branch line gains a `fleet=` segment from the same inventory read, with `fleet=11/11` or `fleet=MISSING:<sorted roles>`. An unreadable role produces a spelling that is not `11/11`. The job writes nothing and still exits 0 whatever the fleet says.

5. **Trace reader.** The error-line pattern also matches a bare `ERROR: …` line after the trace prefix and ANSI stripping, and keeps excluding the runner's `ERROR: Job failed` closing line. A non-zero oxlint summary still wins over the line count; a zero summary still falls through to error lines.

## Out of scope

- Why the registry can answer an older state than the last green publish. That belongs to `slopkit/rig`.
- The card address and the legacy `@` alias. Main fixed the address; the alias belongs to the registry.
- rig's archive errors on 5 December; the repair covers their result.
- Who is woken for a red default branch (`agency!236`).
- The image tag scheme, pull policy, budgets, or any new job, secret or schema.
- Repairing layers or commit tags, and any repair from the nightly report.

## Risks and unknowns

1. **An unreadable answer is not a missing tag.** Treating a 5xx or a thrown read as present would let a broken registry pass the gate; treating it as missing would spend a repair publish on a role the read could not see. The inventory must return three outcomes. Check: a fixture where one role answers 503 and another throws makes no repair call for either, ends the publish run red naming both, and never renders `fleet=11/11` in the summary or the nightly line. Fallback: none, the spec's first risk requires this.

2. **A layer run can publish the wrong ref.** The publish script's ref builder keys on the run's kind, so a repair inside a `--layer chromium` run that reuses it would target `layers/agency-<role>:latest` or the run's tag. The repair must build an agent `latest` ref. The chromium job also overrides the role budget to 4800 s under a 3 h timeout, so one repair can take most of what remains. Check: a layer fixture with developer missing logs exactly one `agents/agency-developer:latest` publish, no commit tag for it, and no layer ref for it; a tripped repair names the role and its budget. Fallback: none, the spec requires the chromium run to repair.

3. **The publish harness stubs Node away.** `src/ci/publish-agents.test.ts` runs the script against a stub `node` that logs its arguments and exits 0 for every script except `publish-shape.ts`, and it fakes the registry read. An inventory invoked through that stub would silently do nothing and leave the script green, proving a fleet it never read. Check: the harness makes `fleet=` observable (real Node driving the inventory against a fake registry read, or a loopback registry) so a missing role produces a repair call and a stale absence reds the run. Fallback: unit-test the inventory at its injected seam and keep the harness assertion to the ref log and summary tokens.

4. **The nightly fetch carries the GitLab token.** `report-default-branch.ts` hands one `fetchImpl` to GitLab API calls with `PRIVATE-TOKEN`. The registry HEAD needs no credential, and sending the GitLab token to `repo.slopkit.dev` would leak it to a third party. Check: a nightly test records request headers on both the GitLab calls and the registry read; the registry request carries no `PRIVATE-TOKEN`, `JOB-TOKEN` or `Authorization`, while the GitLab requests still carry theirs. Fallback: the inventory read takes its own fetch, never the GitLab one.

5. **Counting `ERROR:` counts noise or misses the closer.** A tool printing `ERROR:` as progress would inflate the count, but only on traces with no oxlint summary, which is the existing rule. The exclusion is by prefix, so `ERROR: Job failed: exit status 1` and its variants stay out. Check: the captured 98688 trace counts one error over the `ERROR: ABSENT` and `ERROR: Job failed` pair; the existing epilogue-only fixture still returns null; a trace with an oxlint summary still reports the summary count.

6. **A whole fleet missing means eleven repairs.** Nothing caps the repair count below the number of roles, so an empty fleet spends up to eleven bounded publishes after the loop. Each call keeps its budget; the job timeout remains the outer bound, and a partial run reports which roles remain. Check: an all-missing fixture logs one repair per role and the summary names any left missing. Fallback: none; the spec asks for each missing role once.

## Dependencies

None. It reuses the freshness read-back's card address builder, role list and host; no other MR has to land first.

## Approach

One inventory module is the single owner of the fleet question: it takes the host, derives roles from the workspace tree, builds each card address with the read-back's existing builder, and returns per-role present, missing or unreadable from an injected registry read. It also formats the `fleet=` token once, so the publish summary and the nightly line cannot disagree about spelling, ordering or completeness. `scripts/ci-publish-agents.sh` and `scripts/report-default-branch.ts` both call that module through Node, the way the publish script already runs the freshness and shape checks.

The publish script repairs through its existing bounded publish helper, passing an agent `latest` ref, then asks the inventory once more and folds the result into its failure set and exit code. `countErrors` extends the error-line pattern to the runner's bare `ERROR:` shape while keeping the closing-line exclusion and the summary precedence.

Rejected: a separate watch job (spec forbids a new job), nightly repair (the report is read-only), counting timestamps or totals (presence is the question), a second address builder (the read-back's builder already pins the route), and treating an unreadable answer as absent (it would repair a role neither the registry nor the run proved missing).

## Acceptance criteria

- Given ten of eleven role `latest` routes resolve and one answers 404, a publish run names the missing role, publishes that role's `latest` exactly once with no commit tag, re-reads, and ends green when the re-read resolves.
- Given a role whose `latest` still answers 404 after the one repair publish, the publish job exits non-zero and names the role.
- Given a role whose registry read answers 503 or throws, the publish run makes no repair publish for it, exits non-zero naming the role, and its summary does not claim the fleet is complete.
- Given every role's `latest` resolves, the inventory makes no publish call and the summary says `fleet=11/11`.
- Given a role whose `latest` answers 2xx with an old or absent timestamp, the inventory counts it present and never requests or compares timestamps.
- Given a chromium layer run where a role `latest` is missing, the run publishes that role's agent `latest` once, never its commit tag or a layer route, and re-reads.
- Given a publish run that stopped on ref shape before writing any tag, no inventory read and no repair publish happen, and the run exits non-zero.
- Given a publish loop that recorded one failed target and another role's `latest` is missing, the run still repairs the missing role once and re-reads.
- Given a dry run, no inventory read, no publish and no fleet claim happen.
- Given no Node on the publish host, the run ends non-zero and prints no `fleet=11/11`.
- The nightly default-branch line carries `fleet=MISSING:<comma-separated sorted roles>` when any are missing and `fleet=11/11` when none are, writes nothing, and exits 0 in both cases.
- Given the nightly reads a role as unreadable, its line does not say `fleet=11/11`, writes nothing, and still exits 0.
- Given a trace holding `ERROR: ABSENT chromium@5d4eb1b9 the registry has no such tag` and `ERROR: Job failed: exit status 1`, the red line reports one error instead of `no count: no error summary in the trace`.
- Given a trace holding only `ERROR: Job failed: exit status 1`, the reader still reports no count.
- Existing read-back verdicts, exit codes, layer reuse reporting, ref-shape stop, dry-run behaviour and summary fields are unchanged.

## Proof

- Inventory seam test with a fake registry read and a fake publish call: all eleven present gives `fleet=11/11` and no publish; one 404 gives one MISSING line, exactly one publish of the missing role's `latest`, and a re-read that resolves green; a still-404 re-read reds naming the role; a 503 or thrown read makes no repair call and reds; a 2xx with no headers counts present.
- Publish harness test, the stub `rig` and a fake registry read driving the real inventory: role and layer runs log the exact repair ref (`agents/agency-<role>:latest`), no commit tag for a repaired role, and the summary's `fleet=` token; a refused-shape run logs no repair call and no inventory run; a run without Node has no `fleet=11/11`.
- Nightly report test at its fetch seam with a fake registry read: rendered lines carry `fleet=11/11`, `fleet=MISSING:developer,janitor` and the unreadable spelling; a missing role leaves the exit status at 0; recorded headers show no GitLab credential on the registry request and the GitLab token still on API requests.
- Reader test over the captured 98688 trace shape counts one error; the existing epilogue-only case still returns null; the oxlint summary case still wins.
- `npm test`, `npm run check:types`, `npm run lint` in `devenv shell`.
- After merge, the next 02:03 `default-branch` run on `main` prints `fleet=…` on its line, and the next role publish prints `fleet=…` on its summary line.

## Open decisions

The wording the summary and the nightly line use when a role is unreadable or the read throws (for example `fleet=UNREADABLE:developer` or `fleet=unknown`), so long as it never reads as `11/11`, the publish run reds, and the nightly stays green. The developer picks one spelling and uses it in both places.
