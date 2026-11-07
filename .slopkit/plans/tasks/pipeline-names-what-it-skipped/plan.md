---
title: The default-branch pipeline prints one line naming the tests it skipped and why
status: "status::draft"
kind: task
parent: record-that-does-not-outlive-the-work
spec: steward-proofs-that-outlive-their-subject
source_mr_iid: 140
split_from_mr_iid: 140
mr_iid: 143
---
Spec: `.slopkit/specs/steward-proofs-that-outlive-their-subject/SPEC.md` item 3 (spec MR !139). Epic: `.slopkit/plans/epics/record-that-does-not-outlive-the-work/plan.md`, Task B. Starts from `main`; nothing blocks it, and nothing here overlaps Task A's files.

**Outcome:** every default-branch non-schedule pipeline prints exactly one `scope:` line saying whether integration tests were expected or skipped, and why. The job never goes red.

**Defect it fixes.** `16644` (`7289f5b7`, 11-05 07:35) is the only successful `main` push pipeline in the window and it ran `kit:assert-secrets`, `deploy` and `wait` and nothing else — no `test-node`, no `test-integration-main`. It cannot be told apart from a pipeline that decided nothing needed testing. The rules explain it (`test-integration-main`, `.gitlab-ci.yml:266`): `changes: *code_changes` against a diff the trace does not show.

**The decision.** `.gitlab-ci.yml:246`/`:252` already choose not to red on an absent expensive half, and this task keeps that: a docs-only `main` is allowed to be green, and the skip becomes legible. A red on every docs merge teaches people to ignore red. The alternative — docs-only `main` must not be green — needs a follow-up spec replacing the rule, not this change.

**Files:** `.gitlab-ci.yml`, new `scripts/report-pipeline-scope.ts`, new `scripts/report-pipeline-scope.test.ts`, `docs/maintenance-checks.md`.

## B1. The job

`.gitlab-ci.yml`, beside the other maintenance jobs (`stalled-merges`, `:411`):

```yaml
# Every main push, scheduled or not, says which half of the pipeline its rules
# allowed to skip and why — one `scope:` line, green in every outcome.
pipeline-scope:
  extends: .test_node
  stage: maintenance
  # Reads GitLab, not this pipeline: no deploy, no live run to wait for.
  needs: []
  variables:
    GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN
    GITLAB_HOST: gitlab.techtailors.net
  script:
    - node --experimental-strip-types scripts/report-pipeline-scope.ts
  rules:
    - if: $CI_COMMIT_BRANCH == $CI_DEFAULT_BRANCH && $CI_PIPELINE_SOURCE != "schedule"
      when: always
    - when: never
```

- `rules` mirrors `kit:assert-secrets` (`:470`): default branch, non-schedule. The trailing
  `when: never` keeps the job off MR and schedule pipelines, where `$CI_COMMIT_BRANCH` is empty or
  the source is `schedule`.
- `when: always` on that rule is what makes it run on the very pushes whose other jobs were
  skipped — the point. It also means a red `test-node` still prints the line.
- `stage: maintenance` matches `stalled-merges`; `needs: []` means it does not queue behind `deploy`.
- `GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN` matches `stalled-merges` and `kit:assert-secrets`. The
  job cites `.gitlab-ci.yml` and git history from *this* repo, and so do those two.
- Accepted cost: `npm ci` via `.test_node` on every code merge to `main`; that push already runs
  `test-node`. A lighter `image:` without the npm install is the fallback if the added minutes
  matter, not the starting point.

## B2. `scripts/report-pipeline-scope.ts`

Same shape as `scripts/cleanup-projects.ts` (the established script shape: exported `main` taking
`{ args, env, fetchImpl, log, logError }`, an `if (import.meta.main)` footer). Plain `fetch` with a
`PRIVATE-TOKEN` header and `AbortSignal.timeout(30_000)`, not `GitLabClient` — the client is
MR-scoped (`projectPath`) and this needs compare and merge-base endpoints plus injectable fetch for
the test. `GITLAB_PROJECT_ID || CI_PROJECT_ID`; a missing token or project means no line and exit 0
(see B4 on why silence there is not the failure mode this checks for).

Flow:

1. **`from`.** `CI_COMMIT_BEFORE_SHA` when present, non-empty, and not all zeroes (a first push to a
   branch sends 40 zeros). Otherwise
   `GET /projects/:id/repository/merge_base?refs[]=<CI_DEFAULT_BRANCH>&refs[]=<CI_COMMIT_SHA>`,
   read `id`. A force-push and a normal push take one code path; a merge-base failure lands in the
   `unknown (compare failed: …)` line, not a throw.
2. **Compare.** `GET /projects/:id/repository/compare?from=<from>&to=<CI_COMMIT_SHA>&per_page=100`;
   collect `diffs[].new_path` and `diffs[].old_path` into one `Set`. GitLab caps `/compare` at 100
   diffs in practice; a `diff_refs`-only push is not paginated here, and a truncated list can only
   under-report code paths (see risks).
