# Checks: lint and typecheck

Both static checks run through oxlint. There is no `tsc` step and no ESLint config.

| Command | What it runs | What it covers |
| --- | --- | --- |
| `npm run lint` | `oxlint --type-aware` | Correctness rules plus the rules in `.oxlintrc.json` |
| `npm run check:types` | `oxlint --type-aware --type-check` | The same lint plus type-sensitive rules from `oxlint-tsgolint` |
| `npm test` | `vitest run` | Unit tests |

`check:types` is the superset, so run it before pushing. `lint` is the faster inner loop.

CI runs both in the `test-node` job of `.gitlab-ci.yml`, along with `npm ci` and `npm test`. A
finding on either command fails that job.

## Rules that carry a decision

`.oxlintrc.json` holds the whole config. Defaults do the rest.

Constructor parameter properties are an error. The CLIs run
under `node --experimental-strip-types`, which erases types without transforming them, so a
parameter property would never assign the field. Write the field and the assignment out.

An async callback nobody awaits fails the build. `no-floating-promises`, `require-await`,
`no-misused-promises` and `unbound-method` are all on. Test files turn off `require-await` and
`unbound-method` for async Vitest mocks.

`no-base-to-string` is off. GitLab webhook payloads arrive as `Record<string, unknown>` and
`String()` coercion is the normalizer we want there, so `escape` and template interpolation need no
casts. `no-explicit-any` and `ban-ts-comment` are off as well. `no-empty` allows an empty `catch`,
for probes where failing is the answer.

`ignorePatterns` skips `node_modules/`, `dist/` and the built `gitlab-overlay/overlay/`.

## Rules the linter cannot check

Some duplicates pass every rule, so they are kept in one file by hand rather than by CI.

| Concern | One home | Enforced by |
| --- | --- | --- |
| Caught-value text | `src/errors.ts` — `errorMessage` | Review |
| GitLab URL and token precedence | `src/gitlab/env.ts` | Review |
| GitLab REST call shape | `src/gitlab/http.ts` | Review |
| Running a child process | `src/util/process.ts` — `runProcess` | Review |
| Tool names, descriptions, enums | `src/tools/metadata.ts` | Review |

Reach for the shared module before writing the `instanceof Error ? x.message : String(x)` chain, a
second `https://${GITLAB_HOST}/api/v4` fallback, or a copy of a tool description. Tool text in two
frameworks is the common case: the Flue wrappers and the OpenCode adapters build their own schemas
but import the same strings, and the OpenCode side reaches them through the
`@slopkit/agency/tools/metadata.ts` export.

The operator's OpenCode process also needs some of these files. It loads a copied tree rather than
`src/`. `layers/operator-kit/default.nix` lists each file under
`.opencode/kit/…`, and its flake check fails when an adapter imports a file that is not there. A new
shared module imported by an adapter needs an entry in that list in the same commit.

`runProcess` rejects on a spawn failure, so a missing binary surfaces as a rejected promise instead
of an unhandled `error` event. Callers see the rejection; nothing crashes the process.

## Typecheck scope

oxlint's type-aware mode resolves the project through `tsconfig.json`. Its `include` list is the
typecheck boundary: `src/**`, `relay/**`, `scripts/**`, `db.ts`, `flue.config.ts`,
`vitest.config.ts` and `tests/**`. A file outside the list is linted for syntax rules but not
typechecked, so a new top-level TypeScript entrypoint goes into `include` in the same commit.
`tsconfig.json` still sets `strict` and `noEmit`; nothing runs `tsc`, but the file defines the
scope.

## Changing the gate

Edit `.oxlintrc.json`, not a flag list in `package.json`. Both scripts read the same config, so a
rule added there applies to `lint` and `check:types` together.

A dependency change that touches `package-lock.json` needs a matching `npmDepsHash` refresh in
`layers/agency/default.nix` and `layers/operator-kit/default.nix`, in the same commit. Get that
wrong and the Nix build of the agent images fails long before a check runs.

## Why oxlint

The native binary replaces ESLint plus `typescript-eslint`, and `oxlint-tsgolint` adds the
type-sensitive half. Locally, lint and typecheck went from about three seconds combined to under
one. `node_modules` has fewer files but takes more disk, because both tools ship native binaries.
