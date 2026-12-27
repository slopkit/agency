---
title: A red dry run that names what the evaluator saw
status: "status::draft"
kind: task
spec: steward-a-red-dry-run-that-says-create-it
source_mr_iid: 307
split_from_mr_iid: 307
mr_iid: 319
---
# A red dry run that names what the evaluator saw

**Outcome:** a red `kit-publish-dry-run` trace ends with the role directory it found, the catalog attribute it evaluated and the evaluator's own error, instead of telling a reader to create an agent directory that is there. A green dry run names the attribute it is about to read.

**Spec:** `.slopkit/specs/steward-a-red-dry-run-that-says-create-it/SPEC.md`, user stories 1 to 3 and the implementation decisions.

## Problem and evidence

`kit-publish-dry-run` runs `rig agent build agency-developer` and prints only the build's line. `rig` maps every failed nix evaluation of `.#rig.catalog.agents."<name>"` to its catch-all missing-agent message (`error: agent 'agency-developer' not found (agents/agency-developer). Create it: ...`), so on 13 December five pipelines red on !306 with that sentence while `agents/agency-developer/flake.nix` was present in every checkout. The janitor proved the branch built from a clean clone in 33 minutes, then had no move left but to ask a person, and the steward read five traces that named a cause nobody had observed.

The dry-run branch in `scripts/ci-publish-agents.sh` returns before the publish loop, so it never receives the output the shape check keeps and classifies.

## In scope

- A dry run prints one line before the build naming the role and the catalog attribute it is about to read (`agency-developer`, `.#rig.catalog.agents."agency-developer"`). A green run keeps that line.
- When the build ends on its own non-zero verdict, the dry run evaluates that same attribute again with the flags the CLI uses and prints the evaluator's own output. The line that ends the trace names the role's directory, the attribute and the evaluator's words.
- When the build's output carries the tool's missing-agent advice and the role's directory is present in the workspace, the trace does not carry that advice. When the directory is absent, the tool's advice prints as it does today.
- The re-evaluation reads the workspace the run already updated, not a fresh checkout.
- A budget trip (exit 124 or 137 from the bounded call) keeps its budget line. It is not classified as a build verdict and never gets the evaluator re-run.
- A re-evaluation that cannot answer keeps the build's output unchanged. That covers a host with no evaluator and an evaluation that does not produce an answer. The run still exits with the build's non-zero status.
- The dry run's result is always the build's own status: zero when the build succeeded, the build's non-zero status when it failed. No retry is added and the job is not marked allow-failure.
- One decision helper, in the same shape as the publish shape check, owns what a failed dry run says. It takes the build's exit status, its kept output, the role name and the role directories present, and returns the lines to print and the exit status. The shell only wires the call.

## Out of scope

- `rig`'s message mapping. It is worth a report upstream; this task stops our trace from repeating it and does not wait for that fix.
- Retrying a job, or clearing runner state, from an agent session.
- Diagnosing why the runner's evaluation failed in December. This change makes the next failure legible.
- The default-branch publish run, which never takes the dry-run branch.
- Any other change to publish refs, budgets, the shape check or the freshness read-back.

## Risks and unknowns

- **The build's output is on the trace before any decision.** The `bounded` helper tees, so the dry-run build's missing-agent line would print live and the "no `Create it` in the trace" criterion would already be broken before the helper runs. Check: an end-to-end red dry-run case asserts the whole trace contains no `Create it`. Fallback: the dry-run build keeps its output to a file without echoing it and the helper returns every line the trace prints, which means a long green dry build no longer streams progress.
- **`nix eval` writes its error to stderr.** A re-evaluation that captures only stdout would find an empty answer on exactly the failure this task is about. Check: a helper case where the evaluator's words arrive on stderr are printed verbatim. Empty output on a non-zero evaluation means "no answer": keep the build's output.
- **Re-evaluation in the wrong workspace succeeds.** The run's `rig workspace update` rewrites the `kit` input before the build reads it; an evaluation in a fresh checkout or another directory can pass where the build failed and hide the error. Check: the end-to-end stub answers only in the workspace directory the script updated. Fallback: run the evaluator in the script's own workspace root.
- **Node resolution sits below the dry-run return today.** Reaching the helper from the dry run needs Node resolved before the branch, which puts an unbounded `nix build … nixpkgs#nodejs_26` ahead of the dry-run build, and a host where no Node resolves must still print the attribute line and keep the build's output. Check: a dry-run case with the `node` stub returning no output still shows the attribute line, the build's own line and non-zero status.
- **The test harness's `nix` stub answers every call with the temp dir.** It fakes `nix build` for Node resolution, so an unrouted `nix eval` would hand the helper a directory path as "the evaluator's answer". Check: the harness's nix stub branches on the eval subcommand and replies with whatever the case records or hangs. The harness also copies `agents/` wholesale, so the absent-directory case needs a workspace where `agents/agency-developer` was removed while another role stays (the script exits early on an empty role list).
- **The test harness stubs `node`.** `runPublishScript` in `src/ci/publish-agents.test.ts` stubs `node` and only execs the real Node for `*publish-shape.ts*`, so a new helper invoked through that stub would exit 0 and silently return no lines unless the harness routes it to the real Node too. Check: the end-to-end dry-run case against a failing stub CLI reads the classified lines from the trace, and any local import the helper adds is copied into the temp dir as `src/util/cli-args.ts` was for `publish-shape.ts`. Fallback: the harness invokes the helper with the real Node path, not the stub.
- **Re-evaluation can hang.** `nix eval` on a cold store or an unreachable input can wait indefinitely and turn a fast red into the two-hour job timeout. Check: an end-to-end case whose `nix` stub never answers still ends with the build's output and non-zero status inside a short test timeout. Fallback: bound the re-evaluation with the existing bounded-call helper and treat a trip as unavailable, keeping the build's status rather than the trip's.
- **A budget trip could be classified as a build verdict.** The bounded call returns 124 or 137 for a trip, and the existing budget case pins the budget line and exit 124. Check: that case stays unchanged and makes no evaluator call.
- **The layout check slices the dry-run block to the first `fi`.** The block runs from `if [[ -n "$DRY" ]]` to the first `fi`; an `if` nested inside the new wiring closes that slice early. Check: the existing dry-run layout assertions stay green; an assertion that quoted the old wiring may follow the new wiring and the MR names which one it touched.
- **A green trace gains a line.** Check: the end-to-end green dry-run case shows the attribute line, the build's output and exit 0.
- **Re-evaluation must use the flags the CLI uses** (`--json --no-update-lock-file --no-write-lock-file`), with the role passed as one argv element so no shell quoting touches the attribute. Check: the helper's evaluator invocation carries those flags and recorded evaluator output is printed verbatim.

