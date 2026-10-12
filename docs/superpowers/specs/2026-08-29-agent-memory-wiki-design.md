# Agent memory wiki (group-scoped)

Date: 2026-08-29  
Status: approved for implementation

Depends on: SlopKit Flue agency, per-agent identities, webhook relay

## Problem

Agents already keep MR-scoped Flue `usePersistentState` (round, session notes) keyed by
`kit-mr-{gitlabMrId}-{role}`. That is conversation continuity on one MR (GitLab
global MR id + role), not durable
knowledge they can grow on purpose across work.

We need a file-based “wiki” at **GitLab group** scope: private notes per role, a shared
wiki for all kit agents, and an automatic timeline of what each role did.

## Goals

- Dedicated group project (default `kit-memory`) holds markdown wiki files.
- **Shared** wiki readable/writable by every kit agent role.
- **Per-role** wiki under `roles/<role>/` (that role only; no cross-role writes).
- **Automatic timeline** per role: one entry per agent CI run.
- Memory tools for read / write / search / list.
- At agent start, inject a **short digest** into instructions (not the full wiki).
- **Auto-create** the memory project (and stub pages) on first memory write or first
  timeline append.
- Source of truth is git (reviewable history), not a separate DB of facts.

## Non-goals

- Vector / embedding search (v1 is path + ripgrep).
- Writing another role’s notes.
- Project-local `.slopkit/wiki/` as the group store (child checkouts are not group-wide).
- Failing the agent job solely because timeline push failed (best-effort).
- Human UI beyond browsing the git project in GitLab.

## Scope keys

| Scope | Path prefix | Who |
|-------|-------------|-----|
| `shared` | `shared/` | All roles read/write |
| `role` | `roles/<this-role>/` | Only the running role |

Group and project (overridable):

- `KIT_MEMORY_GROUP` — default `CI_PROJECT_NAMESPACE` (e.g. `dev-agency`)
- `KIT_MEMORY_PROJECT` — default `kit-memory` (path within the group)

Full path example: `dev-agency/kit-memory`.

## Layout

```text
shared/
  index.md              # shared digest source
  …pages…
roles/<role>/
  index.md              # role digest source
  timeline.md           # append-only automatic log
  …pages…
```

Stub `index.md` / `timeline.md` created when the repo or role tree is first ensured.

## Digest (start of run)

Inject into agent instructions:

1. Trimmed `shared/index.md`
2. Trimmed `roles/<role>/index.md`
3. Last **5** lines/entries from `roles/<role>/timeline.md`

Deeper pages only via tools. If the memory repo is missing or unreachable, digest is empty
and tools explain the error.

## Tools

Mounted for every role:

| Tool | Args (sketch) | Behavior |
|------|----------------|----------|
| `memory_read` | `scope`, `path?` (default `index.md`) | Read one page |
| `memory_write` | `scope`, `path`, `content` | Create/update page; ensure repo; commit; push |
| `memory_search` | `scope` (`shared` \| `role` \| `both`), `query` | ripgrep over allowed trees |
| `memory_list` | `scope`, `prefix?` | List markdown pages |

Path rules. `path` accepts two forms for the same file:

- scope-relative — `notes.md`, `daily/2026-10-04.md`
- root-carrying — `shared/index.md`, `roles/<role>/daily/2026-10-04.md`

The second form is what `memory_list` and `memory_search` return: both emit repo-rooted paths
(`relative(repo.dir, abs)`), so a path handed straight back to `memory_read` / `memory_write`
must resolve, not double-root to `roles/<role>/roles/<role>/…`. A path whose first segment is a
known root is honored rather than re-prefixed; a path that only shares a prefix with a root
(`special/foo.md`) stays relative to the requested scope. A bare scope root (`shared`,
`roles/<role>`) resolves to that scope’s `index.md` for both reads and writes — matched by exact
string, so it holds whether or not `index.md` already exists.

Reachability. `shared` is readable and writable from either scope. Role directories are private:
`role` scope reaches only the running agent’s directory (`roles/<running-role>/`), and `shared`
scope reaches no role directory at all. A path naming another role’s directory is rejected with
`Memory path escapes scope` instead of being read or written.

Rejections. No `..` segments and no absolute paths. A *root-carrying* path is only accepted when
it names a reachable root; a carried root outside the caller’s reach throws
`Memory path escapes scope`, and everything else malformed (`..`, absolute, `/`) throws
`Invalid memory path`. A path that merely shares a prefix with a root (`roles/shared/x.md` under
`shared`, `roles/developer-notes/x.md` under `role`) is not a carried root at all and stays
scope-relative, as Reachability describes.

Timeline is **not** written through these tools (framework appends). Agents may
`memory_read` `timeline.md`.

## Auto-create

On first `memory_write` or first timeline append:

1. Resolve group + project path.
2. If project missing → `POST /projects` (private) with empty README via group token.
3. Seed stubs for `shared/index.md` and the current role’s `index.md` + `timeline.md`.
4. Clone (or refresh) into a job-local dir (e.g. under `$CI_PROJECT_DIR/.kit-memory` or tmp).
5. Apply write; commit; push.

Later runs: pull at digest load / first tool use.

## Timeline (automatic)

After Flue exits in `agent-run` (success or fail), append one entry to
`roles/<role>/timeline.md` and push (best-effort).

Fields:

| Field | Source |
|-------|--------|
| Date | Job UTC date |
| Repo | `CI_PROJECT_PATH` |
| MR | `CI_MERGE_REQUEST_IID` + project web URL |
| Commit hash | HEAD of MR branch after the run |
| Commit description | `git log -1 --format=%s` for that SHA |
| What was done | Short framework summary: status change if any, pushed N commits / no code push, job result |

Example:

```markdown
- **2026-08-29** · `dev-agency/foo` · !12 · `a1b2c3d` — Implement auth middleware
  - what: ready → ready-for-review; pushed 2 commits; job success
```

No model call for the timeline line.

## Auth

Prefer group token (`GITLAB_GROUP_ACCESS_TOKEN` / `GITLAB_TOKEN`) so create + push work on
`kit-memory`. Per-agent PATs only if they have sufficient group/project access; otherwise
memory I/O falls back to the group token (wiki commits may look like the shared bot —
acceptable for v1).

## Runtime wiring

- Module: `src/memory/` (ensure repo, clone/pull, path sandbox, digest, timeline format,
  commit/push).
- `mountAgentRuntime`: load digest into `agentInstructions`.
- `createToolsForRole` / ACL: memory tools allowed for all runtime roles.
- `agent-run`: after Flue, append timeline + push best-effort.

## Errors

- Missing token → clear tool error; empty digest.
- Push conflict → pull --rebase once, retry once, then return error to the agent (or log
  for timeline).
- Path escape / wrong role → reject.

## Testing

Unit tests (no live GitLab): path resolve, scope sandbox, digest trim (incl. last-5
timeline), timeline line format, ensure-repo HTTP stubs.

## Out of scope follow-ups

- Compaction / summarization of long `index.md` files.
- Embedding search.
- Separate memory project per child project.
