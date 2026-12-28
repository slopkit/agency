import { access, chmod, mkdir, readdir, rm, writeFile } from "node:fs/promises";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { runProcess } from "../util/process.ts";
import { identityForRole } from "../agents/identities.ts";
import type { KitRole } from "../roles.ts";
import { memoryBackendFromEnv } from "./backend.ts";
import {
  ensureMemoryProject,
  getMemoryProject,
  memoryGitUser,
  type MemoryGitlabConfig,
  type MemoryProject,
} from "./gitlab-api.ts";

export type RunGit = (
  args: string[],
  cwd: string,
  /**
   * Env overlay for this call only. Real implementations merge it over
   * `process.env`; a two-argument fake ignores it.
   */
  env?: NodeJS.ProcessEnv,
) => Promise<{ code: number; stdout: string; stderr: string }>;

export type MemoryRepo = {
  dir: string;
  project: MemoryProject;
  branch: string;
  /**
   * The token `commitAndPush` authenticates with. It lives here, in memory,
   * rather than in `.git/config`, so a reused workdir on disk holds no secret.
   */
  token?: string;
  /** The username git sends with `token`; `oauth2` when absent (GitLab). */
  gitUser?: string;
};

export type CommitResult = {
  /** False when the tree was already clean (nothing to push). */
  committed: boolean;
  /** Short SHA of the pushed commit; absent on a clean tree. */
  sha?: string;
  /** Pushes attempted; 0 when the tree was already clean. */
  attempts: number;
};

/** Backoff before retries 2 and 3 (1s, 3s); the last attempt has none. */
const PUSH_BACKOFF_MS = [1000, 3000, 9000];
const MAX_PUSH_ATTEMPTS = 3;

/** stderr shapes that mean another writer landed first: rebase, then retry. */
const REBASE_RE = /non-fast-forward|rejected|fetch first/i;

const SHARED_INDEX_STUB =
  "# Shared memory\n\nFacts and notes shared by all kit agents.\n";
const ROLE_INDEX_STUB =
  "# Role memory\n\nPrivate notes for this agent role.\n";
const TIMELINE_STUB = "# Timeline\n\n";

export function memoryCheckoutDir(projectRoot?: string): string {
  const root = projectRoot || process.env.CI_PROJECT_DIR || process.cwd();
  return join(root, ".kit-memory");
}

export function stubFilesForRole(
  role: KitRole,
): Array<{ path: string; content: string }> {
  return [
    { path: "shared/index.md", content: SHARED_INDEX_STUB },
    { path: `roles/${role}/index.md`, content: ROLE_INDEX_STUB },
    { path: `roles/${role}/timeline.md`, content: TIMELINE_STUB },
  ];
}

/**
 * Who a memory commit is authored by. A role page belongs to the agent that
 * wrote it; a shared page has no single owner and stays `kit-memory`.
 * Old commits keep their original author — this is not a history rewrite.
 */
export function memoryCommitIdentity(
  role?: KitRole,
): { name: string; email: string } {
  if (!role) return { name: "kit-memory", email: "kit@slopkit.dev" };
  const identity = identityForRole(role);
  if (identity) return { name: identity.username, email: identity.email };
  return { name: `bot-${role}`, email: `bot-${role}@slopkit.dev` };
}

export function defaultRunGit(
  args: string[],
  cwd: string,
  envOverlay?: NodeJS.ProcessEnv,
): Promise<{ code: number; stdout: string; stderr: string }> {
  // The overlay is merged, not substituted: git still needs PATH and HOME.
  return runProcess(
    "git",
    args,
    cwd,
    envOverlay ? { env: { ...process.env, ...envOverlay } } : {},
  );
}

