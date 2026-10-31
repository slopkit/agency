---
title: "task: make memory paths round-trip in both scopes"
status: "status::draft"
kind: task
parent: memory-path-round-trip
spec: steward-memory-and-evidence-tools
source_mr_iid: 30
split_from_mr_iid: 30
mr_iid: 34
---
Parent epic: `memory-path-round-trip` (MR !30). SPEC: `.slopkit/specs/steward-memory-and-evidence-tools/SPEC.md`, Item 1.

**Outcome:** `memory_read` succeeds for any path `memory_list` or `memory_search` returns — repo-rooted
(`roles/<role>/x.md`, `shared/x.md`) or scope-relative (`x.md`) — in the `role` and `shared` scopes, and
escape inputs are still rejected. Read-after-list stops producing
`.kit-memory/roles/<role>/roles/<role>/...` and `ENOENT`.

**Files:** `src/memory/paths.ts`, `src/memory/paths.test.ts`, `src/memory/store.test.ts`.

## 1. Accept both forms in `resolveMemoryPath` (`src/memory/paths.ts:10-27`)

Single change point. `memory_read`, `memory_write`, `memory_list` and `memory_search` all route through
`resolveMemoryPath` or `scopeRoot`, so no caller changes: `memory_read`/`memory_write` pass `opts`
straight in, and `memoryList`/`memorySearch` keep emitting repo-rooted paths (out of scope to change).

Strip the scope root before validating, then re-prefix:

```ts
const root = scopeRoot(opts.scope, opts.role);
let rel = (opts.path ?? "index.md").replace(/\\/g, "/").replace(/^\/+/, "");
// memory_list / memory_search return repo-rooted paths that already carry the
// scope root; treat them the same as the scope-relative form so read-after-list
// does not double-root to roles/<role>/roles/<role>/... and ENOENT.
if (rel === root) rel = "index.md";
else if (rel.startsWith(`${root}/`)) rel = rel.slice(root.length + 1);
if (!rel || opts.path?.startsWith("/") || rel.split("/").includes("..")) {
  throw new Error(`Invalid memory path: ${opts.path ?? ""}`);
}
const full = `${root}/${rel}`.replace(/\/+/g, "/");
if (!full.startsWith(`${root}/`)) {
  throw new Error(`Memory path escapes scope: ${opts.path}`);
}
return full;
```

Notes:
- Keep both existing error messages (`Invalid memory path` for absolute/`..`/empty, `Memory path escapes
  scope` for a cross-scope join) so `paths.test.ts` regexes (`/absolute|escape|invalid/i`) keep passing.
- `rel === root` (the bare scope root, e.g. `path: "shared"`) maps to `index.md`. No caller passes it
  today; an unsupported path should give a useful result, not a silent miss.
- The order matters: `add/foo.md` in `shared` does **not** start with `shared/`, so it stays relative —
  only an exact `scopeRoot` prefix is stripped. `special/foo.md` never strips `shared/` either.
- Absolute paths are rejected before the strip (`opts.path?.startsWith("/")` checks the raw input), so
  `/etc/passwd` still throws. The `..` checks run on the post-strip `rel` and again on `full`.

## 2. Unit cases (`src/memory/paths.test.ts`)

Add to the `resolveMemoryPath` describe:
- Repo-rooted form equals the scope-relative form: `{scope:"role", role:"planner", path:"roles/planner/notes/foo.md"}`
  and `{path:"notes/foo.md"}` both → `roles/planner/notes/foo.md`; `{scope:"shared", path:"shared/index.md"}`
  → `shared/index.md`.
- Bare scope root: `{scope:"shared", path:"shared"}` → `shared/index.md`.
- Escape cases still throw: `../x.md`, `/etc/passwd`.
- Boundary: in scope `shared`, `special/foo.md` → `shared/special/foo.md` (not stripped).
- Shared-cross-scope: `{scope:"role", path:"shared/notes.md"}` → `shared/notes.md` under either scope, so a
  `scope: "both"` search's `shared/...` hit reads back.
- Role privacy: `roles/<other>/...` throws `Memory path escapes scope` from any scope, and `shared` scope
  cannot reach any `roles/...` path at all. `role` scope reaches only `roles/<running-role>/`.

## 3. Round-trip test (`src/memory/store.test.ts`)

The fixture already writes `shared/index.md`, `roles/developer/index.md`, `roles/developer/notes.md`.
Add one case per scope:

```ts
it("reads back every path memoryList returns", async () => {
  const repo = await fixture();
  for (const scope of ["role", "shared"] as const) {
    const listed = await memoryList(repo, { scope, role: "developer" });
    expect(listed.length).toBeGreaterThan(0);
    for (const p of listed) {
      await expect(
        memoryRead(repo, { scope, role: "developer", path: p }),
      ).resolves.toBeTruthy();
    }
    await expect(memoryRead(repo, { scope, role: "developer", path: "index.md" })).resolves.toBeTruthy();
  }
});
```

Also assert the round-trip of the scope-relative form, so both contractual directions are pinned:
`memoryRead(repo, { scope: "role", role: "developer", path: "notes.md" })` and
`{ path: "roles/developer/notes.md" }` return the same body.

Risks: none load-bearing. The only behaviour change is that a path which already begins with the scope
root is no longer double-rooted — nothing currently relies on the doubled path, and no other call site
passes a full path (`grep resolveMemoryPath|scopeRoot` shows `store.ts` read/write/list/search only).

## Acceptance

- [ ] `memory_read` succeeds for every path `memory_list` returns, in `role` and `shared`, asserted by a round-trip test.
- [ ] `memory_read` succeeds for every path `memory_search` returns: a `shared/...` hit from a
      `scope: "both"` search reads under either scope, and an own-role `roles/<role>/...` hit reads under
      `role`. (Superseded the original AC2 "`roles/shared/x.md` cross-scope join must still throw": the spec
      chose tolerant input for shared, so a `shared/`-carrying path is not an escape. Reviewer's C3.)
- [ ] Role directories stay private: `roles/<other-role>/...` is rejected from every scope, and `shared`
      scope reaches no `roles/...` path. `role` scope reaches only its own directory — the approved design's
      "`role` → `roles/<running-role>/` only" (reviewer's C4).
- [ ] Path escape / `..` / absolute inputs are still rejected.
- [ ] `npm run check:types`, `npm test`, `npm run lint` pass.

## Out of scope (flagged, not fixed)

Stale pre-fix write artefacts in the live wiki — `roles/scaffolder/roles/scaffolder/...`,
`roles/planner/planner/...`, `roles/documenter/documenter/...`. They are *data*, not code: the resolver
returns the doubled path unchanged, so `memory_write` would faithfully recreate it rather than
repair it. Nothing can rewrite them today (no tool writes outside `memory_write`); they need a one-off
cleanup, and the scaffolder one holds a real refinement note, so it must be moved, not deleted.

The role-privacy rule makes one of them surface differently: `scope: "shared"` + `roles/<role>/...` now
throws `Memory path escapes scope` instead of silently reading another role's notes. That is the better
failure, and it makes the stale files visible rather than re-homed.

## Verify

- Unit tests for both accepted forms and the escape cases.
- Manual check: feed one real `memory_list` output straight into `memory_read`.
- Follow-up check outside this MR: the trailing `memory_search` hits (`path` from ripgrep) feed
  `memory_read` unchanged too.
