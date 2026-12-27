/**
 * `kit:indexer-map` — build one project's code map and publish it to the wiki.
 *
 * Deterministic half of the indexer. It shells the map out of the checkout,
 * stops rebuilding when the default branch has not moved since the last run,
 * and commits every page of this run together so a project is never
 * half-mapped. The registry row is evaluated on every invocation, including an
 * unchanged commit, so a missing or stale row is restored.
 *
 * The session that writes the knowledge pages starts after this job; this job's
 * only job is the artifact `grep` cannot give a cold reader and the row that
 * makes the page findable.
 */
import { writeFile, mkdir } from "node:fs/promises";
import { dirname, join } from "node:path";
import { errorMessage } from "../errors.ts";
import { buildMapPages } from "../indexer/map.ts";
import {
  extractFiles,
  listSourceFiles,
  type ServerSpec,
} from "../indexer/extract.ts";
import {
  metaCommit,
  publishTargets,
  renderPublishMeta,
  shouldRebuild,
} from "../indexer/publish.ts";
import {
  pageSummary,
  parseProjectRegistry,
  registryEntry,
  upsertRegistryEntry,
} from "../indexer/registry.ts";
import {
  PROJECT_REGISTRY_PATH,
  projectIndexPath,
  projectMetaPath,
  projectSlug,
} from "../indexer/slug.ts";
import {
  memoryConfigFromEnv,
  type MemoryGitlabConfig,
} from "../memory/gitlab-api.ts";
import {
  commitAndPush,
  ensureMemoryRepo,
  type MemoryRepo,
} from "../memory/repo.ts";
import { memoryRead } from "../memory/store.ts";
import { utcDay } from "../util/day.ts";
import { runProcess } from "../util/process.ts";

/**
 * A server the project provides, named by `KIT_INDEXER_LSP` as
 * `command [args...]`. The map job runs inside the project's own dev shell, so a
 * project that pins a server can say so without the agency image carrying it.
 */
export function projectServerFromEnv(
  value: string | undefined,
): ServerSpec | undefined {
  const parts = (value ?? "").trim().split(/\s+/).filter(Boolean);
  const [command, ...args] = parts;
  return command ? { command, args } : undefined;
}

export type IndexerMapEnv = {
  projectDir: string;
  projectPath: string;
  commit: string;
  projectUrl?: string;
  /** A server the project's dev shell provides, when the caller found one. */
  projectServer?: ServerSpec;
  force?: boolean;
  now?: string;
};

export type IndexerMapResult = {
  rebuilt: boolean;
  reason: string;
  committed: boolean;
  pages: number;
  files: number;
  symbols: number;
  modules: number;
  extractor?: string;
  error: string;
};

/** Seams the map step's tests substitute; production uses the real ones. */
export type IndexerMapDeps = {
  cfg?: MemoryGitlabConfig | null;
  ensureRepo?: typeof ensureMemoryRepo;
  commitAndPush?: typeof commitAndPush;
  readMemory?: typeof memoryRead;
  listSourceFiles?: typeof listSourceFiles;
  extractFiles?: typeof extractFiles;
};

function previousCommit(meta: string): string | null {
  return metaCommit(meta);
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: string }).code === "ENOENT";
}

async function readOptional(
  read: typeof memoryRead,
  repo: MemoryRepo,
  path: string,
): Promise<string> {
  try {
    return await read(repo, { scope: "shared", role: "indexer", path });
  } catch (error) {
    if (isMissing(error)) return "";
    throw error;
  }
}

/**
 * Write this project's registry row when it differs from the table on disk.
 *
 * The summary is the lead of the project's `index.md`; a page that does not
 * exist yet gives an empty summary rather than invented text. Returns whether
 * the registry file changed.
 */
export async function syncProjectRegistry(opts: {
  repo: MemoryRepo;
  projectPath: string;
  updated: string;
  /** True when the map itself rebuilt, so the row carries this run's date. */
  rebuilt?: boolean;
  read?: typeof memoryRead;
}): Promise<boolean> {
  const read = opts.read ?? memoryRead;
  const current = await readOptional(read, opts.repo, PROJECT_REGISTRY_PATH);
  const page = await readOptional(
    read,
    opts.repo,
    projectIndexPath(opts.projectPath),
  );
  const entry = registryEntry({
    project: opts.projectPath,
    summary: pageSummary(page),
    updated: opts.updated,
  });
  const existing = parseProjectRegistry(current).find(
    (row) => row.slug === entry.slug,
  );
  // The run's date belongs to a row this run writes. A row whose content
  // already matches is left byte-identical, so an unchanged map run on a later
  // day commits nothing.
  if (
    !opts.rebuilt && existing && existing.updated !== "" &&
    existing.project === entry.project && existing.page === entry.page &&
    existing.summary === entry.summary
  ) {
    return false;
  }
  const next = upsertRegistryEntry(current, entry);
  if (next === current) return false;
  const abs = join(opts.repo.dir, "shared", PROJECT_REGISTRY_PATH);
  await mkdir(dirname(abs), { recursive: true });
  await writeFile(abs, next, "utf8");
  return true;
}

/**
 * Build, gate, publish. Every failure is returned rather than thrown so the CI
 * job can print one actionable line instead of a stack trace.
 */
