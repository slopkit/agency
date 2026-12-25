---
title: An indexer page write runs its checks before it reaches the wiki
status: "status::draft"
kind: task
parent: indexer-guarantees-kept-in-code
spec: indexer-guarantees-without-a-code-home
source_mr_iid: 300
split_from_mr_iid: 300
mr_iid: 395
---
# An indexer page write runs its checks before it reaches the wiki

**Outcome:** An indexer session's write of one of its project pages runs every `verify:` line on that page against the closed catalog in the session's clone before anything reaches the mem service: a failing check on an enforced project refuses the write and returns the line and what the check observed, with no commit on the flat wiki; a passing page writes as today and reports outcomes and count; a page with no check reports zero checks ran; dry run reports and writes, enforced refuses; an unparseable line is refused in both states; and the indexer has one write tool.
**Spec:** [indexer-guarantees-without-a-code-home](../../../specs/indexer-guarantees-without-a-code-home/SPEC.md), user stories 3–5. Epic plan: [indexer-guarantees-kept-in-code](../../epics/indexer-guarantees-kept-in-code/plan.md), task 2.

## Problem and evidence

A page's check is a promise nothing executes. `src/indexer/verify.ts` carries the closed catalog (`path-exists`, `path-gone`, `grep`, `script`, `pipeline-green`), its parser, its runner and the line renderer, and no module outside `verify.test.ts` imports it. `slopkit/kit-memory-flat-wiki` holds 53 project pages and a blob search finds no `verify:` line on any of them, so the rule is unproven in both directions: nothing writes a check, and nothing would run one if it were written.

The mem service cannot do the check for the indexer. `slopkit/mem`'s `write` takes `{scope, path, content}`, has no dry-run mode, and is shared by every layer role, so a refusal dropped into it would change the steward and every other role. It also holds the wiki clone, not the project's tree, so a check has nowhere to read the repository. The refusal has to happen in agency, in the indexer session, before the mem call — and mem commits on the write, so a step after the write could only report a page that is already committed.

The indexer session's own instructions repeat the grammar that belongs to the skill: `indexerDailyBriefing` in `src/runtime/daily-briefings.ts` names all five operations inline (docs restate the same list in `docs/guide.md` and `docs/agency-prompts-and-skills.md`), and `src/skills/indexer/SKILL.md` — mirrored byte-for-byte to `layers/operator-skills/local/indexer/SKILL.md` — also carries a sentence that credits the map job with running the checks, which no job does.

## In scope

- One checked write tool is what an indexer session (daily or mention) mounts in place of the mem service's raw `write`; the raw one is not mounted. It keeps the mem tool's input shape (`scope`, `path`, `content`) and forwards the write to the mem service only after the checks pass or are in dry run.
- The checks apply to a write of a page under the session project's own `shared/projects/<slug>/` tree. A `verify:` field line in the incoming content is a check; the catalog parses it and the runner runs it in the session's checkout, and the result names the commit the checkout was at.
- Every check outcome is a line naming the check as written, its state (`ok`, `failed`, `unavailable`, or cut off by the timeout) and what it observed, short enough to read in a tool result.
- A parse error from the catalog — unknown operation, free-form command line, a glob leaving the repository — refuses the write in both dry run and enforced state, with the catalog's own error text.
- On an enforced project, any failed check refuses the write: the mem service is not called, the result names the failing line and its observed detail, and it says the page was not written. On a project in dry run, the same page reports every outcome and still writes.
- A page whose checks all pass writes exactly as today; the result lists each outcome and how many checks ran. A page with no `verify:` line writes and reports zero checks ran.
- A check that cannot run is reported `unavailable`, counted apart from passes, and neither refuses the write nor counts the page as verified. A check that outlasts the run's timeout is cut off, reported with that line, and the run still completes and returns its decision.
- `pipeline-green` reads the project's latest default-branch pipeline through the forge with the session's own token; a forge answer of red is a failed check, a forge request that did not answer (auth, network, unknown project) is `unavailable`.
- The project path the tool uses for the slug and for `pipeline-green` comes from the session context, not `process.env`.
- A write of any other path (the registry table, `meta.md`, the code map, a role page, a page outside the project tree) passes through unchecked, as today.
- Per-project state: a project is in dry run unless it is named as enforced in the indexer's configuration, read when the session is created (the same per-project, group-level configuration shape the other session flags use). Absent or empty reads as dry run.
- One prose home: the daily brief stops naming the operations and points at the skill; the docs' restatement of the list points at the skill too; the skill keeps the reader's reference list, stops crediting the map job with running checks, and names the write tool the indexer has. The skill's operator-skills mirror keeps matching it.

