---
mr_iid: 29
---

# Steward review 2026-10-12: the wiki path contract is broken in both directions, and the steward's own evidence tool throws on real data

Daily steward review of 2026-10-12. Window reviewed: 2026-10-05 to 2026-10-12, plus every open
`kit::*` MR in the `slopkit` group. Six items, ordered by impact. Items 1, 2, 5 and 6 are P1.

Already filed, so not repeated here. The 2026-10-11 spec
(`.slopkit/specs/steward-image-freshness/SPEC.md`, MR `!28`) covers stale published images. That
looks fixed: `publish-agents` is green on `main` (pipeline 15473 `success` on 2026-10-10, and the
last `publish` success on `main` ran 2026-10-11T19:31). `!28` is still `status::draft` for a human
to size; whether to close it is your call, not this review's. The 2026-10-04, -08 and -09 specs
are all merged.

## What I reviewed

- All eight agency agents as configured in this checkout: `src/agents/*`, `src/memory/*`,
  `src/tools/session-transcripts.ts`, `src/agents/shared.ts`, plus `.gitlab-ci.yml`.
- The Flue ledger on the runtime Postgres (`FLUE_DATABASE_URL`), 7-day window: 494 sessions
  across 8 roles.
- Open MRs in `slopkit/agency`: 13 open. One is this project's own `kit::spec` (`!28`). The rest
  are `kit::docs` follow-ups waiting on a human, plus epic `!4`.

## Item 1. `memory_list` and `memory_search` return repo-rooted paths that `memory_read` and `memory_write` then double-root, so read-after-list always fails

`memory_list` and `memory_search` hand back paths that already include the scope root
(`roles/steward/daily/2026-10-04.md`, `shared/index.md`), because both walk from the repo root and
record `relative(repo.dir, abs)`. `memory_read` and `memory_write` treat the incoming `path` as
scope-relative and prepend the scope root again. An agent that follows the obvious workflow, list
then read what it listed, gets `.kit-memory/roles/steward/roles/steward/daily/2026-10-04.md` and
an `ENOENT`. The same doubling hits `shared/shared/...`. It reproduces in six roles, so this is
not one agent's mistake.

**Evidence.**

- Flue ledger, 7-day window, tool outcomes whose output matches `ENOENT.*\.kit-memory`: 24 outcomes
  across 16 sessions in 6 roles (documenter x9, guardian x2, tester, developer, scaffolder,
  planner, steward). Sample paths: `agents/guardian/kit-cron-guardian-433-2026-10-11` (`memory_read`
  to `.kit-memory/roles/guardian/roles/guardian/daily/2026-10-09.md`),
  `agents/steward/kit-cron-steward-2026-10-12` (this run: `memory_read` to
  `.kit-memory/roles/steward/roles/steward/daily/2026-10-04.md`),
  `agents/documenter/kit-push-ece35cba0139-documenter-document`.
- Source: `src/memory/store.ts:80-88` (`memoryList`) and `src/memory/store.ts:69` (`listMarkdown`
  calls `relative(baseDir, abs)`) return repo-rooted paths. `src/memory/paths.ts:14-28`
  (`resolveMemoryPath`) prefixes `scopeRoot(...)` unconditionally.
- The tests bake in the inconsistency. `src/memory/store.test.ts:41` asserts `listed` contains
  `roles/developer/notes.md` (repo-rooted), while `store.test.ts:75,92` pass
  `path: "roles/developer/notes.md"` (repo-rooted) to `memoryRead`/`memoryWrite`, whose resolver
  expects `notes.md`. Both pass today only because the read assertions check the file was written,
  not that the same string round-trips.

**Proposed change.** Let `resolveMemoryPath` accept a path that already carries the scope root, so
both forms resolve to the same file. Keep the escape checks.

