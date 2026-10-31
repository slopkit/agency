---
title: Attribute wiki writes to the agent, keep the PAT out of the clone, and fix the grant reconciler
status: "status::draft"
kind: task
spec: steward-memory-write-attribution
source_mr_iid: 77
split_from_mr_iid: 77
mr_iid: 79
---
# Memory attribution, token hygiene, and the dead grant reconciler

Source: `.slopkit/specs/steward-memory-write-attribution/SPEC.md` (merged spec `!77`). Size: small —
three files in `src/memory/` plus their tests, one new script, one manual job, one token variable and
one error message. No ACL change, no new role, no PAT rotation, no history rewrite.

Ship order is priority order: **2** (P1, PAT out of the clone + push retry), **4** (P1, dead
reconciler), **1** (P2, per-agent commit identity), **3** (P2, the check that proves 4). Items 2 and
1 touch the same two functions, so do them in one pass over `repo.ts` — the order above is which half
to get working first, not a separate commit each. The sections below use the spec's item numbers.

## Files

| File | Change |
|---|---|
| `src/memory/repo.ts` | askpass credential, retry loop, `memoryCommitIdentity`, `CommitResult`; `ensureMemoryRepoOnce` remote sanitisation |
| `src/memory/store.ts` | `memoryWrite` passes the owner role and forwards the commit result |
| `src/memory/core.ts` | `MemoryWriteOutput` grows `committed`, `sha`, `attempts` |
| `src/memory/append-timeline.ts` | passes its `role` to `commitAndPush` |
| `src/memory/repo.test.ts`, `store.test.ts`, `tools.test.ts`, `append-timeline.test.ts` | cover both identity branches, both commit branches, the retry, the remote rewrite, the forwarded fields |
| `scripts/check-agent-access.ts` *(new)* | read-only ladder diff; exports `diffAccess` |
| `scripts/check-agent-access.test.ts` *(new)* | `diffAccess` unit test with a stubbed fetch |
| `.gitlab-ci.yml` | `kit:ensure-identities` token + comment; new `kit:check-agent-access` job |
| `scripts/ensure-agent-identities.ts` | a 403 on `get var` names the variable and the token variable in use |
| `src/skills/steward/SKILL.md` | one sentence under *Gather evidence*: read the ladder as a list |

## Item 2 — Keep the PAT out of the clone; retry a lost write (P1)

New type in `repo.ts`, returned by `commitAndPush` and threaded to the tool:

```ts
export type CommitResult = {
  committed: boolean;
  sha?: string;   // short SHA of the commit that was pushed
  attempts: number; // pushes attempted; 0 when the tree was already clean
};
```

`commitAndPush` opts grow `role?: KitRole`.

**Remote rewrite.** In `ensureMemoryRepoOnce`, compute the plain URL once:

```ts
const plainUrl = project.httpUrlToRepo;
await runGit(["remote", "set-url", "origin", plainUrl], dir); // after clone
```

The `remote set-url origin <cloneUrl>` in the existing-checkout branch becomes the same `plainUrl`,
and — the part that is easy to miss — the rewrite runs **before the fetch on both paths**: after a
fresh clone, and at the top of the `else` branch for an existing checkout. A pre-existing workdir
keeps the `oauth2:<PAT>@` URL otherwise, and this is the only path that ever rewrites it.

**Per-call askpass.** The spec offers two shapes; take the first, askpass, because the remote-argument
variant puts the PAT in `ps` for the life of the push. Write the helper per network call, not once:

- `join(dir, ".git", "kit-askpass.sh")`, mode `0o700`, body `#!/bin/sh\nprintf '%s\\n'
  "$KIT_MEMORY_PAT"` (`printf`, not `echo`, so no trailing-flag surprises).
- **That one-line body is wrong, and the first implementation shipped it.** Git calls the helper
  more than once and the answers differ: prompt one is `Username for '<host>':`, prompt two is
  `Password for 'https://oauth2@<host>':`. Handing the PAT to both makes the token the URL userinfo —
  `https://<PAT>@host` — which is the `oauth2:<PAT>@` shape this task exists to remove, rebuilt in
  memory on every call. On `slopkit/kit-memory` that is a coin flip across accounts; one live
  `git ls-remote` failed with `HTTP Basic: Access denied` while a group-Reporter PAT happened to pass.
  The helper dispatches on the **prompt text** (not on a `get`/`create` verb — git does not pass one
  here):

  ```sh
  case "$1" in
    Username*) printf '%s\n' "oauth2" ;;
    *) printf '%s\n' "$KIT_MEMORY_PAT" ;;
  esac
  ```

  Verified with `git credential fill`, which prints `username=oauth2` / `password=<token>`, and
  with an `ls-remote` against the private repo that now exits 0. A test drives the helper body the
  way git does; one that only checks the file exists would not catch it.
- Also remove `~/.git-credentials` in the `finally`, beside the helper: with an unknown helper chain
  there is no reason to assume nothing persisted a credential.
- When the helper's directory had to be created (the clone points it at the parent dir), remove that
  empty `.git` afterwards too — leaving it makes git treat the parent as a bare repo root.
