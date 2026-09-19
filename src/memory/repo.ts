import { access, mkdir, rm, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { spawn } from "node:child_process";
import type { AgentRole } from "../gitlab/labels.ts";
import {
  ensureMemoryProject,
  type MemoryGitlabConfig,
  type MemoryProject,
} from "./gitlab-api.ts";

export type RunGit = (
  args: string[],
  cwd: string,
) => Promise<{ code: number; stdout: string; stderr: string }>;

export type MemoryRepo = {
  dir: string;
  project: MemoryProject;
  branch: string;
};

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
  role: AgentRole,
): Array<{ path: string; content: string }> {
  return [
    { path: "shared/index.md", content: SHARED_INDEX_STUB },
    { path: `roles/${role}/index.md`, content: ROLE_INDEX_STUB },
    { path: `roles/${role}/timeline.md`, content: TIMELINE_STUB },
  ];
}

export async function defaultRunGit(
  args: string[],
  cwd: string,
): Promise<{ code: number; stdout: string; stderr: string }> {
  return new Promise((resolve) => {
    const child = spawn("git", args, {
      cwd,
      env: process.env,
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk: Buffer) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk: Buffer) => {
      stderr += chunk.toString();
    });
    child.on("close", (code) => {
      resolve({ code: code ?? 1, stdout, stderr });
    });
  });
}

function oauthCloneUrl(httpUrlToRepo: string, token: string): string {
  const url = new URL(httpUrlToRepo);
  url.username = "oauth2";
  url.password = token;
  return url.toString();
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
  role: AgentRole,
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

export async function commitAndPush(opts: {
  repo: MemoryRepo;
  message: string;
  token: string;
  runGit?: RunGit;
}): Promise<void> {
  const runGit = opts.runGit ?? defaultRunGit;
  const { dir, branch } = opts.repo;
  await runGit(["add", "-A"], dir);
  const status = await runGit(["status", "--porcelain"], dir);
  if (!status.stdout.trim()) return;

  const commit = await runGit(
    ["-c", "user.email=kit@slopkit.dev", "-c", "user.name=kit-memory", "commit", "-m", opts.message],
    dir,
  );
  if (commit.code !== 0) {
    throw new Error(`memory commit failed: ${commit.stderr || commit.stdout}`);
  }

  const pushArgs = ["push", "origin", `HEAD:${branch}`];
  let push = await runGit(pushArgs, dir);
  if (push.code === 0) return;

  const pull = await runGit(
    ["pull", "--rebase", "origin", branch],
    dir,
  );
  if (pull.code !== 0) {
    throw new Error(
      `memory push conflict; rebase failed: ${pull.stderr || pull.stdout}`,
    );
  }
  push = await runGit(pushArgs, dir);
  if (push.code !== 0) {
    throw new Error(
      `memory push failed after rebase: ${push.stderr || push.stdout}`,
    );
  }
}

const inflightByDir = new Map<string, Promise<MemoryRepo>>();

/** Node's recursive rm can throw ENOTEMPTY while walking a live .git tree. */
function wipeCheckout(dir: string): Promise<void> {
  return rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
}

export async function ensureMemoryRepo(opts: {
  cfg: MemoryGitlabConfig;
  role: AgentRole;
  projectRoot?: string;
  /** Absolute checkout path (e.g. sandbox `wiki/`). Overrides projectRoot/.kit-memory. */
  checkoutDir?: string;
  fetchFn?: typeof fetch;
  runGit?: RunGit;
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
  role: AgentRole;
  projectRoot?: string;
  checkoutDir?: string;
  fetchFn?: typeof fetch;
  runGit?: RunGit;
}): Promise<MemoryRepo> {
  const runGit = opts.runGit ?? defaultRunGit;
  const project = await ensureMemoryProject(opts.cfg, opts.fetchFn);
  const dir = opts.checkoutDir ?? memoryCheckoutDir(opts.projectRoot);
  const branch = project.defaultBranch || "main";
  const cloneUrl = oauthCloneUrl(project.httpUrlToRepo, opts.cfg.token);

  if (!(await pathExists(join(dir, ".git")))) {
    // Leftovers from a failed clone, or a non-git dump, make git clone refuse.
    await wipeCheckout(dir);
    const parent = join(dir, "..");
    const name = dir.split(/[/\\]/).pop() || ".kit-memory";
    const clone = await runGit(
      ["clone", "--branch", branch, cloneUrl, name],
      parent,
    );
    if (clone.code !== 0) {
      // Fresh project may lack the named branch; drop a partial dest and retry.
      await wipeCheckout(dir);
      const retry = await runGit(["clone", cloneUrl, name], parent);
      if (retry.code !== 0) {
        throw new Error(
          `memory clone failed: ${retry.stderr || clone.stderr}`,
        );
      }
    }
  } else {
    await runGit(["remote", "set-url", "origin", cloneUrl], dir);
    await runGit(["fetch", "origin"], dir);
    await runGit(["checkout", branch], dir);
    await runGit(["pull", "--ff-only", "origin", branch], dir);
  }

  const repo: MemoryRepo = { dir, project, branch };
  const wrote = await ensureStubsOnDisk(dir, opts.role);
  if (wrote) {
    await commitAndPush({
      repo,
      message: `chore(memory): seed stubs for ${opts.role}`,
      token: opts.cfg.token,
      runGit,
    });
  }
  return repo;
}