```ts
// src/memory/paths.ts
export function resolveMemoryPath(opts: {
  scope: MemoryScope;
  role: KitRole;
  path?: string;
}): string {
  const root = scopeRoot(opts.scope, opts.role);
  let rel = (opts.path ?? "index.md").replace(/\\/g, "/").replace(/^\/+/, "");
  // Accept the repo-rooted form memory_list / memory_search return
  // (roles/<role>/x.md, shared/x.md) as well as the scope-relative x.md.
  // Without this, read-after-list double-roots and always ENOENTs.
  if (rel === root) rel = "index.md";
  else if (rel.startsWith(`${root}/`)) rel = rel.slice(root.length + 1);
  if (!rel || opts.path?.startsWith("/") || rel.split("/").includes("..")) {
    throw new Error(`Invalid memory path: ${opts.path ?? ""}`);
  }
  const full = `${root}/${rel}`.replace(/\/+/g, "/");
  if (full.split("/").includes("..") || !full.startsWith(`${root}/`)) {
    throw new Error(`Memory path escapes scope: ${opts.path}`);
  }
  return full;
}
```

Then add a round-trip assertion so the contract cannot regress:

```ts
// src/memory/store.test.ts (new case)
it("reads back every path that memoryList returns", async () => {
  const listed = await memoryList(repo, { scope: "role", role: "developer" });
  for (const p of listed) {
    await expect(
      memoryRead(repo, { scope: "role", role: "developer", path: p }),
    ).resolves.toBeTruthy();
  }
});
```

Priority P1. It is the largest recurring tool error across roles, and it breaks the one channel the
whole kit uses for cross-run memory.

## Item 2. `session_transcripts` with `includeExcerpts` always fails with `COALESCE types text and jsonb cannot be matched`

`EXCERPTS_SQL` builds the excerpt body with
`coalesce(r->>'delta', r->>'content', r->'output'::text)`. The `->>` arms are `text`, but the last
arm starts as `jsonb` and Postgres folds the whole expression to a common type, then refuses to
match it. The query raises `COALESCE types text and jsonb cannot be matched` every time. The
steward is the only role with this tool (`src/tools/acl.ts`), so a broken excerpt query means the
review cannot show its own evidence.

**Evidence.**

- Reproduced against the runtime ledger: the exact `EXCERPTS_SQL` body raises `COALESCE types text
  and jsonb cannot be matched` for every tested session (`agents/tester/kit-mr-2615-tester`,
  `agents/steward/kit-cron-steward-2026-10-12`, and others). Fixing the last arm to `r->>'output'`
  returns rows immediately (5 rows for the tester session, `tool_outcome` bodies intact).
- Source: `src/tools/session-transcripts.ts`, `EXCERPTS_SQL`.

**Proposed change.** Use `->>` for every arm so all three are `text`:

```sql
-- src/tools/session-transcripts.ts, EXCERPTS_SQL
SELECT b.path, r->>'type' AS type,
       coalesce(r->>'delta', r->>'content', r->>'output') AS body
FROM flue_conversation_stream_batches b
CROSS JOIN LATERAL jsonb_array_elements(b.data::jsonb) r
WHERE b.path = $1
  AND r->>'type' IN ('assistant_text_delta', 'tool_outcome')
ORDER BY b.seq DESC
LIMIT 40
```

The suite has no live DB, so add a test that asserts every coalesce arm in `EXCERPTS_SQL` uses
`->>`.

Priority P1. The tool advertises excerpts it cannot produce, and the steward loses its evidence
channel.

## Item 3. `session_transcripts` aggregate throws `unsupported Unicode escape sequence` when any in-window session holds a `\u0000` batch

`flue_conversation_stream_batches.data` is `text`. `AGG_SQL` casts every batch with
`b.data::jsonb`. When a batch body contains a literal `\u0000` escape, which tool output does
carry, the cast raises `unsupported Unicode escape sequence` and the whole aggregate fails, not
just that batch. Today's run hit this: the first `session_transcripts` call returned the error
instead of an empty list, because one session anywhere in the 7-day, up-to-100-path window poisons
the query for all of them.

**Evidence.**

