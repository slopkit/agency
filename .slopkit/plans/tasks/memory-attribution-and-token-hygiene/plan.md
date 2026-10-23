---
title: Attribute wiki writes to the agent, keep the PAT out of the clone, and fix the grant reconciler
status: "status::draft"
kind: task
spec: steward-memory-write-attribution
source_mr_iid: 77
split_from_mr_iid: 77
---
# Memory attribution, token hygiene, and the dead grant reconciler

Source: `.slopkit/specs/steward-memory-write-attribution/SPEC.md` (merged spec `!77`). Four items, one ship — small, three files in `src/memory/` plus a script, a job, and a token.

Order by priority: item 2 (P1), item 4 (P1), item 1 (P2), item 3 (P2).

## 1. Attribute the commit to the agent that asked (P2)

- `src/memory/repo.ts`: add a pure `memoryCommitIdentity(role?: KitRole): { name; email }` returning `kit-<role>` / `kit-<role>@slopkit.dev`, falling back to `kit-memory <kit@slopkit.dev>` when `role` is undefined. `commitAndPush` takes an optional `role` and commits with `-c user.name=… -c user.email=…` instead of a constant.
- Thread the role: `memoryWrite` (`src/memory/store.ts`) passes `opts.scope === "role" ? opts.role : undefined`; `append-timeline.ts` and the stub seed in `ensureMemoryRepoOnce` pass their role.
- `commitAndPush` returns `{ committed, sha?, attempts }`; `{ committed: false, attempts: 0 }` when the tree is clean, otherwise the short SHA from `git rev-parse --short HEAD`. `memoryWrite` forwards it and `MemoryWriteOutput` (`src/memory/core.ts`) carries `committed`, `sha`, `attempts`.
- No history rewrite: old commits stay `kit-memory`.

## 2. Keep the PAT out of the clone; retry a lost write (P1)

- `src/memory/repo.ts`: rewrite `origin` to `project.httpUrlToRepo` right after clone **and** unconditionally in `ensureMemoryRepoOnce` before the fetch, so a pre-existing workdir loses the `oauth2:<PAT>@` URL too.
- Use per-call askpass — a 0700 script in the repo's own temp dir that prints `process.env.GIT_MEMORY_PAT`, with `-c credential.helper= -c core.askPass=<script>` and `GIT_TERMINAL_PROMPT=0` — for both `fetch` and `push`. State the choice in the commit message. The token must appear in neither `.git/config` nor argv.
- Retry a transient push up to three times with `1s`/`3s`/`9s` backoff, re-running `pull --rebase` between attempts. A `non-fast-forward`/`rejected` exit is rebase-then-retry; anything else (5xx, timeout, reset, lockfile, 401/403) is a plain retry. Throw only after three failures, with the attempt count in the message. Report `attempts` in the result.

## 3. Fix the grant reconciler (P1)

- `.gitlab-ci.yml` `kit:ensure-identities`: give it a token that can read group variables — `GITLAB_TOKEN: $KIT_ADMIN_TOKEN` with a comment naming job `76018`'s `get var KIT_TOKEN_SCAFFOLDER: 403` as the reason. If that token cannot be minted, use the existing `$GITLAB_CLEANUP_TOKEN` instead and write down which was picked in the commit message.
- `scripts/ensure-agent-identities.ts`: wrap the per-identity loop so a 403 on `get var` prints the variable name **and** the token variable in use before exiting non-zero.
- No PAT rotation, no new grant, no change to `accessForRole`.

## 4. A read-only check that notices drift (P2)

- New `scripts/check-agent-access.ts` mirroring the other scripts (`GITLAB_TOKEN`, `GITLAB_HOST`, `--dry-run` no-op), exporting `diffAccess` for the test. Read the ladder from `GET /groups/<group>/members/all?per_page=100&page=N` — not the per-member form, which answers `user_id is invalid` — map usernames through `GET /users?username=…`, and compare against `accessForRole` (missing member or 404 project level → 0, not a throw). Exit non-zero on any mismatch.
- `.gitlab-ci.yml`: manual `maintenance` job beside `cleanup-projects`, default branch only, `allow_failure: true`, `GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN`.
- `src/skills/steward/SKILL.md`: one sentence under *Gather evidence* about reading the ladder as a list and the per-project level per user.

## Done when

- A `memoryWrite` to `roles/steward/daily/<date>.md` commits as `kit-steward <kit-steward@slopkit.dev>`; a write to `shared/index.md` stays `kit-memory`; a second identical write returns `committed: false`; the tool result carries the SHA and `attempts`. Covered in `src/memory/repo.test.ts`, `store.test.ts`, `tools.test.ts` through the injected `runGit`.
- `git -C .kit-memory config --list` holds no token line, including for a workdir cloned before the change; a push failing twice with 503 and succeeding third returns `attempts: 3`; a permanent 403 throws after three attempts.
- `scripts/check-agent-access.ts` against today's instance reports exactly one mismatch (`slopkit/kit-memory` 30 ≠ 40) and exits 1; after one `kit:ensure-identities` run it exits 0 with `kit-steward` at 40. If the token cannot be minted, the 403 names the variable and token and the spec records the grant stays at 30.
- `npm run check:types` and `npm test` pass.
