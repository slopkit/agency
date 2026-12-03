# Research: a moving CLI contract and the refs Agency builds

Sources were read on 2026-12-03. Each claim is quoted from the page or file that owns it.

## 1. The breaking change is documented by the CLI's own ADR

`slopkit/rig`, `docs/adr/2026-11-29-universal-address-oci-images-adr.md` (Status: Accepted, Date:
2026-11-29):
<https://gitlab.techtailors.net/slopkit/rig/-/blob/main/docs/adr/2026-11-29-universal-address-oci-images-adr.md>

> Running an agent took three commands. Refs were tag-only (`name@tag`) …

> - `@` stops being a tag separator; tags use `:`.
> - Cards move to `name/tags/<tag>` and `name/digests/sha256-…`.

So the old form is not a mistake Agency made once; it was the documented form until this decision.

## 2. The parser refuses `@`, and a unit test holds that refusal

`slopkit/rig`, `runtime-rs/crates/rig-core/src/core/image_ref.rs`:
<https://gitlab.techtailors.net/slopkit/rig/-/blob/main/runtime-rs/crates/rig-core/src/core/image_ref.rs>

> `@` is not part of an image ref: it names a runner in an address.

```rust
if normalized[path_start..].contains('@') {
    return Err(RigError::new(format!(
        "invalid image '{raw}' — tags use ':' (name:tag); '@' names a runner"
    )));
}
```

and its own test asserts the message for `deepwriter@latest`. The refusal is upstream of every
registry read, which is why each of tonight's 22 calls died in about 150 ms.

## 3. The release that carried it

`slopkit/rig`, commit `b243ab33` `chore(release): 0.5.1`, 2026-11-30 07:21 +01:00, on top of the
merge of `wito/rig-ux-audit-run-export-overlays`; the address work landed as `0e4480b3`
`feat(address): universal addresses; name:tag refs; cards under /tags/` on 2026-11-29.

Agency downloads that binary every publish job:

```yaml
RIG_CLI_URL: ${CI_API_V4_URL}/projects/slopkit%2Frig/packages/generic/rig/latest/rig-linux-x64
```

`.gitlab-ci.yml`, in this repository. Nothing about the download is versioned, so the grammar a job
speaks is whatever `main` built last.

## 4. A `0.x` version is allowed to move its contract

Semantic Versioning 2.0.0, <https://semver.org/>:

> Major version zero (0.y.z) is for initial development. Anything MAY change at any time.

The CLI moved from `0.4.291` to `0.5.1`. Under this rule the change is legitimate, and a consumer
that follows `latest` has to expect it. That is the argument for naming the change quickly, not for
pinning it: the same rule says the next minor may move it again.

## 5. The cost of an unpinned tool, stated by two supply-chain programs

OpenSSF Scorecard, `docs/checks.md` § Pinned-Dependencies,
<https://github.com/ossf/scorecard/blob/main/docs/checks.md>:

> This check tries to determine if the project pins dependencies used during its build and release
> process. A "pinned dependency" is a dependency that is explicitly set to a specific hash instead of
> allowing a mutable version or range of versions.

> The check works by looking for unpinned dependencies in Dockerfiles, shell scripts, and GitHub
> workflows which are used during the build and release process of a project.

GitHub Docs, "Secure use reference" (Actions security hardening),
<https://docs.github.com/en/actions/reference/security/secure-use>:

> Pin actions to a full-length commit SHA. Pin references to actions to a commit SHA in your
> workflow files.

Both programs treat a moving reference as a risk to be removed. Agency's recorded preference is the
opposite for `rig`: always publish against the current release, so a merge is never tested against a
CLI nobody runs. The spec keeps that preference and pays for it differently: the shape is asserted
offline, and a refused shape ends the run in one line instead of twenty-two.

## 6. Verify the contract where the two sides meet

Pact docs, "Introduction", <https://docs.pact.io/>:

> Contract testing is a technique for testing an integration point by checking each application in
> isolation to ensure the messages it sends or receives conform to a shared understanding that is
> documented in a "contract".

> A major advantage of this pattern is that only parts of the communication that are actually used by
> the consumer(s) get tested.

The consumer here is the publish script, the provider is the CLI, and the part of the contract that
matters is one string: the ref. A consumer-side test of that string is what Pact calls testing the
part the consumer actually uses. It costs nothing to run and it runs on every merge request, where
tonight's failure had no coverage at all.

## 7. What the trace already proves about the old run

Pipeline `18989` (push, 2026-11-29 21:04:19Z, sha `a1fe4cce`), job `publish-agents` `95379`:

```text
rig call: publish repo.slopkit.dev/agents/agency-developer@latest budget=900s grace=30s
rig call: publish repo.slopkit.dev/agents/agency-developer@a1fe4cce budget=900s grace=30s
```

Each call took 58 to 80 seconds and wrote a tag. Pipeline `19070` (push, 2026-12-02 23:18:24Z, sha
`46e60336`), job `publish-agents` `95775`: the same refs, 22 refusals, `freshness=red`, and the
registry still reporting `last-modified 2026-11-29T21:06:32Z` (developer) through `21:19:16Z`
(tester). Same script, same refs, different CLI. That is the whole difference between a green publish
and a red one.

## Sum

The CLI's contract changed on purpose, was released as a `0.5.x` minor, and the refs Agency builds
were on the old side of it. A consumer-side test of the ref string would have failed on the merge
request, and a one-line verdict would have named it on the default branch. Neither exists, so the
only signal was a red job with twenty-two identical lines and eleven stale images.

## 8. Probed again on 2026-12-03, against the binary the job downloads

The CLI the publish job pulls from `packages/generic/rig/latest/rig-linux-x64` answers
`rig --version` with:

```text
version: 0.5.1
built: 2026-11-30T06:20:39Z
commit: 6384ed6a6036db7581851864c4187fc633214ea0
```

The refusal and the accepted grammar, side by side:

```text
$ rig pull repo.slopkit.dev/agents/agency-developer@latest
error: invalid image 'repo.slopkit.dev/agents/agency-developer@latest' — tags use ':' (name:tag); '@' names a runner
$ rig pull repo.slopkit.dev/agents/agency-developer:latest
error: could not pull 'repo.slopkit.dev/agents/agency-developer:latest' from 1 candidate(s)
```

The second line is the registry client, reached only because the grammar parsed. So the fix is the
separator, and the CLI now names its own version in one command, which is what the trace header can
print.

The registry's tag cards were probed in the same pass:

```text
HEAD https://repo.slopkit.dev/agents/agency-developer@latest          → 200, last-modified Sun, 29 Nov 2026 21:06:32 GMT
HEAD https://repo.slopkit.dev/agents/agency-developer:latest          → 404
HEAD https://repo.slopkit.dev/agents/agency-developer/tags/latest     → 404
HEAD https://repo.slopkit.dev/layers/chromium@latest                  → 200, last-modified Thu, 26 Nov 2026 07:55:39 GMT
HEAD https://repo.slopkit.dev/layers/chromium/tags/latest             → 404
```

The `@` form stays: it is the only card address this registry answers, even though the CLI no longer
accepts `@` in a ref. The read-back and the publish speak different grammars, and the plan keeps them
apart instead of deleting the character everywhere. The ADR's `name/tags/<tag>` is not what
`repo.slopkit.dev` serves today.
