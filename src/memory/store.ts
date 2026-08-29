import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { dirname, join, relative } from "node:path";
import { spawn } from "node:child_process";
import type { AgentRole } from "../gitlab/labels.ts";
import {
  type MemoryScope,
  type MemorySearchScope,
  resolveMemoryPath,
  scopeRoot,
} from "./paths.ts";
import { commitAndPush, type MemoryRepo, type RunGit } from "./repo.ts";

export type RunRg = (args: string[], cwd: string) => Promise<string>;

export async function memoryRead(
  repo: MemoryRepo,
  opts: { scope: MemoryScope; role: AgentRole; path?: string },
): Promise<string> {
  const rel = resolveMemoryPath(opts);
  return readFile(join(repo.dir, rel), "utf8");
}

export async function memoryWrite(
  repo: MemoryRepo,
  opts: {
    scope: MemoryScope;
    role: AgentRole;
    path: string;
    content: string;
    token: string;
    commitAndPush?: typeof commitAndPush;
    runGit?: RunGit;
  },
): Promise<{ path: string }> {
  const rel = resolveMemoryPath(opts);
  const abs = join(repo.dir, rel);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, opts.content, "utf8");
  const push = opts.commitAndPush ?? commitAndPush;
  await push({
    repo,
    message: `memory: update ${rel}`,
    token: opts.token,
    runGit: opts.runGit,
  });
  return { path: rel };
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
  opts: { scope: MemoryScope; role: AgentRole; prefix?: string },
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
    child.stdout.on("data", (c: Buffer) => {
      stdout += c.toString();
    });
    child.stderr.on("data", (c: Buffer) => {
      stderr += c.toString();
    });
    child.on("close", (code) => {
      // rg exits 1 when no matches
      if (code === 0 || code === 1) resolve(stdout);
      else reject(new Error(stderr || `rg exited ${code}`));
    });
  });
}

export async function memorySearch(
  repo: MemoryRepo,
  opts: {
    scope: MemorySearchScope;
    role: AgentRole;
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
  const raw = await runRg(
    ["-n", "--glob", "*.md", "--", opts.query, ...dirs],
    repo.dir,
  );
  const hits: Array<{ path: string; line: number; text: string }> = [];
  for (const line of raw.split("\n")) {
    if (!line.trim()) continue;
    const m = /^([^:]+):(\d+):(.*)$/.exec(line);
    if (!m) continue;
    hits.push({ path: m[1], line: Number(m[2]), text: m[3] });
  }
  return hits;
}
