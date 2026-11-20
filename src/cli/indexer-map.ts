/**
 * `kit:indexer-map` — build one project's code map and publish it to the wiki.
 *
 * Deterministic half of the indexer. It shells the map out of the checkout,
 * stops when the default branch has not moved since the last run, and commits
 * every page of this run together so a project is never half-mapped.
 *
 * The session that writes the knowledge pages starts after this job; this job's
 * only job is the artifact `grep` cannot give a cold reader.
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
import { projectMetaPath, projectSlug } from "../indexer/slug.ts";
import { memoryConfigFromEnv } from "../memory/gitlab-api.ts";
import { commitAndPush, ensureMemoryRepo } from "../memory/repo.ts";
import { memoryRead } from "../memory/store.ts";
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

function previousCommit(meta: string): string | null {
  return metaCommit(meta);
}

/**
 * Build, gate, publish. Every failure is returned rather than thrown so the CI
 * job can print one actionable line instead of a stack trace.
 */
export async function runIndexerMap(env: IndexerMapEnv): Promise<IndexerMapResult> {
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
  const cfg = memoryConfigFromEnv();
  if (!cfg) {
    return {
      ...empty,
      error:
        "No GitLab token or memory group configured (need GITLAB_GROUP_ACCESS_TOKEN or GITLAB_TOKEN, and CI_PROJECT_NAMESPACE or KIT_MEMORY_GROUP)",
    };
  }
  let repo;
  try {
    repo = await ensureMemoryRepo({ cfg, role: "indexer" });
  } catch (error) {
    return { ...empty, error: errorMessage(error) };
  }

  const metaPath = projectMetaPath(env.projectPath);
  let previousMeta = "";
  try {
    previousMeta = await memoryRead(repo, {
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
  if (!gate.rebuild) {
    return { ...empty, reason: gate.reason };
  }

  let paths: string[];
  try {
    paths = await listSourceFiles(env.projectDir);
  } catch (error) {
    return { ...empty, reason: gate.reason, error: errorMessage(error) };
  }

  const extracted = await extractFiles({
    dir: env.projectDir,
    paths,
    ...(env.projectServer ? { projectServer: env.projectServer } : {}),
  });
  const generated = env.now ?? new Date().toISOString().slice(0, 10);
  const input = {
    files: extracted.files,
    extractor: extracted.extractor,
    ...(extracted.server ? { server: extracted.server } : {}),
    commit: env.commit,
    generated,
  };
  const { pages, modules } = buildMapPages(input);
  const symbols = extracted.files.reduce((sum, file) => sum + file.symbols.length, 0);
  const meta = renderPublishMeta({
    commit: env.commit,
    generated,
    extractor: extracted.extractor,
    ...(extracted.server ? { server: extracted.server } : {}),
    files: extracted.files.length,
    symbols,
    modules: modules.length,
    ...(extracted.fallbackFiles ? { fallbackFiles: extracted.fallbackFiles } : {}),
  });

  const targets = publishTargets(env.projectPath, pages, meta);
  try {
    for (const target of targets) {
      const abs = join(repo.dir, "shared", target.path);
      await mkdir(dirname(abs), { recursive: true });
      await writeFile(abs, target.content, "utf8");
    }
  } catch (error) {
    return { ...empty, reason: gate.reason, error: errorMessage(error) };
  }

  const push = await commitAndPush({
    repo,
    message: `indexer: code map for ${env.projectPath} at ${env.commit.slice(0, 8)}`,
    runGit: (args, cwd, envOverlay) =>
      runProcess("git", args, cwd, envOverlay
        ? { env: { ...process.env, ...envOverlay } }
        : {}),
  });

  return {
    rebuilt: true,
    reason: gate.reason,
    committed: push.committed,
    pages: pages.length,
    files: extracted.files.length,
    symbols,
    modules: modules.length,
    extractor: extracted.extractor,
    error: "",
  };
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
    console.log(`indexer-map ${slug}: unchanged (${result.reason})`);
    return 0;
  }
  console.log(
    `indexer-map ${slug}: ${result.files} files, ${result.symbols} symbols, ` +
    `${result.modules} modules, ${result.pages} pages, extractor=${result.extractor}, ` +
    `committed=${result.committed} (${result.reason})`,
  );
  return 0;
}

if (import.meta.url === `file://${process.argv[1]}`) {
  main()
    .then((code) => process.exit(code))
    .catch((error) => {
      console.error(`indexer-map failed: ${errorMessage(error)}`);
      process.exit(1);
    });
}