export async function runIndexerMap(
  env: IndexerMapEnv,
  deps: IndexerMapDeps = {},
): Promise<IndexerMapResult> {
  const empty: IndexerMapResult = {
    rebuilt: false,
    reason: "",
    committed: false,
    pages: 0,
    files: 0,
    symbols: 0,
    modules: 0,
    error: "",
  };
  const cfg = deps.cfg !== undefined ? deps.cfg : memoryConfigFromEnv();
  if (!cfg) {
    return {
      ...empty,
      error:
        "No GitLab token or memory group configured (need GITLAB_GROUP_ACCESS_TOKEN or GITLAB_TOKEN, and CI_PROJECT_NAMESPACE or KIT_MEMORY_GROUP)",
    };
  }
  const ensureRepo = deps.ensureRepo ?? ensureMemoryRepo;
  const commit = deps.commitAndPush ?? commitAndPush;
  const read = deps.readMemory ?? memoryRead;
  const listFiles = deps.listSourceFiles ?? listSourceFiles;
  const extract = deps.extractFiles ?? extractFiles;

  let repo;
  try {
    repo = await ensureRepo({ cfg, role: "indexer" });
  } catch (error) {
    return { ...empty, error: errorMessage(error) };
  }

  const metaPath = projectMetaPath(env.projectPath);
  let previousMeta = "";
  try {
    previousMeta = await read(repo, {
      scope: "shared",
      role: "indexer",
      path: metaPath,
    });
  } catch {
    // No meta yet: the first run.
  }
  const gate = shouldRebuild({
    previousCommit: previousCommit(previousMeta),
    currentCommit: env.commit,
    ...(env.force !== undefined ? { force: env.force } : {}),
  });
  const generated = env.now ?? utcDay();
  const updated = /^\d{4}-\d{2}-\d{2}/.test(generated)
    ? generated.slice(0, 10)
    : utcDay();

  let result: IndexerMapResult = { ...empty, reason: gate.reason };
  try {
    if (gate.rebuild) {
      const paths = await listFiles(env.projectDir);
      const extracted = await extract({
        dir: env.projectDir,
        paths,
        ...(env.projectServer ? { projectServer: env.projectServer } : {}),
      });
      const input = {
        files: extracted.files,
        extractor: extracted.extractor,
        ...(extracted.server ? { server: extracted.server } : {}),
        commit: env.commit,
        generated,
      };
      const { pages, modules } = buildMapPages(input);
      const symbols = extracted.files.reduce(
        (sum, file) => sum + file.symbols.length,
        0,
      );
      const meta = renderPublishMeta({
        commit: env.commit,
        generated,
        extractor: extracted.extractor,
        ...(extracted.server ? { server: extracted.server } : {}),
        files: extracted.files.length,
        symbols,
        modules: modules.length,
        ...(extracted.fallbackFiles
          ? { fallbackFiles: extracted.fallbackFiles }
          : {}),
      });

      const targets = publishTargets(env.projectPath, pages, meta);
      for (const target of targets) {
        const abs = join(repo.dir, "shared", target.path);
        await mkdir(dirname(abs), { recursive: true });
        await writeFile(abs, target.content, "utf8");
      }
      result = {
        ...result,
        rebuilt: true,
        pages: pages.length,
        files: extracted.files.length,
        symbols,
        modules: modules.length,
        extractor: extracted.extractor,
      };
    }

    // The registry step runs on every invocation: the rebuild gate covers the
    // map artifact, while a missing or stale row is restored even when the
    // commit has not moved.
    await syncProjectRegistry({
      repo,
      projectPath: env.projectPath,
      updated,
      rebuilt: gate.rebuild,
      read,
    });

    const push = await commit({
      repo,
      message: gate.rebuild
        ? `indexer: code map for ${env.projectPath} at ${env.commit.slice(0, 8)}`
        : `indexer: registry row for ${env.projectPath} at ${env.commit.slice(0, 8)}`,
      runGit: (args, cwd, envOverlay) =>
        runProcess("git", args, cwd, envOverlay
          ? { env: { ...process.env, ...envOverlay } }
          : {}),
    });
    return { ...result, committed: push.committed };
  } catch (error) {
    return { ...empty, reason: gate.reason, error: errorMessage(error) };
  }
}

function requireEnv(name: string): string {
  const value = process.env[name];
  if (!value) throw new Error(`${name} is required`);
  return value;
}

/** Entry point: one line on success, one named failure on error. */
export async function main(): Promise<number> {
  const projectPath = requireEnv("CI_PROJECT_PATH");
  const projectDir = process.env.CI_PROJECT_DIR || process.cwd();
  const commit = process.env.CI_COMMIT_SHA ||
    (await runProcess("git", ["rev-parse", "HEAD"], projectDir)).stdout.trim();
  const projectServer = projectServerFromEnv(process.env.KIT_INDEXER_LSP);
  const result = await runIndexerMap({
    projectDir,
    projectPath,
    commit,
    force: process.env.KIT_INDEXER_FORCE === "1",
    ...(projectServer ? { projectServer } : {}),
  });
  const slug = projectSlug(projectPath);
  if (result.error) {
    console.log(`indexer-map ${slug}: error: ${result.error}`);
    return 1;
  }
  if (!result.rebuilt) {
    if (!result.committed) {
      console.log(`indexer-map ${slug}: unchanged (${result.reason})`);
    } else {
      console.log(
        `indexer-map ${slug}: unchanged (${result.reason}), registry updated, committed=true`,
      );
    }
    return 0;
  }
  console.log(
    `indexer-map ${slug}: ${result.files} files, ${result.symbols} symbols, ` +
    `${result.modules} modules, ${result.pages} pages, extractor=${result.extractor}, ` +
    `committed=${result.committed} (${result.reason})`,
  );
  return 0;
}

if (import.meta.main) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(`indexer-map failed: ${errorMessage(error)}`);
      process.exit(1);
    });
}
