---
mr_iid: 77
---

# The group wiki says a bot wrote the agents' notes, and a clone can outlive its token

Three of the eleven `kit-*` identities can write to the group wiki. Every page in it is committed as
`kit-memory <kit@slopkit.dev>`, so the history answers "a bot did it" for a memory that belongs to one
named agent. The same code path clones the wiki with the session's PAT inside the origin URL and never
takes it back out, so a reused workdir leaves a readable token on disk. Both are small and local to
`src/memory/`. Neither is filed anywhere else. A third thread — the job that reconciles the
agents’ grants cannot read the token it needs — came out of item 3’s evidence and is carried here as
item 4, so the fix and the reason it is blocked ship together.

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

## 3. A ladder that is read as a list is a check, and the instance disagrees with the code

What I saw. `scripts/ensure-agent-identities.ts:36-45` says the steward is Maintainer on
`slopkit/kit-memory`. The instance says Reporter. The job that would fix it fails at the first PAT
read, and `kit:ensure-identities` is `when: manual` with `allow_failure: true`, so it has no lane
that notices. Item 4 repairs the job; this item is the lane that notices.

What I propose. One read-only check, no grants:

1. New `scripts/check-agent-access.ts`, mirroring the existing scripts’ shape
   (`GITLAB_TOKEN`, `GITLAB_HOST`, `--dry-run` no-op), exported `diffAccess` for the test:

   ```ts
   const members = await api("GET", `/groups/${GROUP}/members/all?per_page=100&page=${page}`);
   const byUser = new Map(members.map((m) => [m.id, m.access_level]));
   // AgentIdentity carries no numeric id; `GET /users?username=…` is the one lookup.
   const userId = new Map(await Promise.all(AGENT_IDENTITIES.map(async (id) =>
     [id.username, (await api("GET", `/users?username=${id.username}`))[0]?.id ?? -1] as const)));
   // Per-project grants are only meaningful where accessForRole declares one.
   for (const id of AGENT_IDENTITIES) {
     const want = accessForRole(id.role);
     const got = byUser.get(userId.get(id.username) ?? -1) ?? 0; // missing → 0, not a throw
     if (got !== want.group) report(id, "group", got, want.group);
     for (const [project, level] of Object.entries(want.projects)) {
       const got = await projectMemberLevel(project, userId.get(id.username)); // 404 → 0
       if (got !== level) report(id, project, got, level);
     }
   }
   ```

   It reads the ladder from the list endpoint, because the per-member form answers
   `user_id is invalid` (see Evidence base). It exits non-zero when any row mismatches.

2. `.gitlab-ci.yml`, in `stage: maintenance` beside `cleanup-projects`, manual on the default branch
   like the other `kit:ensure-*` jobs, `allow_failure: true`, `GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN`
   — reading members is all it needs, so it does not take item 4’s stronger token.

3. One sentence in `src/skills/steward/SKILL.md` under *Gather evidence*: "Read the group access
   ladder with `GET /groups/<group>/members/all` and the per-project level with
   `GET /projects/<path>/members/all/<user_id>`; do not expect the per-member group form to answer."

Done when, run against today’s instance, the script reports exactly one mismatch (`kit-steward`
group 20 is expected 20 and passes; `slopkit/kit-memory` 30 ≠ 40 fails) and exits 1; after item 4’s
job runs once, it exits 0. The check changes no membership.

## 4. The grant reconciler cannot read the group variables it is meant to check

What I saw. `kit:ensure-identities` (`.gitlab-ci.yml:343-354`) runs as
`GITLAB_TOKEN: $GITLAB_GROUP_ACCESS_TOKEN` and dies at `get var KIT_TOKEN_SCAFFOLDER: 403`
(`76018`, `76004`, `76016`). `getGroupVar` (`scripts/ensure-agent-identities.ts:274-288`) is the first
call that needs group Owner or Maintainer on the group; everything before it — users, avatars, group
membership — passes with a lesser token. So the ladder in `accessForRole` (`:36-45`) has not been
applied since 2026-10-20, which is exactly the drift item 3 records.

The second half is a design seam, not a permission. `ensurePat` (`:314-350`) deliberately refuses to
rotate an existing `KIT_TOKEN_<ROLE>` unless `--rotate` is passed, and `deploy.nix:36-47` reads those
nine variables to build the relay env. So a re-run of the job keeps today’s PATs — that part is
already right.

What I propose. No new secret and no token re-scope.

1. Give the job a token that can actually read the group variables, and say why in the job:
   `GITLAB_TOKEN: $KIT_ADMIN_TOKEN` (a group access token with `api` + `owner` on `slopkit`), with a
   comment naming the 403 as the reason. If the human would rather not mint one, the item’s fallback is
   the existing `$GITLAB_CLEANUP_TOKEN` — same shape, already used by `cleanup-projects` — and the task
   plan picks one and writes down which.
2. Make the failure legible instead of silent: `main()` wraps the per-identity loop so a 403 on
   `get var` prints the variable name and the token variable in use before exiting non-zero. Today the
   message names only the key.
3. Nothing else. No PAT rotation, no new grant, no change to `accessForRole`.

Done when a manual run of `kit:ensure-identities` on the default branch completes the identity loop
without a 403, and item 3’s check exits 0 — `kit-steward` 40 on `slopkit/kit-memory`,
matching `accessForRole`. If the token cannot be minted, the item is done when the 403 message names
the variable and the token, and the spec records that the grant stays at 30.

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

- Size: small. Three files in `src/memory/` (`repo.ts`, `store.ts`, `core.ts`) plus their tests, one
  new read-only script `scripts/check-agent-access.ts`, one manual `maintenance` job, and a token on
  `kit:ensure-identities`.
- Shape: one `kit::task` when this MR merges. Items 1 and 2 rewrite the same module and cannot be
  separated without two agent loops for one file; item 3 is a small read-only script whose job is a
  copy of the `kit:ensure-*` jobs around it; item 4 is two lines of `.gitlab-ci.yml` plus an error
  message. Four items, one ship.
- Priority: item 2 **P1** (a PAT in a reused workdir, and a single-failure write loss), item 4 **P1**
  (the reconciler is dead, so every grant in `accessForRole` is unverified), item 1 **P2**
  (provenance), item 3 **P2** (the check that shows item 4 working).

## Decisions (answered 2026-10-23)

1. **The token problem is part of this spec, as item 4.** Not a follow-up. Fixing the reconciler and
   the drift it failed to catch ship in the same task, and item 3’s check is what proves it worked.
2. **`slopkit/kit-memory` keeps direct push.** No protected branch, no push rule, nothing added by the
   task. If a token-in-origin problem recurs after item 2, that is when to reopen it.
3. **Old commits stay `kit-memory`.** Attribution applies to new writes only; no history rewrite and
   no note in `shared/index.md`.
4. **No PAT rotation.** Item 4 restores the job’s ability to read and reconcile grants; it does not
   mint new tokens. `--rotate` stays a human decision.