function sleep(ms: number): Promise<void> {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

async function pathExists(path: string): Promise<boolean> {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

async function ensureStubsOnDisk(
  dir: string,
  role: KitRole,
): Promise<boolean> {
  let wrote = false;
  for (const stub of stubFilesForRole(role)) {
    const abs = join(dir, stub.path);
    if (await pathExists(abs)) continue;
    await mkdir(dirname(abs), { recursive: true });
    await writeFile(abs, stub.content, "utf8");
    wrote = true;
  }
  return wrote;
}

/**
 * The askpass helper body.
 *
 * Git calls it with the full **prompt text** as `$1` — not with a
 * `get`/`create` verb: `Username for 'https://host': ` and then
 * `Password for 'https://oauth2@host': `. Answering both with the PAT is
 * what turns the token into URL userinfo (`https://<PAT>@host`), which is the
 * `oauth2:<PAT>@` shape this task exists to remove — rebuilt in memory on
 * every call, and rejected by GitLab as `HTTP Basic: Access denied`.
 *
 * So the username prompt gets `oauth2` and everything else gets the token.
 * GitHub wants `x-access-token` for an installation token instead, passed as
 * `KIT_MEMORY_GIT_USER`.
 * Matching on the prompt rather than an argument verb keeps this correct for
 * every call form git uses here (verified with `git credential fill`).
 */
const ASKPASS_BODY = `#!/bin/sh
case "$1" in
  Username*) printf '%s\\n' "\${KIT_MEMORY_GIT_USER:-oauth2}" ;;
  *) printf '%s\\n' "$KIT_MEMORY_PAT" ;;
esac
`;

/**
 * Run one network git command with the PAT reachable only through the child's
 * environment, via a throwaway askpass helper.
 *
 * The env var alone authenticates nothing. Git only reads `KIT_MEMORY_PAT`
 * because this helper answers the credential prompt — a bare `runGit` with the
 * token in env fails with `could not read Username` on a private project. So
 * this function is the **only** way this module talks to the remote; nothing
 * else may call `git fetch|pull|push` directly.
 *
 * Why not the token in the remote URL: git writes that URL into
 * `.git/config`, so every reused workdir kept the PAT forever. Why not the
 * token as an argv remote: it shows in `ps` for the life of the push.
 *
 * `-c credential.helper=` clears any inherited helper (a store could answer
 * with the wrong credential); `GIT_TERMINAL_PROMPT=0` turns a missing answer
 * into a loud failure instead of a hang on a tty-less session.
 *
 * Exported for the test that drives the helper body directly.
 */
export async function withAskpass(
  dir: string,
  token: string | undefined,
  runGit: RunGit,
  args: string[],
  /** The username for `token`; `oauth2` when absent. */
  gitUser?: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  if (!token) return runGit(args, dir);
  const gitDir = join(dir, ".git");
  const helper = join(gitDir, "kit-askpass.sh");
  // recursive: true tolerates an existing directory, but a concurrent call can
  // still win the race and surface EEXIST. We only need somewhere to write.
  try {
    await mkdir(gitDir, { recursive: true });
  } catch (err) {
    if (!(err instanceof Error) || !("code" in err) || err.code !== "EEXIST") {
      throw err;
    }
  }
  // 0700: only this user can read the helper while it exists.
  await writeFile(helper, ASKPASS_BODY, { encoding: "utf8", mode: 0o700 });
  await chmod(helper, 0o700);
  try {
    return await runGit(
      ["-c", "credential.helper=", "-c", `core.askPass=${helper}`, ...args],
      dir,
      {
        KIT_MEMORY_PAT: token,
        GIT_TERMINAL_PROMPT: "0",
        ...(gitUser ? { KIT_MEMORY_GIT_USER: gitUser } : {}),
      },
    );
  } finally {
    // A helper left on disk on a reused workdir recreates the leak.
    await rm(helper, { force: true });
    // With an unknown helper chain, assume something may have persisted a
    // credential. Removing it is cheap; leaving a PAT on disk is not.
    await rm(join(homedir(), ".git-credentials"), { force: true });
    // A clone points this at the parent dir, which usually is not a repo, and
    // an empty `.git` there makes git treat it as one. Remove it only when the
    // helper was its sole entry: if a concurrent call has put something back,
    // deleting the directory would destroy its working state.
    try {
      const left = await readdir(gitDir);
      if (left.length === 0) await rm(gitDir, { recursive: true, force: true });
    } catch {
      // Directory already gone — nothing to clean up.
    }
  }
}

export async function commitAndPush(opts: {
  repo: MemoryRepo;
  message: string;
  /** The agent that asked; omitted for a shared page. */
  role?: KitRole;
  /** Token for the push. Defaults to `repo.token`; absent means anonymous. */
  token?: string;
  runGit?: RunGit;
  /** Injectable backoff (tests). */
  sleep?: (ms: number) => Promise<void>;
}): Promise<CommitResult> {
  const runGit = opts.runGit ?? defaultRunGit;
  const { dir, branch } = opts.repo;
  const pushToken = opts.token ?? opts.repo.token;
  await runGit(["add", "-A"], dir);
  const status = await runGit(["status", "--porcelain"], dir);
  if (!status.stdout.trim()) {
    return { committed: false, attempts: 0 };
  }

  const author = memoryCommitIdentity(opts.role);
  const commit = await runGit(
    [
      "-c",
      `user.email=${author.email}`,
      "-c",
      `user.name=${author.name}`,
      "commit",
      "-m",
      opts.message,
    ],
    dir,
  );
  if (commit.code !== 0) {
    throw new Error(`memory commit failed: ${commit.stderr || commit.stdout}`);
  }

  const pushArgs = ["push", "origin", `HEAD:${branch}`];
  const wait = opts.sleep ?? sleep;
  let lastError = "";
  for (let attempt = 1; attempt <= MAX_PUSH_ATTEMPTS; attempt++) {
    const push = await withAskpass(dir, pushToken, runGit, pushArgs, opts.repo.gitUser);
    if (push.code === 0) {
      const head = await runGit(["rev-parse", "--short", "HEAD"], dir);
      const sha = head.stdout.trim() || undefined;
      return sha
        ? { committed: true, sha, attempts: attempt }
        : { committed: true, attempts: attempt };
    }
    lastError = push.stderr || push.stdout;
    if (REBASE_RE.test(lastError)) {
      // The rebase fetches, so it needs the credential too — without it a
      // rejected push reads as a conflict on a private project.
      const pull = await withAskpass(
        dir,
        pushToken,
        runGit,
        ["pull", "--rebase", "origin", branch],
        opts.repo.gitUser,
      );
      if (pull.code !== 0) {
        // A rebase that fails is a real conflict, not something a retry fixes.
        throw new Error(
          `memory push conflict; rebase failed: ${pull.stderr || pull.stdout}`,
        );
      }
    }
    if (attempt < MAX_PUSH_ATTEMPTS) {
      await wait(PUSH_BACKOFF_MS[attempt - 1]);
    }
  }
  throw new Error(
    `memory push failed after ${MAX_PUSH_ATTEMPTS} attempts: ${lastError}`,
  );
}

const inflightByDir = new Map<string, Promise<MemoryRepo>>();

/** Node's recursive rm can throw ENOTEMPTY while walking a live .git tree. */
function wipeCheckout(dir: string): Promise<void> {
  return rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

export async function ensureMemoryRepo(opts: {
  cfg: MemoryGitlabConfig;
  role: KitRole;
  projectRoot?: string;
  /** Absolute checkout path (e.g. sandbox `wiki/`). Overrides projectRoot/.kit-memory. */
  checkoutDir?: string;
  fetchFn?: typeof fetch;
  runGit?: RunGit;
  /** Seed the role's stub pages when missing; false for read-only runs. */
  seed?: boolean;
}): Promise<MemoryRepo> {
  const dir = opts.checkoutDir ?? memoryCheckoutDir(opts.projectRoot);
  const hit = inflightByDir.get(dir);
  if (hit) return hit;
  const pending = ensureMemoryRepoOnce({ ...opts, checkoutDir: dir }).finally(
    () => {
      if (inflightByDir.get(dir) === pending) inflightByDir.delete(dir);
    },
  );
  inflightByDir.set(dir, pending);
  return pending;
}

async function ensureMemoryRepoOnce(opts: {
  cfg: MemoryGitlabConfig;
  role: KitRole;
  projectRoot?: string;
  checkoutDir?: string;
  fetchFn?: typeof fetch;
  runGit?: RunGit;
  seed?: boolean;
}): Promise<MemoryRepo> {
  const runGit = opts.runGit ?? defaultRunGit;
  // On the layer backend the wiki is seeded and given its union merge rule by
  // slopkit/mem's migration; a project created here would have neither.
  let project: MemoryProject | null;
  if (memoryBackendFromEnv() === "layer") {
    project = await getMemoryProject(opts.cfg, opts.fetchFn);
    if (!project) {
      throw new Error(
        `${opts.cfg.projectPath} missing: run slopkit/mem scripts/migrate-kit-memory.sh`,
      );
    }
  } else {
    project = await ensureMemoryProject(opts.cfg, opts.fetchFn);
  }
  const dir = opts.checkoutDir ?? memoryCheckoutDir(opts.projectRoot);
  const branch = project.defaultBranch || "main";
  const gitUser = memoryGitUser(opts.cfg);
  const plainUrl = project.httpUrlToRepo;

  const cloned = !(await pathExists(join(dir, ".git")));
  if (cloned) {
    // Leftovers from a failed clone, or a non-git dump, make git clone refuse.
    await wipeCheckout(dir);
    const parent = join(dir, "..");
    const name = dir.split(/[/\\]/).pop() || ".kit-memory";
    // Clone with the plain URL and answer the prompt from askpass, so the PAT
    // is never an argv entry here either. The helper lives in the parent dir
    // because the clone destination does not exist yet.
    const clone = await withAskpass(parent, opts.cfg.token, runGit, [
      "clone",
      "--branch",
      branch,
      plainUrl,
      name,
    ], gitUser);
    if (clone.code !== 0) {
      // Fresh project may lack the named branch; drop a partial dest and retry.
      await wipeCheckout(dir);
      const retry = await withAskpass(parent, opts.cfg.token, runGit, [
        "clone",
        plainUrl,
        name,
      ], gitUser);
      if (retry.code !== 0) {
        throw new Error(
          `memory clone failed: ${retry.stderr || clone.stderr}`,
        );
      }
    }
  }
  // Both paths: drop the authed clone URL (and any older `oauth2:<PAT>@`
  // origin written by a previous version) before anything fetches through it.
  // On the existing-checkout path this is the only rewrite that ever happens,
  // so a workdir cloned before the askpass change is cleaned up here too.
  await runGit(["remote", "set-url", "origin", plainUrl], dir);
  // The token travels with the repo object, in memory only.
  const repo: MemoryRepo = {
    dir,
    project,
    branch,
    token: opts.cfg.token,
    ...(gitUser ? { gitUser } : {}),
  };
  if (cloned) {
    // A fresh clone already has the branch checked out and current enough.
    if (opts.seed === false) return repo;
    return seedIfNeeded(repo, opts.role, runGit);
  }
  // These hit the private project through the sanitised origin, so they take
  // the same askpass credential a push does. A bare env var would fetch
  // anonymously and fail, and both exit codes used to be discarded — leaving
  // a warm workdir that silently never refreshes.
  const fetched = await withAskpass(dir, opts.cfg.token, runGit, [
    "fetch",
    "origin",
  ], gitUser);
  if (fetched.code !== 0) {
    throw new Error(
      `memory refresh failed: ${fetched.stderr || fetched.stdout}`,
    );
  }
  await runGit(["checkout", branch], dir);
  const pulled = await withAskpass(dir, opts.cfg.token, runGit, [
    "pull",
    "--ff-only",
    "origin",
    branch,
  ], gitUser);
  if (pulled.code !== 0) {
    throw new Error(
      `memory refresh failed: ${pulled.stderr || pulled.stdout}`,
    );
  }
  if (opts.seed === false) return repo;
  return seedIfNeeded(repo, opts.role, runGit);
}

async function seedIfNeeded(
  repo: MemoryRepo,
  role: KitRole,
  runGit: RunGit,
): Promise<MemoryRepo> {
  const wrote = await ensureStubsOnDisk(repo.dir, role);
  if (wrote) {
    await commitAndPush({
      repo,
      message: `chore(memory): seed stubs for ${role}`,
      role,
      runGit,
    });
  }
  return repo;
}
