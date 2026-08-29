# Agent Memory Wiki Implementation Plan

> **For agentic workers:** REQUIRED SUB-SKILL: Use superpowers:subagent-driven-development (recommended) or superpowers:executing-plans to implement this plan task-by-task. Steps use checkbox (`- [ ]`) syntax for tracking.

**Goal:** Add a group-scoped markdown wiki (`kit-memory`) that kit agents can read/write/search, with start-of-run digests and automatic per-role timelines.

**Architecture:** New `src/memory/` owns path sandboxing, digest formatting, timeline lines, ensure/clone/pull, and commit/push against a dedicated GitLab project. Memory tools mount for every role via ACL. `agentInstructions` injects a short digest; `agent-run` appends a timeline entry after Flue exits (best-effort).

**Tech Stack:** TypeScript (Node `--experimental-strip-types`), Vitest, Flue `defineTool` + valibot, GitLab REST API + local git clone, ripgrep for search.

**Spec:** `docs/superpowers/specs/2026-08-29-agent-memory-wiki-design.md`

## Global Constraints

- Memory project path: `KIT_MEMORY_GROUP` (default `CI_PROJECT_NAMESPACE`) + `KIT_MEMORY_PROJECT` (default `kit-memory`).
- Scopes: `shared` → `shared/`; `role` → `roles/<running-role>/` only.
- Path rules: no `..`, no absolute paths, must stay under scope prefix.
- Timeline is framework-only (not writable via memory tools); agents may `memory_read` it.
- Auth prefer `GITLAB_GROUP_ACCESS_TOKEN` / `GITLAB_TOKEN` for create + push; missing token → empty digest + clear tool errors.
- Push conflict: `pull --rebase` once, retry once, then error (tools) or log (timeline).
- Timeline push failure must not change agent-run exit code.
- No constructor parameter properties (ESLint `@typescript-eslint/parameter-properties`).
- Unit tests only (no live GitLab); co-locate as `*.test.ts`.

## File Structure

| File | Responsibility |
|------|----------------|
| `src/memory/paths.ts` | Resolve scope roots; sandbox relative paths |
| `src/memory/digest.ts` | Trim shared/role index + last 5 timeline lines into instruction block |
| `src/memory/timeline.ts` | Format one timeline markdown entry from run metadata |
| `src/memory/gitlab-api.ts` | Thin fetch helpers: resolve/create project (injectable `fetch`) |
| `src/memory/repo.ts` | Ensure project + stubs, clone/pull, commit/push with conflict retry |
| `src/memory/store.ts` | High-level read/write/search/list over a checked-out repo |
| `src/memory/tools.ts` | Flue tools: `memory_read`, `memory_write`, `memory_search`, `memory_list` |
| `src/tools/types.ts` | Add `memory.*` to `ToolName` |
| `src/tools/acl.ts` | Allow memory tools for all roles |
| `src/tools/create-tools.ts` | Register memory tools |
| `src/agents/shared.ts` | Load digest into `agentInstructions`; mention memory tools in shared blurb |
| `src/cli/agent-run.ts` | After Flue, best-effort timeline append |

---

### Task 1: Path sandbox + scope roots

**Files:**
- Create: `src/memory/paths.ts`
- Test: `src/memory/paths.test.ts`

**Interfaces:**
- Consumes: `AgentRole` from `src/gitlab/labels.ts`
- Produces:
  - `export type MemoryScope = "shared" | "role"`
  - `export type MemorySearchScope = MemoryScope | "both"`
  - `export function scopeRoot(scope: MemoryScope, role: AgentRole): string` → `"shared"` or `"roles/<role>"`
  - `export function resolveMemoryPath(opts: { scope: MemoryScope; role: AgentRole; path?: string }): string` → posix-relative path under repo root (default `index.md`); throws on escape / absolute / empty segments with `..`

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it } from "vitest";
import { resolveMemoryPath, scopeRoot } from "./paths.ts";

describe("scopeRoot", () => {
  it("maps shared and role", () => {
    expect(scopeRoot("shared", "developer")).toBe("shared");
    expect(scopeRoot("role", "developer")).toBe("roles/developer");
  });
});

