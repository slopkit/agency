# Research: a red dry run that names the evaluator, not a missing directory

Read for `.slopkit/specs/steward-a-red-dry-run-that-says-create-it/SPEC.md` on 2026-12-14. Primary
sources only. The host readings are this project's own jobs, traces and merge requests on its own
instance.

## rig maps every failed evaluation to "agent not found"

The message in the trace is not a lookup result. In `slopkit/rig` (project 364), `eval_agent`
evaluates `.#rig.catalog.agents."<name>"` and `agent_from_eval` turns **any** `EvalFailure::Nix` into
the missing-agent error:

```rust
// runtime-rs/crates/rig-nix/src/eval.rs:479
fn agent_from_eval(
    name: &str,
    installable: &str,
    result: Result<serde_json::Value, EvalFailure>,
) -> Result<AgentMeta, Error> {
    let value = match result {
        Ok(value) => value,
        Err(EvalFailure::Nix(_)) => return Err(agent_missing(name)),
        Err(EvalFailure::InvalidJson(err)) => return Err(err),
    };
```

```rust
// runtime-rs/crates/rig-nix/src/eval.rs:558
fn agent_missing(name: &str) -> Error {
    Error::new(format!(
        "agent '{name}' not found (agents/{name}). Create it: rig agent new {name}"
    ))
}
```

The variants are documented in the same file, above `EvalFailure`:

> `Nix(Error)`: `nix` itself failed (spawn error or non-zero exit). The attribute may be absent, so
> callers may map this to a "missing layer/agent" message.

So the printed sentence covers a spawn failure, a non-zero exit, an absent attribute and a failed
evaluation alike. Only `InvalidJson` is surfaced, and only when `nix` exited zero.

Source: <https://gitlab.techtailors.net/slopkit/rig/-/blob/main/runtime-rs/crates/rig-nix/src/eval.rs>

## The evaluation's own command line refuses to write a lock file

`eval_argv` builds the call in the same file:

```rust
argv.push("eval".to_string());
argv.push("--json".to_string());
argv.push("--no-update-lock-file".to_string());
argv.push("--no-write-lock-file".to_string());
...
argv.push(installable.to_string());
```

From the Nix manual, `nix eval` options:

> `--no-update-lock-file` Do not allow any updates to the flake's lock file.

> `--no-write-lock-file` Do not write the flake's newly generated lock file.

Source: <https://nix.dev/manual/nix/latest/command-ref/new-cli/nix3-eval>

Read together: an evaluation that would need any change to the lock file cannot proceed, and exits
non-zero rather than writing. That exit is one of the ones the agent lookup reports as "create it".

## This project plants the tree the evaluation reads

`scripts/ci-publish-agents.sh` runs the workspace update as its first step in both modes, before the
dry-run branch:

```text
rig call: workspace update (kit input) budget=600s grace=30s
update /home/gitlab-runner/builds/iTUGr7Irr/0/slopkit/agency
```

with `KIT_FLAKE` defaulting to `git+https://gitlab.techtailors.net/slopkit/rig?ref=main`. So the
checkout the build evaluates is not byte for byte the checkout `get_sources` produced. The same five
traces show the update succeeding and the eleven agent directories being listed immediately before
the failing call.

## The failure this project recorded, and the counter-proof it holds

Five jobs, four commits, one morning, all `script_failure`, all with `allow_failure: false`:

```text
102972  00dcb71b  07:15:00.361  error: agent 'agency-developer' not found (agents/agency-developer). Create it: ...
102975  00dcb71b  07:15:22.895  same
102978  1a3ed250  07:22:38.054  same
102981  b9421275  07:33:36.188  same
102984  314c50ca  07:42:46.215  same
```

`test-node` is green on every one of those pipelines. `agents/agency-developer/flake.nix` is present
at all four commits. The same job passed on `!304` (`102904`, 2026-12-12 21:54, 84.9 s) and the
default-branch publish of the same package succeeded the same afternoon (`103102`, 2031 s).

## GitLab: where a bounded retry would go, and why this spec does not add one

The YAML reference:

> Use `retry` to configure how many times a job is retried if it fails. If not defined, defaults to 0
> and jobs do not retry.

> Keyword type: Job keyword. You can use it only as part of a job or in the `default` section.
> Supported values: `0` (default), `1`, or `2`.

> `script_failure`: Retry when: The script failed.

Source: <https://docs.gitlab.com/ci/yaml/#retry>

This project's `default:` retries twice on `runner_system_failure` and `scheduler_failure`, and its
deploy jobs add `script_failure` because a deploy is idempotent. A dry run is equally idempotent,
which is why the retry is a plausible next change rather than an unreasonable one. It is left out
here because the run of five shows the failure reproducing against one runner's state, and because
the guidance below is about the message: a retry of a sentence nobody can read is a coin toss.

## Anthropic: an error response must say what to do next

> Similarly, if a tool call raises an error (for example, during input validation), you can
> prompt-engineer your error responses to clearly communicate specific and actionable improvements,
> rather than opaque error codes or tracebacks.

Source: <https://www.anthropic.com/engineering/writing-tools-for-agents>

The line in this trace is the inverse case. It is specific and actionable about the wrong thing: a
directory that exists, and a command that would create a second one. The agent that read it spent its
rounds on a clean-clone counter-proof and then asked a person.

## Anthropic: ground truth comes from the environment at each step

> Ground truth from the environment at each step (such as tool call results or code execution) can be
> used to assess the agent's progress.

Source: <https://www.anthropic.com/engineering/building-effective-agents>

For a merge lane the environment's answer is the pipeline. When that answer names a cause it did not
observe, the agent's loop has no ground truth to work from, and the loop's designed endpoint (ask a
person) is the only one left.

## What was read on the host, for the record

- Pipeline `20508` jobs `103526` (`cleanup-projects`), `103527` (`stalled-merges`), `103528`
  (`default-branch`), `103529` (`webhook-deliveries`), and `103531`/`103532` (this review, running).
- The five `kit-publish-dry-run` traces above, `102904`'s green trace, and `103102`'s green publish.
- `!306` in full: description, all non-system notes, and twenty label events from `07:11:09` to
  `07:43:27`.
- Issue `#6`, whose marker is still `scanned:1 at:2026-12-12T02:03:52.361Z`.