3. **Anchor.** `loadCodeChangeGlobs(root)` reads `.gitlab-ci.yml` at the repo root of the
   *pipeline's* checkout (`CI_PROJECT_DIR`), not through the API: the rules that run in this pipeline
   are the file in this pipeline. Scanner: find the line matching `&code_changes` (anchor
   `changes: &code_changes`, `:111`), then take following lines that are `- <glob>` list items at a
   deeper indent (here 8 spaces), stopping at the first non-list-item line (`:131`, the next
   `- if:`). Strip a trailing `-quoted glob`. Returns `null` on any surprise: no anchor line, no
   anchor body, zero globs, unreadable file.
4. **Match.** A small glob matcher, not a dependency: `**` crosses `/` segments, `*` and `?` stay
   inside one, everything else is literal. `src/**/*` must match `src/index.ts` (the `**/` matches
   zero segments) and `src/tools/core/x.ts`; `*.md` must *not* match `docs/x.md`; `package.json` and
   `.gitlab-ci.yml` match exactly. This is the one place a silent bug would print the wrong word, so
   the test table in B4 covers the four shapes the anchor actually contains.
5. **Print exactly one line**, then exit 0 whatever it says:
   - `scope: source=push from=<sha> to=<sha> files=<n> code_paths=<k> integration=expected`
   - `… integration=skipped (no code_changes path in <n> files)`
   - `… integration=unknown (compare failed: <message>)` or
     `integration=unknown (anchor not found)`. One word for both halves means a reader never guesses
     which broke; the message says which. `<sha>` is shortened to 8 characters, as GitLab traces do.

Exported for the test: `main`, `renderScope(input)` (pure line builder),
`parseCodeChangeGlobs(yaml: string): string[] | null`, and `matchesAnyGlob(path, globs)`.

## B3. One sentence in the rule comment

The `test-integration-main` rule comment (`:258`) gains one sentence recording the decision:
a docs-only `main` is green on purpose, and `pipeline-scope` names the skip on every push.

## B4. Tests

`scripts/report-pipeline-scope.test.ts` (vitest picks up `scripts/**/*.test.ts`), stubbing `fetchImpl`
and passing the ci file as a string — no real network, no real file system read in the unit test:

- **The three lines.** `expected` (a `src/tools/new.ts` diff), `skipped` (a `docs/x.md`-only diff),
  `unknown (compare failed: 403 Forbidden)` on a non-ok compare.
- **Zero-sha push.** `CI_COMMIT_BEFORE_SHA` all zeroes makes exactly one extra call to
  `repository/merge_base` and the line reports the merge-base sha as `from`.
- **Anchor.** `parseCodeChangeGlobs` on the real `&code_changes` block returns the globs up to
  `:131` and not the `- if:` rule after it; on a file without the anchor it returns `null` and
  the printed line is `integration=unknown (anchor not found)`.
- **Glob table.** `src/**/*` vs `src/index.ts` and `src/a/b.ts`; `docs/**/*` vs `docs/a/b.md`;
  `*.md` rejects `docs/a.md`; `package.json` and `.gitlab-ci.yml` exact.
- **Exit.** Every case returns exit 0 (`main`'s return value / `process.exitCode` stays 0).

**Docs (one row plus a short section).** `docs/maintenance-checks.md` is the page that answers "what
runs on `main` and what does a line in the trace mean". It gains a `pipeline-scope` row in the table
and a section under it: the three line shapes, and that `unknown` is green by design. A job nobody
knows is green-only is a job someone escalates as a defect.

**Done when:** `pipeline-scope` runs on a default-branch non-schedule pipeline and prints one
`scope:` line; a docs-only push prints `integration=skipped (…)`; a compare failure prints
`integration=unknown (…)` and exits 0; `npm test`, `npm run lint` and `npm run check:types` pass;
the next green `main` pipeline names what it skipped.

## How to verify

```bash
npm test -- scripts/report-pipeline-scope.test.ts
GITLAB_HOST=gitlab.techtailors.net GITLAB_TOKEN=… GITLAB_PROJECT_ID=… \
CI_COMMIT_SHA=$(git rev-parse HEAD) \
CI_COMMIT_BEFORE_SHA=$(git rev-parse HEAD~1) CI_DEFAULT_BRANCH=main \
  node --experimental-strip-types scripts/report-pipeline-scope.ts
```

A local run prints one `scope:` line; on the first `main` push after merge the job trace carries it.

## Risks and what keeps them small

- **Truncated compare.** `/compare` returns at most 100 diffs; a push touching more can omit a code
  path and print `skipped` for a push that did touch code. Rare on `main` here and the line still
  names its own evidence (`files=<n>`), so the reader can see the truncation. If it bites, the next
  step is `last_change_on_branch`/per-glob compare, not pagination of a truncated endpoint.
- **Anchor parsing drift.** The scanner is a heuristic; if it ever yields nothing the line says
  `unknown (anchor not found)` — still legible, still green, and the failure mode is a vague line,
  never a false claim of `expected`.
- **`npm ci` on every `main` merge.** Accepted above; the fallback is a bare `node:26` image.
- **A green job that says nothing.** A missing token or project id prints nothing, not `unknown`.
  The token is the same one `stalled-merges` already requires on `main`, so "the job has no token" is
  a condition other checks already catch, and inventing a second `.env` guard for it is scope.
