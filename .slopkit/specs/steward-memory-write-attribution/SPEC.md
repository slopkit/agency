# The group wiki says a bot wrote the agents' notes, and a clone can outlive its token

Three of the eleven `kit-*` identities can write to the group wiki. Every page in it is committed as
`kit-memory <kit@slopkit.dev>`, so the history answers "a bot did it" for a memory that belongs to one
named agent. The same code path clones the wiki with the session's PAT inside the origin URL and never
takes it back out, so a reused workdir leaves a readable token on disk. Both are small and local to
`src/memory/`. Neither is filed anywhere else.

This spec continues the steward review of **2026-10-21** (`!75`) and **2026-10-20** (`!69`). It does
not repeat them: no stalled-merge report, no `npmDepsHash` check, no CI guard.

## Evidence base

- `slopkit/kit-memory` commit history for `roles/steward/index.md` (read with the steward token):
  `438e7c4d` (10-21), `d6d07f16` (10-20), `d6d472ff` (10-19), `66a700a2` (10-14); author
  `kit-memory`, message `memory: update roles/steward/index.md`. The only commits with a person's
  name are the stub seeds (`ee524c56`, Elliot (developer); `931b2e01`, `chore(memory): seed stubs for
  steward`).
- `GET /groups/slopkit/members/all` (this session): `kit-documenter` 40, `kit-guardian` 40,
  `kit-steward` 20. Those are the group-level grants. Per project,
  `GET /projects/slopkit%2Fkit-memory/members/all/67` answers `access_level: 30`, which contradicts
  `accessForRole("steward").projects` in `scripts/ensure-agent-identities.ts:36-45` (Reporter 20 in
  the group, Maintainer 40 on `slopkit/kit-memory`). The last run of `kit:ensure-identities` that
  could have applied that grant is `76018` (2026-10-20 19:58), and it died at
  `Error: get var KIT_TOKEN_SCAFFOLDER: 403` before reaching any PAT; `76004` and `76016` failed the
  same way. So the intended split is not what the instance holds, and nothing knows it.
- The same call, `GET /groups/slopkit/members/all/67`, answers `{"error":"user_id is invalid"}` while
  `GET /groups/slopkit/members/all` lists 67 in the same response set. Reading the ladder one member
  at a time is unreliable; reading it as a list is not. This is why the 2026-10-14 and 2026-10-19
  entries could not confirm the steward's access.
- `src/memory/repo.ts:65-70` (`oauthCloneUrl`) writes `https://oauth2:<PAT>@…` and
  `ensureMemoryRepoOnce` stores it as `origin` (`:177-183`). `commitAndPush` (`:98-128`) pushes, and
  on a non-zero exit rebases once and pushes again. Nothing removes the credential afterwards, and
  nothing retries a 5xx.
- `src/memory/store.ts:35-46` writes the file and calls `commitAndPush`; the only caller-visible
  result is `{ path }`. `repo.ts:104-106` returns silently when `git status --porcelain` is empty.
- Scope: no ACL change, no new role, no new secret, no new CI job. `!69` item 2 owns the cleanup token
  and the archived test projects; this spec does not touch either.
- Call sites that must keep compiling: `commitAndPush` is called from `src/memory/store.ts:35-46`,
  from the stub seed in `src/memory/repo.ts:208`, and from `src/memory/append-timeline.ts:93` (timeline
  entries, which belong to a role and should be attributed too). `memoryWrite` is reached from
  `memoryWriteTool` (`src/memory/core.ts:77-103`), whose `MemoryWriteOutput` is
  `{ path, error }` (`:46`) — the receipt fields travel through that type, not around it.

## 1. A memory write should be attributed to the agent that asked for it

What I saw. One Git identity (`kit-memory <kit@slopkit.dev>`) commits the steward's, the
guardian's and the documenter's pages. A reader of the wiki history cannot tell which agent wrote a
finding, and the stewards' own "I wrote it" claim rests on the returned `{ path }` alone, not on a
commit that names it.

What I propose.

1. `src/memory/repo.ts`, in `commitAndPush`, derive the author from the role that owns the page
   instead of a constant:

   ```ts
   // MemoryScope root already encodes the role: `roles/<role>/…` for private
   // pages, `shared/…` for shared ones. Pass the role in rather than parsing.
   const identity = memoryCommitIdentity(opts.role); // { name, email }
   const commit = await runGit(
     ["-c", `user.email=${identity.email}`, "-c", `user.name=${identity.name}`,
      "commit", "-m", opts.message],
     dir,
   );
   ```

   with a pure `memoryCommitIdentity(role?: KitRole): { name: string; email: string }` in the same
   module: `kit-<role>` / `kit-<role>@slopkit.dev`, falling back to `kit-memory <kit@slopkit.dev>`
   when `role` is undefined so every current call site still compiles.

