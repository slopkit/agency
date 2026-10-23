import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { spawn } from "node:child_process";
import type { KitRole } from "../roles.ts";
import {
  type MemoryScope,
  type MemorySearchScope,
  resolveMemoryPath,
  scopeRoot,
} from "./paths.ts";
import { commitAndPush, type CommitResult, type MemoryRepo, type RunGit } from "./repo.ts";

export type RunRg = (args: string[], cwd: string) => Promise<string>;

export async function memoryRead(
  repo: MemoryRepo,
  opts: { scope: MemoryScope; role: KitRole; path?: string },
): Promise<string> {
  const rel = resolveMemoryPath(opts);
  return readFile(join(repo.dir, rel), "utf8");
}

export async function memoryWrite(
  repo: MemoryRepo,
  opts: {
    scope: MemoryScope;
    role: KitRole;
    path: string;
    content: string;
    commitAndPush?: typeof commitAndPush;
    runGit?: RunGit;
  },
): Promise<{ path: string } & CommitResult> {
  const rel = resolveMemoryPath(opts);
  const abs = join(repo.dir, rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, opts.content, "utf8");
  const push = opts.commitAndPush ?? commitAndPush;
  // The scope is the authority for authorship: a role page belongs to this
  // agent, a shared page has no single owner and stays `kit-memory`.
  const result = await push({
    repo,
    message: `memory: update ${rel}`,
    role: opts.scope === "role" ? opts.role : undefined,
    runGit: opts.runGit,
  });
  return { path: rel, ...result };
}

async function listMarkdown(
  root: string,
  baseDir: string,
  prefix: string | undefined,
): Promise<string[]> {
  const out: string[] = [];
  async function walk(dir: string): Promise<void> {
    let entries;
    try {
      entries = await readdir(dir, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const abs = join(dir, entry.name);
      if (entry.isDirectory()) {
        await walk(abs);
        continue;
      }
      if (!entry.name.endsWith(".md")) continue;
      const rel = relative(baseDir, abs).split("\\").join("/");
      if (prefix && !rel.startsWith(prefix.replace(/^\//, ""))) continue;
      out.push(rel);
    }
  }
  await walk(root);
  return out.sort();
}

export async function memoryList(
  repo: MemoryRepo,
  opts: { scope: MemoryScope; role: KitRole; prefix?: string },
): Promise<string[]> {
  const rootRel = scopeRoot(opts.scope, opts.role);
  const absRoot = join(repo.dir, rootRel);
  const prefix = opts.prefix
    ? `${rootRel}/${opts.prefix.replace(/^\/+/, "")}`.replace(/\/+/g, "/")
    : undefined;
  const listed = await listMarkdown(absRoot, repo.dir, prefix);
  return listed;
}

export async function defaultRunRg(
  args: string[],
  cwd: string,
): Promise<string> {
  return new Promise((resolve, reject) => {
    const child = spawn("rg", args, { cwd, env: process.env });
    let stdout = "";
    let stderr = "";
    child.stdout?.on("data", (c: Buffer) => {
      stdout += c.toString();
    });
    child.stderr?.on("data", (c: Buffer) => {
      stderr += c.toString();
    });
    // Without this, missing `rg` (ENOENT) crashes the process via unhandled
    // 'error' instead of rejecting — which killed flue agent jobs in CI.
    child.on("error", (err) => reject(err));
    child.on("close", (code) => {
      // rg exits 1 when no matches
      if (code === 0 || code === 1) resolve(stdout);
      else reject(new Error(stderr || `rg exited ${code}`));
    });
  });
}

function isRgMissing(err: unknown): boolean {
  return (
    typeof err === "object" &&
    err !== null &&
    "code" in err &&
    (err as { code?: string }).code === "ENOENT"
  );
}

/** Slow fallback when ripgrep is not on PATH (common on bare shell runners). */
export async function memorySearchFallback(
  repo: MemoryRepo,
  dirs: string[],
  query: string,
): Promise<Array<{ path: string; line: number; text: string }>> {
  const hits: Array<{ path: string; line: number; text: string }> = [];
  const needle = query.toLowerCase();
  for (const dirRel of dirs) {
    const absRoot = join(repo.dir, dirRel);
    const files = await listMarkdown(absRoot, repo.dir, undefined);
    for (const rel of files) {
      let body: string;
      try {
        body = await readFile(join(repo.dir, rel), "utf8");
      } catch {
        continue;
      }
      const lines = body.split("\n");
      for (let i = 0; i < lines.length; i++) {
        if (!lines[i].toLowerCase().includes(needle)) continue;
        hits.push({ path: rel, line: i + 1, text: lines[i] });
      }
    }
  }
  return hits;
}

export async function memorySearch(
  repo: MemoryRepo,
  opts: {
    scope: MemorySearchScope;
    role: KitRole;
    query: string;
    runRg?: RunRg;
  },
): Promise<Array<{ path: string; line: number; text: string }>> {
  const dirs: string[] = [];
  if (opts.scope === "shared" || opts.scope === "both") {
    dirs.push(scopeRoot("shared", opts.role));
  }
  if (opts.scope === "role" || opts.scope === "both") {
    dirs.push(scopeRoot("role", opts.role));
  }
  const runRg = opts.runRg ?? defaultRunRg;
  let raw: string;
  try {
    raw = await runRg(
      ["-n", "--glob", "*.md", "--", opts.query, ...dirs],
      repo.dir,
    );
  } catch (err) {
    if (isRgMissing(err)) {
      return memorySearchFallback(repo, dirs, opts.query);
    }
    throw err;
  }
  const hits: Array<{ path: string; line: number; text: string }> = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const m = /^([^:]+):(\d+):(.*)$/.exec(line);
    if (!m) continue;
    hits.push({ path: m[1], line: Number(m[2]), text: m[3] });
  }
  return hits;
}