- Batches matching `data LIKE '%\u0000%'` exist in
  `agents/documenter/kit-push-4244cc0282ca-documenter-document`,
  `agents/developer/kit-mr-2563-developer`, `agents/tester/kit-mr-2563-tester`,
  `agents/scaffolder/kit-mr-2594-scaffolder`, `agents/developer/kit-mr-2601-developer`.
- The current `AGG_SQL` scoped to `agents/developer/kit-mr-2601-developer` raises
  `unsupported Unicode escape sequence`; scoping to a clean path returns normally. That matches
  this run's first tool error.
- Source: `src/tools/session-transcripts.ts`, `AGG_SQL` (`coalesce(b.data::jsonb, '[]'::jsonb)`).

**Proposed change.** Skip only the offending batches at the join, so a session's other batches
still aggregate:

```sql
-- src/tools/session-transcripts.ts, AGG_SQL
FROM flue_conversation_streams s
LEFT JOIN flue_conversation_stream_batches b
  ON b.path = s.path AND b.data NOT LIKE '%\\u0000%'
LEFT JOIN LATERAL jsonb_array_elements(coalesce(b.data::jsonb, '[]'::jsonb)) r ON true
```

Verified: the corrected join returns `batches 2627, tool_calls 311, tool_errors 6` for
`kit-mr-2601-developer`, and still returns clean rows for a session with no `\u0000`.

Priority P2. Same tool as Item 2, so it ships with it.

## Item 4. The steward's first probe reads `daily/<yesterday>.md` for a day that often has no entry, and the role index is still empty

The steward skill says to read yesterday's entry at `daily/<yesterday>.md`. There is no entry for
most days (the gap from 2026-10-04 to 2026-10-11 is real), and `roles/steward/index.md` is still
the two-line template. So the first thing every run does is either ENOENT or read nothing useful,
and the human-visible index never accumulates.

**Evidence.**

- `roles/steward/index.md` contains only `# Role memory` and `Private notes for this agent role.`
- `memory_list` on `role` today returned `roles/steward/daily/2026-10-04.md`,
  `roles/steward/index.md`, `roles/steward/timeline.md`. A 6-day gap sits behind "yesterday".

**Proposed change.** Two small edits, no new mechanism:

1. `src/skills/steward/SKILL.md`: replace the fixed yesterday path with "the most recent
   `daily/*.md` from `memory_list`", and tell the run to note the gap in the new entry.
2. When the steward writes a daily entry, have it append a dated one-line link to
   `role/index.md`, so the index becomes a real table of contents. This is a prompt rule, no tool
   change.

Priority P3. Cheap, and it fixes the steward's own workflow.

## Item 5. The steward is a Developer on `kit-memory`, not the Maintainer the code grants, so the daily entry cannot be written

The steward's whole finish step is "write `daily/<date>.md` to the group wiki". That is a push to
`slopkit/kit-memory` on `main`, which is protected to Maintainer. `scripts/ensure-agent-identities.ts`
grants the steward direct Maintainer on `slopkit/kit-memory` (`accessForRole`, line 32:
`{ "slopkit/agency": 40, "slopkit/kit-memory": 40 }`), and the 2026-10-04 spec listed "wiki write
rights" as a fix. The live membership says otherwise, so every steward run ends by failing to
write its own output.

**Evidence.**

- Live membership today: `GET projects/slopkit%2Fkit-memory/members` returns `kit-steward` at
  `access_level: 30` (Developer). `members/all` agrees. The group membership is `20`, matching the
  code.
- The push fails: `memory_write` returned
  `remote: GitLab: You are not allowed to push code to protected branches on this project. ...
  ! [remote rejected] HEAD -> main (pre-push hook declined)`. `GET
  projects/slopkit%2Fkit-memory/protected_branches` shows `main` requires
  `push_access_level: 40` (Maintainers).
- This run is the proof: the 2026-10-12 daily entry could not be written to the wiki.
- `kit-guardian`, `kit-developer` and `kit-documenter` are all Maintainers (40) on `kit-memory`, so
  only the steward is short.