describe("resolveMemoryPath", () => {
  it("defaults to index.md under scope", () => {
    expect(resolveMemoryPath({ scope: "shared", role: "developer" })).toBe(
      "shared/index.md",
    );
    expect(resolveMemoryPath({ scope: "role", role: "tester" })).toBe(
      "roles/tester/index.md",
    );
  });

  it("joins relative page paths", () => {
    expect(
      resolveMemoryPath({
        scope: "role",
        role: "planner",
        path: "notes/foo.md",
      }),
    ).toBe("roles/planner/notes/foo.md");
  });

  it("rejects absolute, parent, and escaping paths", () => {
    expect(() =>
      resolveMemoryPath({ scope: "shared", role: "developer", path: "/etc/passwd" })
    ).toThrow(/absolute|escape|invalid/i);
    expect(() =>
      resolveMemoryPath({ scope: "shared", role: "developer", path: "../x.md" })
    ).toThrow(/escape|invalid/i);
    expect(() =>
      resolveMemoryPath({
        scope: "role",
        role: "developer",
        path: "../../shared/secret.md",
      })
    ).toThrow(/escape|invalid/i);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/memory/paths.test.ts`
Expected: FAIL (module not found)

- [ ] **Step 3: Write minimal implementation**

```ts
import type { AgentRole } from "../gitlab/labels.ts";

export type MemoryScope = "shared" | "role";
export type MemorySearchScope = MemoryScope | "both";

export function scopeRoot(scope: MemoryScope, role: AgentRole): string {
  return scope === "shared" ? "shared" : `roles/${role}`;
}

export function resolveMemoryPath(opts: {
  scope: MemoryScope;
  role: AgentRole;
  path?: string;
}): string {
  const rel = (opts.path ?? "index.md").replace(/\\/g, "/").replace(/^\/+/, "");
  if (!rel || rel.startsWith("/") || rel.split("/").includes("..")) {
    throw new Error(`Invalid memory path: ${opts.path ?? ""}`);
  }
  const root = scopeRoot(opts.scope, opts.role);
  const full = `${root}/${rel}`.replace(/\/+/g, "/");
  const normalized = full.split("/").filter(Boolean);
  if (normalized.includes("..") || !full.startsWith(`${root}/`)) {
    throw new Error(`Memory path escapes scope: ${opts.path}`);
  }
  return normalized.join("/");
}
```

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/memory/paths.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/memory/paths.ts src/memory/paths.test.ts
git commit -m "$(cat <<'EOF'
feat(memory): add path sandbox for shared and role wiki scopes

EOF
)"
```

---

### Task 2: Digest trim + timeline line format

**Files:**
- Create: `src/memory/digest.ts`
- Create: `src/memory/timeline.ts`
- Test: `src/memory/digest.test.ts`
- Test: `src/memory/timeline.test.ts`

**Interfaces:**
- Consumes: none beyond string inputs
- Produces:
  - `export function trimDigestPage(markdown: string, maxChars?: number): string` (default max 2000)
  - `export function lastTimelineEntries(timelineMarkdown: string, n?: number): string` (default n=5; last non-empty lines / bullet blocks)
  - `export function formatMemoryDigest(parts: { sharedIndex: string; roleIndex: string; timeline: string }): string`
  - `export type TimelineEntryInput = { date: string; repo: string; mrIid: number; mrUrl: string; commitSha: string; commitSubject: string; what: string }`
  - `export function formatTimelineEntry(input: TimelineEntryInput): string`

- [ ] **Step 1: Write the failing tests**

```ts
// digest.test.ts
import { describe, expect, it } from "vitest";
import {
  formatMemoryDigest,
  lastTimelineEntries,
  trimDigestPage,
} from "./digest.ts";

describe("trimDigestPage", () => {
  it("returns short pages unchanged", () => {
    expect(trimDigestPage("hello")).toBe("hello");
  });

  it("truncates long pages with ellipsis marker", () => {
    const long = "x".repeat(3000);
    const out = trimDigestPage(long, 100);
    expect(out.length).toBeLessThanOrEqual(120);
    expect(out).toContain("…");
  });
});

describe("lastTimelineEntries", () => {
  it("returns last 5 non-empty lines", () => {
    const md = ["a", "b", "c", "d", "e", "f", "g"].join("\n");
    expect(lastTimelineEntries(md, 5)).toBe("c\nd\ne\nf\ng");
  });

  it("ignores trailing blank lines", () => {
    expect(lastTimelineEntries("one\n\n", 5)).toBe("one");
  });
});

describe("formatMemoryDigest", () => {
  it("builds a labeled instruction block", () => {
    const out = formatMemoryDigest({
      sharedIndex: "shared facts",
      roleIndex: "role facts",
      timeline: "- entry",
    });
    expect(out).toContain("## Memory digest");
    expect(out).toContain("shared facts");
    expect(out).toContain("role facts");
    expect(out).toContain("- entry");
  });

  it("returns empty string when all parts empty", () => {
    expect(
      formatMemoryDigest({ sharedIndex: "", roleIndex: "", timeline: "" }),
    ).toBe("");
  });
});
```

```ts
// timeline.test.ts
import { describe, expect, it } from "vitest";
import { formatTimelineEntry } from "./timeline.ts";

describe("formatTimelineEntry", () => {
  it("matches the design example shape", () => {
    const line = formatTimelineEntry({
      date: "2026-08-29",
      repo: "dev-agency/foo",
      mrIid: 12,
      mrUrl: "https://gitlab.example/dev-agency/foo/-/merge_requests/12",
      commitSha: "a1b2c3d",
      commitSubject: "Implement auth middleware",
      what: "ready → ready-for-review; pushed 2 commits; job success",
    });
    expect(line).toContain("**2026-08-29**");
    expect(line).toContain("`dev-agency/foo`");
    expect(line).toContain("!12");
    expect(line).toContain("`a1b2c3d`");
    expect(line).toContain("Implement auth middleware");
    expect(line).toContain("what: ready → ready-for-review");
  });
});
```

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/memory/digest.test.ts src/memory/timeline.test.ts`
Expected: FAIL (modules not found)

- [ ] **Step 3: Write minimal implementation**

`digest.ts`: trim by `maxChars`, take last `n` non-empty lines from timeline, assemble markdown sections under `## Memory digest` (Shared index / Role index / Recent timeline). Empty when all inputs blank after trim.

`timeline.ts`: return:

```markdown
- **{date}** · `{repo}` · !{mrIid} · `{shortSha}` — {commitSubject}
  - what: {what}
```

(shortSha = first 7 of commitSha if longer)

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- src/memory/digest.test.ts src/memory/timeline.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/memory/digest.ts src/memory/digest.test.ts src/memory/timeline.ts src/memory/timeline.test.ts
git commit -m "$(cat <<'EOF'
feat(memory): format start-of-run digest and timeline entries

EOF
)"
```

---

### Task 3: Ensure-repo GitLab API (HTTP stubs)

**Files:**
- Create: `src/memory/gitlab-api.ts`
- Test: `src/memory/gitlab-api.test.ts`

**Interfaces:**
- Consumes: injectable `fetch`
- Produces:
  - `export type MemoryGitlabConfig = { apiUrl: string; token: string; groupPath: string; projectPath: string }`
  - `export type MemoryProject = { id: number; pathWithNamespace: string; httpUrlToRepo: string; defaultBranch: string }`
  - `export function memoryProjectFullPath(cfg: Pick<MemoryGitlabConfig, "groupPath" | "projectPath">): string`
  - `export async function getMemoryProject(cfg: MemoryGitlabConfig, fetchFn?: typeof fetch): Promise<MemoryProject | null>`
  - `export async function createMemoryProject(cfg: MemoryGitlabConfig, fetchFn?: typeof fetch): Promise<MemoryProject>`
  - `export async function ensureMemoryProject(cfg: MemoryGitlabConfig, fetchFn?: typeof fetch): Promise<MemoryProject>` — get or create
  - `export function memoryConfigFromEnv(env?: NodeJS.ProcessEnv): MemoryGitlabConfig | null` — null if missing token or group

Env mapping:
- `apiUrl`: `CI_API_V4_URL` or `https://${GITLAB_HOST||gitlab.techtailors.net}/api/v4`
- `token`: `GITLAB_GROUP_ACCESS_TOKEN || GITLAB_TOKEN` (prefer group token first for create/push)
- `groupPath`: `KIT_MEMORY_GROUP || CI_PROJECT_NAMESPACE`
- `projectPath`: `KIT_MEMORY_PROJECT || kit-memory`

Create body (match integration test): `{ name, path, namespace_id, visibility: "private", initialize_with_readme: true, default_branch: "main" }` — README init is fine for v1; stubs overwrite via git commits later. Resolve `namespace_id` via `GET /namespaces?search=` then exact path match (same as `tests/workflow.integration.ts`).

- [ ] **Step 1: Write the failing test**

```ts
import { describe, expect, it, vi } from "vitest";
import {
  ensureMemoryProject,
  getMemoryProject,
  memoryConfigFromEnv,
  memoryProjectFullPath,
} from "./gitlab-api.ts";

const cfg = {
  apiUrl: "https://gitlab.example/api/v4",
  token: "tok",
  groupPath: "dev-agency",
  projectPath: "kit-memory",
};

describe("memoryProjectFullPath", () => {
  it("joins group and project", () => {
    expect(memoryProjectFullPath(cfg)).toBe("dev-agency/kit-memory");
  });
});

describe("memoryConfigFromEnv", () => {
  it("returns null without token", () => {
    expect(memoryConfigFromEnv({ CI_PROJECT_NAMESPACE: "dev-agency" })).toBeNull();
  });

  it("prefers group token and kit overrides", () => {
    const c = memoryConfigFromEnv({
      GITLAB_GROUP_ACCESS_TOKEN: "g",
      GITLAB_TOKEN: "p",
      CI_PROJECT_NAMESPACE: "ns",
      KIT_MEMORY_GROUP: "dev-agency",
      KIT_MEMORY_PROJECT: "wiki",
      CI_API_V4_URL: "https://g.example/api/v4",
    });
    expect(c).toEqual({
      apiUrl: "https://g.example/api/v4",
      token: "g",
      groupPath: "dev-agency",
      projectPath: "wiki",
    });
  });
});

describe("ensureMemoryProject", () => {
  it("returns existing project without create", async () => {
    const fetchFn = vi.fn(async (url: string) => {
      if (String(url).includes("/projects/")) {
        return new Response(
          JSON.stringify({
            id: 9,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo: "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 200 },
        );
      }
      return new Response("no", { status: 404 });
    });
    const p = await ensureMemoryProject(cfg, fetchFn as typeof fetch);
    expect(p.id).toBe(9);
    expect(fetchFn.mock.calls.some((c) => String(c[0]).includes("POST") ||
      (c[1] && (c[1] as RequestInit).method === "POST"))).toBe(false);
  });

  it("creates when missing", async () => {
    const fetchFn = vi.fn(async (url: string, init?: RequestInit) => {
      const u = String(url);
      if (u.includes("/projects/") && (!init || !init.method || init.method === "GET")) {
        return new Response("{}", { status: 404 });
      }
      if (u.includes("/namespaces")) {
        return new Response(JSON.stringify([{ id: 3, path: "dev-agency", full_path: "dev-agency" }]), {
          status: 200,
        });
      }
      if (u.endsWith("/projects") && init?.method === "POST") {
        return new Response(
          JSON.stringify({
            id: 11,
            path_with_namespace: "dev-agency/kit-memory",
            http_url_to_repo: "https://gitlab.example/dev-agency/kit-memory.git",
            default_branch: "main",
          }),
          { status: 201 },
        );
      }
      return new Response("bad", { status: 500 });
    });
    const p = await ensureMemoryProject(cfg, fetchFn as typeof fetch);
    expect(p.id).toBe(11);
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/memory/gitlab-api.test.ts`
Expected: FAIL

- [ ] **Step 3: Write minimal implementation**

Implement GET `projects/:id` with URL-encoded `group/project` path; on 404, resolve namespace + POST `/projects`. Map JSON fields to `MemoryProject`. Prefer group token in `memoryConfigFromEnv`.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/memory/gitlab-api.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/memory/gitlab-api.ts src/memory/gitlab-api.test.ts
git commit -m "$(cat <<'EOF'
feat(memory): ensure kit-memory GitLab project via API

EOF
)"
```

---

### Task 4: Local repo clone/pull, stubs, commit/push

**Files:**
- Create: `src/memory/repo.ts`
- Test: `src/memory/repo.test.ts`

**Interfaces:**
- Consumes: `MemoryGitlabConfig`, `MemoryProject`, `AgentRole`, `scopeRoot`
- Produces:
  - `export function memoryCheckoutDir(projectRoot?: string): string` → `${CI_PROJECT_DIR||cwd}/.kit-memory`
  - `export function stubFilesForRole(role: AgentRole): Array<{ path: string; content: string }>` → `shared/index.md`, `roles/<role>/index.md`, `roles/<role>/timeline.md` with short stub bodies
  - `export type MemoryRepo = { dir: string; project: MemoryProject; branch: string }`
  - `export async function ensureMemoryRepo(opts: { cfg: MemoryGitlabConfig; role: AgentRole; projectRoot?: string; fetchFn?: typeof fetch; runGit?: RunGit }): Promise<MemoryRepo>`
  - `export async function commitAndPush(opts: { repo: MemoryRepo; message: string; token: string; runGit?: RunGit }): Promise<void>` — add -A, commit (allow empty skip if nothing), push; on reject: `pull --rebase` once + push once more
  - `export type RunGit = (args: string[], cwd: string) => Promise<{ code: number; stdout: string; stderr: string }>`

Clone URL with oauth2: `https://oauth2:${token}@${host}/group/project.git` (strip `.git` then append, or parse `httpUrlToRepo`).

`ensureMemoryRepo`:
1. `ensureMemoryProject`
2. If checkout missing → `git clone` into `.kit-memory`
3. Else → `git fetch` + `git checkout` default branch + `git pull --ff-only` (or rebase)
4. Ensure stub files exist on disk (write only if missing); if any written, `commitAndPush` with message `chore(memory): seed stubs for <role>`

Inject `runGit` in tests — do not shell out in unit tests.

- [ ] **Step 1: Write the failing tests**

Cover:
- `stubFilesForRole("developer")` paths
- `ensureMemoryRepo` calls create when get returns null (via stubbed fetch + runGit recording clone)
- `commitAndPush` retries once after failed push (runGit returns non-zero on first push, 0 on pull --rebase and second push)

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/memory/repo.test.ts`
Expected: FAIL

- [ ] **Step 3: Write minimal implementation**

Implement with injectable `runGit` defaulting to `spawn`-based helper. Never log tokens.

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/memory/repo.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/memory/repo.ts src/memory/repo.test.ts
git commit -m "$(cat <<'EOF'
feat(memory): clone kit-memory and commit/push with conflict retry

EOF
)"
```

---

### Task 5: Store read / write / search / list

**Files:**
- Create: `src/memory/store.ts`
- Test: `src/memory/store.test.ts`

**Interfaces:**
- Consumes: `resolveMemoryPath`, `MemoryScope`, `MemorySearchScope`, `AgentRole`, `MemoryRepo`
- Produces:
  - `export async function memoryRead(repo: MemoryRepo, opts: { scope: MemoryScope; role: AgentRole; path?: string }): Promise<string>`
  - `export async function memoryWrite(repo: MemoryRepo, opts: { scope: MemoryScope; role: AgentRole; path: string; content: string; token: string; commitAndPush?: typeof commitAndPush }): Promise<{ path: string }>` — write file, commit `memory: update <path>`, push
  - `export async function memoryList(repo: MemoryRepo, opts: { scope: MemoryScope; role: AgentRole; prefix?: string }): Promise<string[]>` — recursive `.md` under scope root (optional prefix)
  - `export async function memorySearch(repo: MemoryRepo, opts: { scope: MemorySearchScope; role: AgentRole; query: string; runRg?: RunRg }): Promise<Array<{ path: string; line: number; text: string }>>`
  - `export type RunRg = (args: string[], cwd: string) => Promise<string>`

Search: run `rg -n --glob '*.md' -- <query> <dirs...>` under checkout; parse `path:line:text`. Scope `both` = shared + role dirs.

- [ ] **Step 1: Write the failing test**

Use a real temp directory as `repo.dir` (no git required for read/list; mock `commitAndPush` / `runRg` for write/search):

```ts
import { mkdtemp, mkdir, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { memoryList, memoryRead, memorySearch, memoryWrite } from "./store.ts";

async function fixture() {
  const dir = await mkdtemp(join(tmpdir(), "kit-mem-"));
  await mkdir(join(dir, "shared"), { recursive: true });
  await mkdir(join(dir, "roles/developer"), { recursive: true });
  await writeFile(join(dir, "shared/index.md"), "# shared\n");
  await writeFile(join(dir, "roles/developer/index.md"), "# role\n");
  await writeFile(join(dir, "roles/developer/notes.md"), "alpha beta\n");
  return {
    dir,
    project: {
      id: 1,
      pathWithNamespace: "g/m",
      httpUrlToRepo: "https://example/g/m.git",
      defaultBranch: "main",
    },
    branch: "main",
  };
}

describe("memory store", () => {
  it("reads and lists under scope", async () => {
    const repo = await fixture();
    expect(await memoryRead(repo, { scope: "shared", role: "developer" })).toContain("shared");
    const listed = await memoryList(repo, { scope: "role", role: "developer" });
    expect(listed).toContain("roles/developer/notes.md");
  });

  it("writes then commits via injected push", async () => {
    const repo = await fixture();
    const commitAndPush = vi.fn(async () => {});
    const out = await memoryWrite(repo, {
      scope: "role",
      role: "developer",
      path: "new.md",
      content: "hi",
      token: "t",
      commitAndPush,
    });
    expect(out.path).toBe("roles/developer/new.md");
    expect(await memoryRead(repo, { scope: "role", role: "developer", path: "new.md" })).toBe("hi");
    expect(commitAndPush).toHaveBeenCalled();
  });

  it("searches via rg adapter", async () => {
    const repo = await fixture();
    const hits = await memorySearch(repo, {
      scope: "both",
      role: "developer",
      query: "alpha",
      runRg: async () => "roles/developer/notes.md:1:alpha beta",
    });
    expect(hits[0]).toEqual({
      path: "roles/developer/notes.md",
      line: 1,
      text: "alpha beta",
    });
  });
});
```

- [ ] **Step 2: Run test to verify it fails**

Run: `npm test -- src/memory/store.test.ts`
Expected: FAIL

- [ ] **Step 3: Write minimal implementation**

- [ ] **Step 4: Run test to verify it passes**

Run: `npm test -- src/memory/store.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/memory/store.ts src/memory/store.test.ts
git commit -m "$(cat <<'EOF'
feat(memory): read, write, list, and search wiki pages

EOF
)"
```

---

### Task 6: Flue memory tools + ACL wiring

**Files:**
- Create: `src/memory/tools.ts`
- Modify: `src/tools/types.ts` — add `"memory.read" | "memory.write" | "memory.search" | "memory.list"` to `ToolName`
- Modify: `src/tools/acl.ts` — append all four to every role’s allow list
- Modify: `src/tools/create-tools.ts` — register via `createMemoryTools(bound)`
- Modify: `src/tools/acl.test.ts` — assert every role allows `memory.read`
- Test: `src/memory/tools.test.ts`

**Interfaces:**
- Consumes: store + repo + `ToolContext` + `assertToolAllowed`
- Produces:
  - `export function createMemoryTools(ctx: ToolContext): ReturnType<typeof defineTool>[]` — four tools named `memory_read`, `memory_write`, `memory_search`, `memory_list`
  - Tool inputs (valibot):
    - read: `{ scope: picklist shared|role, path?: string }`
    - write: `{ scope, path: string, content: string }`
    - search: `{ scope: picklist shared|role|both, query: string }`
    - list: `{ scope, prefix?: string }`
  - On missing token / ensure failure: return `{ output: { error: string } }` (do not throw opaque stack) matching design “tools explain the error”

Lazy ensure: first tool call runs `ensureMemoryRepo` for `ctx.role`.

- [ ] **Step 1: Write failing ACL + tools tests**

```ts
// acl.test.ts addition
it("allows memory tools for all runtime roles", () => {
  for (const role of ["scaffolder", "planner", "developer", "reviewer", "tester"] as const) {
    expect(isToolAllowed(role, "memory.read")).toBe(true);
    expect(isToolAllowed(role, "memory.write")).toBe(true);
  }
});
```

Tools test: mock ensure/store; invoke `memory_read` run; expect output content.

- [ ] **Step 2: Run tests to verify they fail**

Run: `npm test -- src/tools/acl.test.ts src/memory/tools.test.ts`
Expected: FAIL on memory tool names / missing module

- [ ] **Step 3: Implement tools + ACL + create-tools wiring**

- [ ] **Step 4: Run tests to verify they pass**

Run: `npm test -- src/tools/acl.test.ts src/memory/tools.test.ts`
Expected: PASS

- [ ] **Step 5: Commit**

```bash
git add src/memory/tools.ts src/memory/tools.test.ts src/tools/types.ts src/tools/acl.ts src/tools/create-tools.ts src/tools/acl.test.ts
git commit -m "$(cat <<'EOF'
feat(memory): mount memory_read/write/search/list for all agent roles

EOF
)"
```

---

### Task 7: Inject digest into agent instructions

**Files:**
- Modify: `src/agents/shared.ts`
- Create: `src/agents/shared-digest.test.ts` (pure helper test — extract load if needed)
- Optionally add one line to `SHARED_INSTRUCTIONS` about memory tools

**Interfaces:**
- Consumes: `formatMemoryDigest`, `trimDigestPage`, `lastTimelineEntries`, `ensureMemoryRepo` / filesystem reads, `memoryConfigFromEnv`
- Produces:
  - `export async function loadMemoryDigestForRole(role: AgentRole): Promise<string>` — empty on missing config/errors (log once)
  - Extend `agentInstructions(roleBlurb, session?, digest?: string)` to append digest block when non-empty

Because Flue agent factories are sync today (`return agentInstructions(...)`), prefer **sync file read after ensuring checkout** only if ensure can be deferred: practical approach for v1:

1. Add `loadMemoryDigestForRole` async.
2. In `mountAgentRuntime`, kick off digest load into a module-level/ref filled before tools run — **simpler v1:** read from checkout if `.kit-memory` already exists; otherwise return empty digest and let first tool ensure+pull. Spec says “Later runs: pull at digest load / first tool use” — so digest load should attempt ensure/pull.

Flue `useAgentStart` is async — load digest there into `usePersistentState` is wrong (must not persist wiki). Better:

- Change each agent to remain sync, but have `agentInstructions` call a **sync** `peekMemoryDigest(role)` that reads `.kit-memory` if present (no network), and document that first CI run after create may have empty digest until tools ensure.

**Preferred (matches spec better):** export async helper used from `agent-run` to pre-warm checkout **before** spawning Flue:

In `agent-run.ts` before `run("npx", flue...)`:
```ts
await prewarmMemoryRepo(role).catch((e) => console.warn("memory prewarm:", e));
```

Then sync `peekMemoryDigest(role)` in `agentInstructions` reads files from `.kit-memory`.

- [ ] **Step 1: Write failing test for peek/format wiring**

Test `peekMemoryDigest` against a temp `.kit-memory` layout (inject root via arg).

- [ ] **Step 2: Run test — expect FAIL**

- [ ] **Step 3: Implement `peekMemoryDigest` + `prewarmMemoryRepo` + wire `agentInstructions` + `agent-run` prewarm**

Update `SHARED_INSTRUCTIONS` with one bullet:
`- Group memory wiki: use memory_read / memory_write / memory_search / memory_list. Shared vs role scopes; timeline is automatic.`

- [ ] **Step 4: Run tests — expect PASS**

- [ ] **Step 5: Commit**

```bash
git add src/agents/shared.ts src/agents/shared-digest.test.ts src/cli/agent-run.ts src/memory/*.ts
git commit -m "$(cat <<'EOF'
feat(memory): prewarm kit-memory and inject digest into agent instructions

EOF
)"
```

---

### Task 8: Automatic timeline append after Flue

**Files:**
- Create: `src/memory/append-timeline.ts`
- Test: `src/memory/append-timeline.test.ts`
- Modify: `src/cli/agent-run.ts`

**Interfaces:**
- Consumes: `formatTimelineEntry`, `ensureMemoryRepo`, `commitAndPush`
- Produces:
  - `export type TimelineRunSummary = { jobSuccess: boolean; statusChange?: string; pushedCommits?: number }`
  - `export async function appendRoleTimeline(opts: { role: AgentRole; summary: TimelineRunSummary; env?: NodeJS.ProcessEnv; runGit?: RunGit; fetchFn?: typeof fetch }): Promise<void>`
  - Gather from env: date UTC `YYYY-MM-DD`, `CI_PROJECT_PATH`, `CI_MERGE_REQUEST_IID`, MR URL from `CI_PROJECT_URL` + iid, HEAD sha + subject via `git log -1` in `CI_PROJECT_DIR`
  - `what` string: e.g. `pushed N commits; job success|fail` (status change optional if detectable — v1 may only use job result + “no status tracked” unless you pass summary from agent-run)
  - agent-run: after Flue `code`, call append in try/catch, log errors, `process.exit(code)` unchanged
  - Skip timeline on early preflight skip exits (no Flue run)

v1 summary from agent-run only needs `{ jobSuccess: code === 0 }` unless easy to detect pushes; optional: `git rev-list --count` vs start sha — keep simple: `job success` / `job failed`.

- [ ] **Step 1: Write failing test**

Temp checkout with `roles/developer/timeline.md`; call `appendRoleTimeline` with mocked ensure pointing at temp; assert new entry appended and commitAndPush invoked.

- [ ] **Step 2: Run — expect FAIL**

- [ ] **Step 3: Implement + wire agent-run**

```ts
const code = await run(...);
try {
  await appendRoleTimeline({
    role: role as AgentRole,
    summary: { jobSuccess: code === 0 },
  });
} catch (err) {
  console.warn("memory timeline append failed:", err);
}
process.exit(code);
```

- [ ] **Step 4: Run tests — expect PASS**

Run: `npm test -- src/memory/append-timeline.test.ts`
Also: `npm test` and `npm run check:types`

- [ ] **Step 5: Commit**

```bash
git add src/memory/append-timeline.ts src/memory/append-timeline.test.ts src/cli/agent-run.ts
git commit -m "$(cat <<'EOF'
feat(memory): append best-effort role timeline after agent-run

EOF
)"
```

---

## Self-Review

**Spec coverage:**
| Spec requirement | Task |
|------------------|------|
| shared / role path layout | 1, 4 stubs |
| digest = shared index + role index + last 5 timeline | 2, 7 |
| memory_read/write/search/list | 5, 6 |
| path sandbox | 1 |
| auto-create project + stubs | 3, 4 |
| timeline after Flue, best-effort | 8 |
| auth group token prefer | 3 |
| push conflict retry | 4 |
| unit tests no live GitLab | all |

**Placeholder scan:** none intentional — Task 7 notes sync digest via prewarm; Task 8 keeps v1 what-summary minimal.

**Type consistency:** `MemoryScope` / `MemorySearchScope` / `MemoryRepo` / `MemoryGitlabConfig` names reused across tasks.

---

## Execution Handoff

Plan complete and saved to `docs/superpowers/plans/2026-08-29-agent-memory-wiki.md`.

**Two execution options:**

1. **Subagent-Driven (recommended)** — fresh subagent per task, review between tasks
2. **Inline Execution** — execute tasks in this session with checkpoints

Which approach?