- Delete it after the call (success or throw) — a helper script left behind on a reused workdir with
  the token in it would recreate the problem in a different file.
- Prefix every network command with `-c credential.helper= -c core.askPass=<helper>` and run it with
  `GIT_TERMINAL_PROMPT=0`. Both matter: without `credential.helper=` an inherited helper can answer
  from a store, and without `GIT_TERMINAL_PROMPT=0` a missing helper hangs on a prompt in a session
  with no tty.
- Token reaches git through `process.env` (`KIT_MEMORY_PAT`, set in the child env for that call), never
  through argv. `defaultRunGit` already passes `process.env`; add an optional env overlay to it so the
  token is scoped to the call.
- **The prefix is what authenticates; the env var alone does nothing.** Git joins a URL's username and
  password slots only from *some* credential source, and `GIT_TERMINAL_PROMPT=0` makes its own prompt
  fail *before* any helper runs. So a bare `runGit` with `KIT_MEMORY_PAT` in env still answers
  `could not read Username`. Every network command must go through the one askpass wrapper — the
  rebase `pull`, the ensure-path `fetch`/`pull`, and the initial `clone` included. A test that only
  returns exit 0 cannot tell the difference; assert the `-c` prefix and the env on each call.

**Retry.** Replace the single rebase-and-retry with a loop over `attempts = 1..3` and backoff
`1s`, `3s`, `9s` between attempts:

- exit 0 → return `{ committed: true, sha, attempts }` with `sha` read from `git rev-parse --short
  HEAD` after a successful push.
- stderr matches `/non-fast-forward|rejected|fetch first/` → `pull --rebase origin <branch>`, retry.
  A failed rebase throws immediately (`memory push conflict; rebase failed` — that one is a real
  conflict, not transient).
- anything else (5xx, timeout, reset, lockfile, 401/403) → plain retry, no rebase.
- after the third failure throw ``memory push failed after 3 attempts: <stderr>``.

Keep the thrown messages greppable; the spec's "names the attempt count" is checked by a test, not by
reading the log.

**Clean tree.** `{ committed: false, attempts: 0 }` — no SHA key (`sha: undefined`), since there is no
commit to name. `memoryWrite` returns exactly what `commitAndPush` returned.

## Item 4 — Fix the grant reconciler (P1)

Two changes in `scripts/ensure-agent-identities.ts` and one in CI.

- **Token, picked now.** `$GITLAB_CLEANUP_TOKEN` — not a new `KIT_ADMIN_TOKEN`. It already exists, is
  already Owner-capable on the group (`cleanup-projects` relies on that), and minting a second
  Owner-capable secret for one manual job is a worse trade than reusing the one that is there. The
  job keeps a comment naming why: `get var KIT_TOKEN_SCAFFOLDER: 403` on jobs `76004`/`76016`/`76018`,
  and that the general group token cannot read group variables. If a human would rather have a
  dedicated `KIT_ADMIN_TOKEN`, that is a one-line change here — say so on the MR and it is a follow-up
  variable, not a redesign.
- **Legible 403.** In `getGroupVar`, on a non-404/non-200 status, throw with the variable and the
  token variable in use: `get var KIT_TOKEN_SCAFFOLDER: 403 (token variable: GITLAB_TOKEN; needs
  Owner or Maintainer on the group to read group variables)`. Keep the pre-existing message prefix
  (`get var <key>: <status>`) so the error still greps the same way.
- Same for `setGroupVar`'s `create var` / `update var` paths — a 403 there is the same cause, and
  today those read just as opaquely.

No PAT rotation, no grant change, and no edit to `accessForRole` beyond the read the check performs.

## Item 1 — Attribute the commit to the agent that asked (P2)

In `repo.ts`:

```ts
export function memoryCommitIdentity(role?: KitRole): { name: string; email: string } {
  if (!role) return { name: "kit-memory", email: "kit@slopkit.dev" };
  return { name: `kit-${role}`, email: `kit-${role}@slopkit.dev` };
}
```

`commitAndPush` commits with `-c user.name=<name> -c user.email=<email>` instead of the constants.
Threading:

- `memoryWrite` (`store.ts`): `role: opts.scope === "role" ? opts.role : undefined` — a shared page has
  no single owner and stays `kit-memory`. The scope is already the authority; do not parse the path.
- `append-timeline.ts`: passes `role: opts.role` (timeline entries belong to a role).
- the stub seed in `ensureMemoryRepoOnce`: passes `role: opts.role`.

`memoryWrite` now returns `{ path } & CommitResult`; `MemoryWriteOutput` in `core.ts` becomes
`{ path: string; committed: boolean; sha?: string; attempts: number; error: string }` and
`memoryWriteTool` forwards the three fields (`committed: false, attempts: 0` on the error path, so the
type stays total). No history rewrite: old commits stay `kit-memory`.

## Item 3 — A read-only check that notices drift (P2)

`scripts/check-agent-access.ts`, shaped like the other scripts in `scripts/` (`GITLAB_TOKEN` +
`GITLAB_HOST`, `--dry-run` makes no request and exits 0, `node --experimental-strip-types`):