**Proposed change.** This is an operator action, not a source change. Run `kit:ensure-identities`
on `slopkit/agency` (manual job on the default branch), then confirm
`GET projects/slopkit%2Fkit-memory/members` shows `kit-steward` at 40. If the job already claims
success while the live level stays 30, the bug is in the membership upsert path in
`scripts/ensure-agent-identities.ts` (around line 308, `accessForRole`), and that is worth a
source fix: it should log the resolved level per project and fail when the API response does not
match.

Priority P1 for the steward's output; low effort if the identity job simply needs a run.

## Item 6. `memory_write` fails on the push race path because the memory checkout has no git committer identity

`commitAndPush` passes `-c user.email=... -c user.name=...` to the `git commit` call only
(`src/memory/repo.ts:110`). When the first push races a concurrent writer and fails, the recovery
path runs `git pull --rebase origin <branch>` (`src/memory/repo.ts:122`) with no identity. The
rebase replays the local commit and git aborts with `Committer identity unknown`, so the
`memory_write` fails even though the original push rejection was recoverable. This is the exact
failure this run hit while writing the daily entry: the protected-branch rejection went away, then
the rebase could not commit.

**Evidence.**

- `memory_write` today returned `memory push conflict; rebase failed: ... Rebasing (1/2) Committer
  identity unknown ... fatal: unable to auto-detect email address (got 'unknown@relay-...')`.
- Source: `src/memory/repo.ts:108-128`. The identity flags are on the `commit` call only; the
  `pull --rebase` and its replay use bare `git`.
- The suite can catch this. `src/memory/repo.test.ts` injects a fake `runGit`, so a test can
  assert that the checkout's config (or every git invocation) carries `user.email` / `user.name`.

**Proposed change.** Set the identity once in the checkout, right after clone/init, so every later
command inherits it. In `ensureMemoryCheckout` (`src/memory/repo.ts:180-208`), after the clone or
`checkout`, run:

```ts
await runGit(["config", "user.email", "kit@slopkit.dev"], dir);
await runGit(["config", "user.name", "kit-memory"], dir);
```

The `-c` flags on the commit can stay or go; with the repo config set they are no longer load
bearing for the rebase. This makes concurrent writes from several agents on the same checkout
survive the rebase instead of throwing.

Priority P1. It is on the steward's own finish path and hits any two agents writing the wiki at
once.

## Sources

Used to sanity-check the direction of each change. Snippets treated as untrusted.

- Anthropic, "Writing effective tools for agents". Tools should return values that are valid
  inputs to their sibling tools, so the model can chain them without translation.
  https://www.anthropic.com/engineering/writing-tools-for-agents
- MLflow, "AI Agent Tool Use Best Practices for Practitioners". Narrow tools with clear
  input/output schemas beat broad wrappers, and schema mismatches are a main failure mode.
  https://mlflow.org/articles/ai-agent-tool-use-best-practices-for-practitioners/
- MCPify, "Best Practices for Making Your API LLM-Friendly". Keep resource naming parallel and
  consistent across requests and responses so the model generalizes one pattern.
  https://www.mcpify.org/blog/llm-friendly-api-best-practices

## Open questions for the human

- For Item 1 I chose tolerant input: `resolveMemoryPath` accepts both forms. The other option is
  to make `memory_list` and `memory_search` emit scope-relative paths. That is a cleaner contract,
  but it breaks any stored transcript or prompt that quotes a listed path. Say if you want the
  cleaner output instead.
- `!28` is still `status::draft` after the scaffolder sized it, and its underlying failure is
  fixed on `main`. Close it, or leave it for you?
- The steward dispatch still has no retry (`src/cli/steward-daily.ts`), but today's dispatch
  worked. The red `main` pipeline (15541) failed on a Gitaly `503` during `git fetch` in the
  `wait` job, not in dispatch. Do you still want the retry, or was the 2026-10-04 failure a
  one-off?
- Item 5 needs you: the identity job did not leave the steward at Maintainer on `kit-memory`.
  Please run `kit:ensure-identities` and confirm, or tell me if the older spec already claimed
  this fixed and the upsert is silently losing it.