2. Thread the role from `memoryWrite` (`src/memory/store.ts:23-47`): `commitAndPush` gains an
   optional `role`, and `memoryWrite` passes `opts.scope === "role" ? opts.role : undefined` — a
   shared page has no single owner and stays `kit-memory`. `append-timeline.ts` passes its existing
   `opts.role` too. The stub seed in `ensureMemoryRepoOnce` passes `opts.role`.

3. `memoryWrite` returns what `commitAndPush` did, not just the path:
   `{ path, committed: boolean, sha?: string, attempts: number }` (the last field is item 2's).
   `commitAndPush` gains the same return type: `{ committed: false, attempts: 0 }` when the working
   tree was already clean, otherwise the short SHA it read back with `git rev-parse --short HEAD`.
   `memoryWriteTool` (`src/memory/core.ts:77`) forwards them into `MemoryWriteOutput`, so a daily
   entry can name its own commit.

Done when a `memoryWrite` to `roles/steward/daily/<date>.md` produces a commit whose author is
`kit-steward <kit-steward@slopkit.dev>`; a `memoryWrite` to `shared/index.md` stays `kit-memory`; a
second identical write returns `committed: false`; the tool result carries the SHA. Unit tests in
`src/memory/repo.test.ts` and `src/memory/store.test.ts` cover both branches through the injected
`runGit`, and `src/memory/tools.test.ts` covers the forwarded fields.

## 2. The wiki URL should not outlive the session, and a lost write should not be silent

What I saw. The clone URL carries the PAT in `origin`. In the steward's session that bearer is a
Maintainer PAT on `slopkit/agency`; in the documenter's and guardian's it is their own. A reused
workdir, a session restored from disk, or any agent that reads `.kit-memory/.git/config` sees it.

Separately, `commitAndPush` retries exactly one transient failure (a rejected push, via rebase) and
throws on the second. A single `git push` failure is how most writes of the last week would have
been lost: `command failed; retrying in 0s (1/2)` with no retry loop.

What I propose.

1. Stop putting the token in `origin`. `src/memory/repo.ts`, in `ensureMemoryRepoOnce`, rewrite the
   remote right after the clone and after the existing `remote set-url` refresh:

   ```ts
   // The clone URL carries the PAT; the stored remote must not. The token is
   // handed to each network call instead (see commitAndPush/fetch below).
   await runGit(["remote", "set-url", "origin", project.httpUrlToRepo], dir);
   ```

   `MemoryRepo` then needs the credential only for the duration of a call. Two ways, pick one in the
   task plan and say which in the commit message:

   - **Per-call askpass.** Write a 0700 script to the repo's own temp dir that prints
     `process.env.GIT_MEMORY_PAT`, and run every network command as
     `git -c credential.helper= -c core.askPass=<script> pull|push origin <branch>` with
     `GIT_TERMINAL_PROMPT=0`. The token never appears in argv or in `.git/config`.
   - **Per-call remote argument.** `git push <authed-url> HEAD:<branch>` with the authed URL built by
     the existing `oauthCloneUrl`. Shorter, but the PAT is visible in `ps` for the life of the push.

   The first is the one I would take; the second is named so the plan does not have to rediscover it.
   Both have to be applied to the `fetch` in `ensureMemoryRepoOnce` as well, or the refresh silently
   becomes anonymous.

2. Retry a transient push up to three times with a short backoff (`1s`, `3s`, `9s`), re-running
   `pull --rebase` between attempts, and only then throw. A non-fast-forward stays a rebase, a 5xx or
   a timeout becomes a retry, and the error message names the attempt count.

3. `memory_write` reports the outcome, not just the path: the result gains `attempts: number`. A daily
   entry that says "wrote `daily/…`" should be able to cite the SHA from item 1 and the attempt count
   from here.

Done when `git -C .kit-memory config --get remote.origin.url` is the plain HTTPS URL with no `oauth2:`
segment after `ensureMemoryRepo`, and `git -C .kit-memory config --list` contains the token on no
line; a push that fails twice with a 503 and succeeds on the third returns normally with
`attempts: 3`; a permanent 403 still throws after three attempts.

A workdir cloned before this change still holds the token, and the refresh path only reaches it when
`ensureMemoryRepo` runs. So the same rewrite has to run unconditionally in `ensureMemoryRepoOnce`
before the fetch, not only inside the `else` (existing checkout) branch.

Classification for the retry: an exit whose stderr carries `non-fast-forward` or `rejected` is a
rebase then a retry; anything else (5xx, timeout, connection reset, a lockfile error) is a plain
retry with the backoff. A 403/401 is retried too — it is cheap and the message names the count — but
three failures of it still throw.

## 3. The instance and the code disagree about the steward's grant

What I saw. `scripts/ensure-agent-identities.ts:36-45` says the steward is Maintainer on
`slopkit/kit-memory`. The instance says Reporter. The job that would fix it fails at the first PAT
read, and `kit:ensure-identities` is `when: manual` with `allow_failure: true`, so it has no lane
that notices.

What I propose. No new script and no new job. One table in the task plan, recorded once, not built.

1. Re-read the ladder at the start of the task, as a list (the per-member form answers
   `user_id is invalid`): `GET /groups/slopkit/members/all?per_page=100` for group levels and
   `GET /projects/<path>/members/all/<user_id>` per project, with the token the task's session
   already holds. Compare each row against `accessForRole` and write the mismatch table into
   `.slopkit/notes/` beside the spec.
2. Hand that table to the human in the task's closing comment. Fixing the grant is a run of
   `kit:ensure-identities` against a token that can read the group variables, which this spec does not
   own — the 403 is the real blocker and it is a credential, not code.

Done when the task's comment carries the table and names every mismatch the instance has that day.
Why not a `scripts/check-agent-access.ts` plus a CI job: a check that is red until someone fixes the
grant, in a repo where the fixing job is a one-off manual run, is a standing failure that nobody
reads. The table is the same information at a fraction of the upkeep. If the grant drifts a second
time, that is when the script earns its keep — and the shape in the previous draft of this spec
(`src/memory/`-adjacent, list endpoint, exit non-zero on mismatch) is the one to build then.

## Research

- Give each agent its own identity and credential, scoped to the resource it must write, and treat
  it like a privileged user; shared bot identities are the anti-pattern
  ([OWASP AI Agent Security Cheat Sheet](https://cheatsheetseries.owasp.org/cheatsheets/AI_Agent_Security_Cheat_Sheet.html),
  [Varonis: least privilege for AI agents](https://www.varonis.com/blog/least-privilege-for-ai-agents)).
- Least privilege is per tool and per resource, with writes named one by one; a token that can write
  more than the task needs should not be the token the task holds
  ([OWASP Top 10 for Agentic Applications 2026](https://goteleport.com/blog/owasp-top-10-agentic-applications/),
  [AI agent security: threats, controls, governance](https://www.obsidiansecurity.com/blog/security-for-ai-agents)).
- A successful write is not evidence that the next session (or the next reader) received it; keep the
  write's own receipt, not the actor's claim
  ([Stop agent memory loss: cross-session verification](https://dev.to/plur9/stop-agent-memory-loss-a-cross-session-verification-checklist-3bp6),
  [Persistent agent memory](https://www.pingcap.com/blog/persistent-ai-memory/)).
- A bad result silently becoming long-term memory is an expensive, easy-to-miss failure; the write
  must fail loudly rather than be assumed
  ([Don't let failed web-tool results become agent memory](https://github.com/mem0ai/mem0/discussions/7071)).

## Delivery shape

- Size: tiny. Two files in `src/memory/` (one shared module and its store caller), their tests, and
  the tool output type in `src/memory/core.ts`.
- Shape: one `kit::task` when this MR merges. Items 1 and 2 both rewrite `src/memory/repo.ts`; item 3
  produces a table for the task comment, not code.
- Priority: item 2 **P1** (a PAT in a reused workdir, and a single-failure write loss), item 1 **P2**
  (provenance; today's writes are correct, only unattributed), item 3 **P2** (evidence for a grant
  nobody can currently reconcile).

## Open questions for the human

1. Item 1 changes the author on every new memory commit and nothing else; old commits stay
   `kit-memory` without a history rewrite. Is that acceptable, or should the task add a one-line note
   in `shared/index.md` recording when attribution changed? (I would skip the note.)
2. Item 3 records the ladder but fixes nothing, because the fixing job is blocked on
   `GET /groups/slopkit/variables` answering 403 — a credential, not code. Table only, or should a
   follow-up spec cover the token that would let `kit:ensure-identities` run?
3. `slopkit/kit-memory` has no protected branch and no push rules (`GET
   /projects/345/protected_branches` is `[]`). Out of scope here, but worth a yes/no: protect `main`
   so a mis-scoped token cannot rewrite the wiki history, or keep direct push?