- read the ladder from `GET /groups/<group>/members/all?per_page=100&page=N` until a short page — the
  per-member form answers `user_id is invalid`, which is the spec's evidence, and a list is the only
  reliable read.
- resolve each identity's numeric id through `GET /users?username=<u>` (we only have usernames;
  `AgentIdentity` carries no id).
- compare against `accessForRole` imported from `ensure-agent-identities.ts`: group level, then each
  declared project through `GET /projects/<enc>/members/all/<user_id>`. A missing member or a 404 is
  level 0, not a throw — "absent" is exactly the drift we want reported.
- pure `diffAccess(expected, actual)` returning the mismatch rows, exported for the test; `main()`
  prints one line per row (`kit-steward slopkit/kit-memory: have 30, want 40`), prints a count, exits 1
  when any row exists.
- it performs no writes: no `POST`/`PUT`/`DELETE` anywhere in the file.

CI: a manual `maintenance` job beside `cleanup-projects`, default branch, `allow_failure: true`,
`GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN` — reading members is all it needs, so it does not take the
stronger token item 2 gives the reconciler.

`src/skills/steward/SKILL.md`, under *Gather evidence*: one sentence — read the group ladder with
`GET /groups/<group>/members/all` and the per-project level with
`GET /projects/<path>/members/all/<user_id>`; the per-member group form does not answer.

## Tests

- `repo.test.ts`: commit author from `-c user.name` / `-c user.email` for a role and for no role; clean
  tree returns `committed: false, attempts: 0` without a push; success returns the short SHA and
  `attempts: 1`; 503/503/0 returns `attempts: 3`; three failures throws with `3 attempts`; a
  `rejected` exit rebases before the retry while a 503 does not; after `ensureMemoryRepo` the
  `remote set-url` arguments carry no `oauth2:` segment, on **both** the clone and the
  existing-checkout paths; no askpass file survives either path.
- `store.test.ts`: the injected `commitAndPush` receives `role: "developer"` for `scope: "role"` and
  `role: undefined` for `scope: "shared"`; the result carries the commit fields through.
- `append-timeline.test.ts`: `commitAndPush` receives the role.
- `tools.test.ts`: `memoryWriteTool` output carries `committed`, `sha`, `attempts`.
- `scripts/check-agent-access.test.ts`: `diffAccess` reports the steward/`kit-memory` 30-vs-40 row and
  nothing for a matching ladder; a missing member reads as 0.

`tools.test.ts` currently has one error-path test and a missing-token setup; keep that harness — the
forwarded-field test can go through `memoryWrite` with a stubbed `commitAndPush` rather than a live
repo, which is the cheapest place to assert the shape.

## Done when

- A `memoryWrite` to `roles/steward/daily/<date>.md` commits as `kit-steward
  <kit-steward@slopkit.dev>`; a write to `shared/index.md` stays `kit-memory <kit@slopkit.dev>`; a
  second identical write returns `committed: false`; the tool result carries `sha` and `attempts`.
- `git -C .kit-memory config --list` holds no token line — including for a workdir cloned before this
  change — and `remote.origin.url` is the plain HTTPS URL; a push failing twice with 503 and
  succeeding third returns `attempts: 3`; a permanent 403 throws after three attempts.
- `kit:ensure-identities` on the default branch either completes the identity loop without a 403, or
  fails naming the variable and the token variable in use.
- `scripts/check-agent-access.ts` against today's instance reports the drift it finds and exits 1;
  after one `kit:ensure-identities` run it exits 0. Today that is **two** rows, not one: the planned
  `slopkit/kit-memory` 30 ≠ 40 for `kit-steward`, plus `kit-operator slopkit: have 0, want 50` —
  `GET /users?username=kit-operator` answers `[]`, so that identity was never created. That second
  row is the same dead reconciler from a different angle and disappears when `kit:ensure-identities`
  runs; it is not a new problem.
- `npm run check:types`, `npm run lint`, `npm test` pass.

## Risks

- **Askpass on a stripped runner.** The helper is `/bin/sh`; if the runner image lacks it the push fails
  loudly rather than falling back to an unauthenticated one — check that the error, not a silent
  anonymous push, is what we see.
- **Existing test fixtures inject `runGit`.** The retry loop must keep the same call shape so the
  fixtures stay readable; the existing "retries push once after rebase" test only moves to `attempts`
  if the loop still issues exactly two pushes for that script.
- **Item 2's token is a judgement call.** `$GITLAB_CLEANUP_TOKEN` is the cheap answer; if it lacks
  Maintainer on `slopkit` the job still 403s, and the legible error is then the whole deliverable for
  that half — the spec already allows that outcome.
- **`diffAccess` reads live state.** A grant someone changes between the read and the assert makes the
  job flap. It is manual and `allow_failure`, so a flap costs a re-run, not a pipeline.

## Out of scope

No `accessForRole` change, no new role, no PAT rotation (`--rotate` stays a human decision), no
protected branch or push rule on `slopkit/kit-memory`, no history rewrite, no note in
`shared/index.md`, no new secret.