## Out of scope

- Any change to `slopkit/mem`, `slopkit/rig`, or the mem service's own tools.
- New check operations, or any change to the catalog's grammar beyond the minimal plumbing `pipeline-green` needs to be callable from a session.
- Any change to a memory write by another role: the steward and every other layer role mount mem's `write` unchanged, and the operator's adapters are unchanged.
- Installing project dependencies or a toolchain in the indexer session so a `script` check can build.
- The registry row, the code map and `meta.md` (task 1 / the map job), cleaning up the leftover test-project pages, and a lock on any page.
- The timeout's or the configuration key's exact value; the plan fixes their behaviour, not their spelling.

## Risks and unknowns

- **A second write tool defeats the check.** If mem's `write` stays mounted beside the checked one, the model can commit through the open path and the refusal is advisory. Check: assert the indexer session's mounted tool list has exactly one write tool and it is the checked one, and that the steward's tool list still has mem's. Fallback: mount mem for the indexer with `write` removed at the mount, not by asking the model not to call it.
- **The instructions tell the model to call a tool it does not have.** The shared layer memory rule names `mcp__memory__write` for every layer role. If the indexer's write tool is named differently and the rule is not swapped for the indexer, the session is told to use the absent tool while the checked one goes unused. Check: an assertion that the indexer's instructions, brief and skill name only tools its mount carries. Fallback: keep the checked tool under the name the rule already uses.
- **The checked page is not the page on disk.** The check runs against the session clone, not a merged branch and not the wiki's previous copy; the incoming content is what must be scanned for `verify:` lines. A check that scans the wiki's copy or the old page would pass a stale claim. Check: a fixture whose written content adds a lying `verify:` line that the existing page lacks — the write must refuse.
- **A page can pass vacuously.** Zero checks is also "no check failed". Check: a result on a page with no check must say zero checks ran, and a fixture page must carry a real failing check rather than awaiting the daily run to grow one.
- **The session process does not see the project in its own environment.** `CI_PROJECT_PATH` and `CI_PROJECT_NAMESPACE` are present but empty in the agent-server process while the session context carries them; reading the environment would check the wrong project or none. Check: a session fixture with the env empty and the context naming the project; the slug and the `pipeline-green` query must both use the context's project.
- **Several slow checks spend one long tool call.** Each check is bounded by the run's timeout, and mem's own call has a 120 s deadline; a page with five 120 s scripts could still take ten minutes inside one tool call. Check: a page with a slow `script` check returns its report and its write decision, and the timeout is reported on that line only. Fallback: keep the catalog's default per-check timeout and report total elapsed time in the result.
- **Dry run read at session create can lag a switch.** A session created before a project is moved to enforced keeps the state it was created with; a daily run is a fresh session each day. Check: the state is read from the configuration at session creation, and the result on a failure names the state ("would refuse" on dry run, "refused" on enforced) so a log cannot misread it. Fallback: none needed for the daily lane; a mention session inherits the state of its create.
- **Both tasks edit the indexer skill.** Task 1 rewrites "The registry" and task 2 rewrites "Checks" and the map-job sentence in the same file and its mirror, and the mirror must stay byte-identical. Check: the existing mirror-equality test; whichever lands second rebases over the other's section without rewriting it.
- **A verify line quoted as prose becomes a check.** Under the rule every field line beginning `verify:` is a check, an example pasted into a page is parsed and runs. That is intended (the grammar's home is the skill), but a rejected example would refuse the write; the refusal names the line, and the session retires the quote.

## Dependencies

None. Both tasks start from `main` and neither blocks the other; the only shared surface is the indexer skill section noted above.

## Approach

The check is an agency seam on the indexer's write. The indexer session mounts mem's tools for reads (`read`, `grep`, `list`) and an agency tool in place of `write` with the same arguments; the tool scans the content for `verify:` field lines, parses each with the catalog's `parseVerify` (so the catalog is the only parser), and runs the parsed checks with `runVerify` in the session's project checkout, supplying the manifest reader (the clone's package manifest) and a `pipeline-green` client over the forge with the session's token and the context's project path. Outcomes are rendered through `verifyLine`; the result lists them and the count.

Order and state decide the outcome: parse errors refuse before any command runs, in both dry run and enforced state, because the grammar is closed regardless of enforcement. With the grammar intact, a check that cannot run is `unavailable` and never refuses; a failed check refuses only on an enforced project; if nothing refuses, the tool forwards the same `{scope, path, content}` to the mem service with the session's caller headers (`x-mem-session`, `x-mem-role`, `x-mem-turn`), so mem logs and attributes the write exactly as the direct call did, and returns mem's answer alongside the check report. A mem call that fails or does not answer is reported as such, never as a written page.

The per-project state is configuration read at session creation and carried in the session's create env, in the shape the existing per-project session flags use. The default is dry run for every project; naming a project makes it enforced. Rejected: reading a per-project switch from the wiki (a page the model can write is not configuration) and reading it from the project's own checkout (the indexer's clone is depth-1 of the default branch, which is the project, not the wiki where the session flags live).

The grammar has one prose home: the skill keeps the operation list and the map-job sentence is corrected there; the daily brief and the docs' restatement point at the skill instead of listing the five names. The shared layer memory rule for the indexer names the write tool the indexer actually has.

## Acceptance criteria

- Given an indexer session on an enforced project and a page under its `shared/projects/<slug>/` tree whose `verify:` line fails, when the session writes it, then the mem service is not called, the page on the flat wiki is unchanged and no commit appears, and the tool result names the line as written and what the check observed.
- Given the same page on a project in dry run, when the session writes it, then the result lists each check's outcome and the write reaches the mem service and commits as today.
- Given a page whose checks all pass, when the session writes it, then the content reaches the mem service unchanged and the result lists each outcome and how many checks ran.
- Given a page with no `verify:` line, when the session writes it, then the write goes through and the result says zero checks ran.
- Given a page whose result only has checks that cannot run (the manifest declares no such script, no pipeline client), when the session writes it on an enforced project, then each is reported unavailable, none is counted as a pass, and the write goes through.
- Given a `verify:` line naming an operation outside the catalog or containing a free-form command line, when the session writes it on a dry-run or an enforced project, then the write is refused with the catalog's own error text.
- Given a `script` check that outlasts the run's timeout, when the session writes the page, then that line is reported as cut off and the run still returns its report and its write decision for the other lines.
- Given an indexer session, its mounted tools include the checked write and do not include the mem service's `write`; its brief, skill and instructions name that tool. Given a steward session, its mounted tools still include mem's `write`.
- Given an indexer session writes a path outside its project's page tree (the registry table, `meta.md`, the code map, a role page), when it writes it, then the write passes through unchecked.
- Given a page with a failing `pipeline-green` on an enforced project, the check fails; given a forge request that did not answer, the check is reported unavailable and does not refuse the write. The project it queries is the one in the session context, with the session env empty of project variables.
- Given a project listed as enforced in configuration, its session refuses a failing write; given a project absent from the list, its session is in dry run. The session's result names which state it acted in.
- The five operation names appear outside the catalog only in the indexer skill, its operator-skills mirror matches it byte-for-byte, the daily brief no longer lists them, and the docs point at the skill instead of restating the list.
- `npm test`, `npm run check:types` and `npm run lint` are green.

## Proof

- Unit tests at the seam production uses: the checked write tool against a fake mem service and a temp checkout as the clone, with fixture pages for a passing `path-exists`, a failing one, an unknown operation, a free-form command line, a missing manifest script, a slow `script`, a zero-check page, dry run and enforced. Each case asserts whether the fake mem service was called and the result text: the failing enforced case names the line and detail, the dry-run case commits (fake called) and lists the outcomes, the zero-check case reports zero ran.
- A mounted-tool assertion for the indexer and the steward, pasted in the MR, showing the indexer has one write tool (the checked one) and the steward still has mem's `write`.
- A session-context fixture with the project variables empty in the process env: the refusal names the context project's slug and `pipeline-green` queries that path.
- The tree replay over the operation names: the test shows only the catalog, the indexer skill and its mirror carry them; the existing mirror test is unchanged and green.
- A fixture transaction on a temp flat-wiki checkout or the fake mem service showing no page change and no commit on a refused write, and the committed page after a dry-run or passing write.
- The full suite, typecheck and lint output.

## Open decisions

None blocks. Settled here so the developer does not reopen them: the check runs in the indexer session's write tool, default state is dry run with a per-project enforced list in session configuration, parse errors refuse in both states, and a forge request that did not answer is unavailable rather than failed.