## Dependencies

None.

## Approach

One small helper beside `scripts/publish-shape.ts`, invoked from the script's dry-run branch through Node the way the shape check is. It receives the build's exit status, kept output, role name and the role directories present, decides whether the tool's missing-agent advice needs replacing, asks an injected evaluator for the attribute's error, and returns the lines to print plus the exit status. A thin entry point parses argv, checks the role directories under `agents/`, runs `nix eval --json --no-update-lock-file --no-write-lock-file .#rig.catalog.agents."<role>"` with both output streams kept, and returns the decision to the shell. The re-evaluation stays bounded so it cannot outlive its budget; a trip counts as unavailable.

The shell prints the attribute line before the build, keeps the build's output without echoing the missing-agent line, asks the helper on its own non-zero verdict, prints every line it returns (including the kept build output when nothing replaces it), and exits with the status returned. Rejected: parsing evaluator errors in shell, replacing every non-zero build with a fixed sentence, and adding a retry.

## Acceptance criteria

- A green dry run prints a line naming role `agency-developer` and attribute `.#rig.catalog.agents."agency-developer"` before the build, shows the build's own output, builds the developer image, publishes nothing and exits 0.
- A dry run whose build fails with the tool's missing-agent line while `agents/agency-developer` is present in the workspace prints the role directory, the attribute and the evaluator's own output (including words the evaluator wrote to stderr); the trace does not contain the tool's `Create it` advice and the run exits non-zero.
- The same failed build while the role directory is absent prints the tool's own advice unchanged and exits non-zero.
- When no evaluator can run, the evaluator hangs past its bound, or the evaluation gives no answer, the trace keeps the build's output unchanged and the run still exits with the build's non-zero status.
- A build that trips its budget keeps its existing budget line and exit 124, and no evaluator re-run happens.
- A failed dry run's exit status equals the build's non-zero status, never zero. The job keeps no allow-failure and no retry.
- The decision helper takes the build's exit status, output, role name and present role directories, and returns the lines plus exit status. Other dry-run failures (workspace update, CLI download) are unchanged.
- The existing publish layout checks for the dry-run branch, budgets and refs stay green. Any assertion that quoted the old dry-run wiring is updated and the MR names it.

## Proof

- `npm run check:types`, `npm run lint` and `npm test` in `devenv shell` are green.
- Helper cases: tool advice with the directory present (advice replaced by directory, attribute and evaluator output), directory absent (advice kept), evaluator unavailable or empty (build output kept), evaluator output on stderr carried verbatim, budget trip 124 or 137 (not classified), and exit status passed through.
- End-to-end publish-script cases against the stub `rig` and a `nix` stub that distinguishes eval: a failing dry run whose output is the missing-agent line while `agents/agency-developer` exists prints the directory, attribute and evaluator words with no `Create it` anywhere in the trace and a non-zero exit; the absent-directory case keeps the advice; a hung evaluator still ends with the build's output in a short timeout; the existing budget-trip case stays green; a green dry run prints the attribute line and the build's output; a host where no Node resolves keeps the attribute line and the build's output.
- The MR's `test-node` and `kit-publish-dry-run` pipelines are green.
- After merge, the next red `kit-publish-dry-run` trace ends with the evaluator's words and the directory it found, or keeps the build's output when no evaluator answered.

## Open decisions

None. Settled in the spec: the re-evaluation is best effort, a budget trip is never classified, the exit status stays the build's, no retry is added, and the classification lives in one helper the shell calls.
