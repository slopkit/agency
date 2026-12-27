#!/usr/bin/env node
/**
 * One-time backfill: write a registry row for every existing project page the
 * forge still knows.
 *
 *   node --experimental-strip-types scripts/backfill-project-registry.ts            # dry run
 *   node --experimental-strip-types scripts/backfill-project-registry.ts --apply
 *
 * The wiki page directories are `shared/projects/<slug>/index.md`; the project
 * path comes from the forge's live project list matched on the derived slug,
 * never from splitting the slug, because `--` in a slug is ambiguous. Pages
 * whose project the forge no longer knows, loose files at the root of
 * `shared/projects`, and slugs matching more than one live project get no row
 * and are named. Dry run is the default: it prints the same report without
 * writing. All new rows go into the table in one commit; a second applied run
 * commits nothing.
 *
 * The last line is a count summary so a run proves what it did:
 *
 *   registered=4 unchanged=0 skipped_dead=49 skipped_loose=2 skipped_ambiguous=0 failed=0 committed=true dry-run=false
 *
 * A forge listing error (403, 500, no group id) exits non-zero before any page
 * is inspected, so live pages are never reported as unknown. Ambiguous slugs
 * are unresolved and also make the exit non-zero.
 *
 * Exit codes: 0 when every resolvable page is registered or already present,
 * 1 when the listing failed, an ambiguous slug could not be resolved, or a
 * write failed, 2 when the command line or memory configuration is wrong.
 */
import type { Dirent } from "node:fs";
import { access, mkdir, readFile, readdir, writeFile } from "node:fs/promises";
import { dirname, join } from "node:path";
import { errorMessage } from "../src/errors.ts";
import {
  pageSummary,
  parseProjectRegistry,
  registryEntry,
  upsertRegistryEntry,
} from "../src/indexer/registry.ts";
import { PROJECT_REGISTRY_PATH, projectSlug } from "../src/indexer/slug.ts";
import {
  memoryConfigFromEnv,
  type MemoryGitlabConfig,
} from "../src/memory/gitlab-api.ts";
import {
  commitAndPush,
  defaultRunGit,
  ensureMemoryRepo,
  type MemoryRepo,
  type RunGit,
} from "../src/memory/repo.ts";
import { utcDay } from "../src/util/day.ts";
import { listGroupProjects } from "./reconcile-project-hooks.ts";

type Options = { apply: boolean };

function parseArgs(argv: string[]): Options | { error: string } {
  let apply = false;
  for (const arg of argv) {
    if (arg === "--apply") apply = true;
    else if (arg === "--dry-run") apply = false;
    else return { error: `unknown argument: ${arg}` };
  }
  return { apply };
}

function isMissing(error: unknown): boolean {
  return typeof error === "object" && error !== null && "code" in error &&
    (error as { code?: string }).code === "ENOENT";
}

/**
 * Every live project in the memory group and its subgroups, across all pages.
 * A GitHub-hosted wiki has no group project listing here and is refused with a
 * named error rather than reported as every page being unknown.
 */
export async function listForgeProjects(opts: {
  cfg: MemoryGitlabConfig;
  fetchImpl?: typeof fetch;
}): Promise<string[]> {
  const { cfg } = opts;
  if (cfg.forge === "github") {
    throw new Error(
      "listing projects from a GitHub-hosted wiki is not supported by this backfill",
    );
  }
  const { projects } = await listGroupProjects(cfg.groupPath, {
    api: cfg.apiUrl,
    token: cfg.token,
    ...(opts.fetchImpl ? { fetchImpl: opts.fetchImpl } : {}),
  });
  return projects
    .filter((project) => !project.archived)
    .map((project) => project.path_with_namespace.trim())
    .filter(Boolean);
}

/** The page's last wiki change date, or the backfill's UTC day as fallback. */
export async function pageUpdatedAt(
  runGit: RunGit,
  dir: string,
  path: string,
  fallback: string,
): Promise<string> {
  try {
    const result = await runGit(
      ["log", "-1", "--format=%cI", "--", path],
      dir,
    );
    if (result.code !== 0) return fallback;
    const day = result.stdout.trim().split(/\r?\n/)[0]?.slice(0, 10) ?? "";
    return /^\d{4}-\d{2}-\d{2}$/.test(day) ? day : fallback;
  } catch {
    return fallback;
  }
}

export type BackfillOptions = {
  argv?: string[];
  env?: NodeJS.ProcessEnv;
  cfg?: MemoryGitlabConfig | null;
  now?: Date | number;
  fetchImpl?: typeof fetch;
  ensureRepo?: typeof ensureMemoryRepo;
  commitAndPush?: typeof commitAndPush;
  runGit?: RunGit;
  log?: (...args: unknown[]) => void;
  logError?: (...args: unknown[]) => void;
};

export async function main(options: BackfillOptions = {}): Promise<number> {
  const env = options.env ?? process.env;
  const log = options.log ?? console.log;
  const logError = options.logError ?? console.error;
  const parsed = parseArgs(options.argv ?? process.argv.slice(2));
  if ("error" in parsed) {
    logError(`backfill-project-registry: ${parsed.error}`);
    return 2;
  }
  const { apply } = parsed;
  const cfg = options.cfg !== undefined ? options.cfg : memoryConfigFromEnv(env);
  if (!cfg) {
    logError(
      "backfill-project-registry: no memory configuration (need GITLAB_TOKEN or GITLAB_GROUP_ACCESS_TOKEN and the memory group)",
    );
    return 2;
  }

  // The forge listing comes first: a 403 or 500 must write nothing and must
  // not read pages as though every project were gone.
  let liveProjects: string[];
  try {
    liveProjects = await listForgeProjects({
      cfg,
      ...(options.fetchImpl ? { fetchImpl: options.fetchImpl } : {}),
    });
  } catch (error) {
    logError(`backfill-project-registry: ${errorMessage(error)}`);
    return 1;
  }

  const ensureRepo = options.ensureRepo ?? ensureMemoryRepo;
  const commit = options.commitAndPush ?? commitAndPush;
  const runGit = options.runGit ?? defaultRunGit;
  let repo: MemoryRepo;
  try {
    repo = await ensureRepo({ cfg, role: "indexer", seed: false });
  } catch (error) {
    logError(`backfill-project-registry: ${errorMessage(error)}`);
    return 1;
  }

  log(
    `registry backfill ${cfg.groupPath}/${cfg.projectPath} dry-run=${!apply}`,
  );

  const liveBySlug = new Map<string, string[]>();
  for (const project of liveProjects) {
    let slug: string;
    try {
      slug = projectSlug(project);
    } catch {
      continue;
    }
    const candidates = liveBySlug.get(slug) ?? [];
    candidates.push(project);
    liveBySlug.set(slug, candidates);
  }

  const registryAbs = join(repo.dir, "shared", PROJECT_REGISTRY_PATH);
  let current = "";
  try {
    current = await readFile(registryAbs, "utf8");
  } catch (error) {
    if (!isMissing(error)) {
      logError(`backfill-project-registry: ${errorMessage(error)}`);
      return 1;
    }
  }
  const present = new Set(parseProjectRegistry(current).map((row) => row.slug));

  let projectsDirEntries: Dirent[];
  try {
    projectsDirEntries = await readdir(join(repo.dir, "shared", "projects"), {
      withFileTypes: true,
    });
  } catch (error) {
    if (!isMissing(error)) {
      logError(`backfill-project-registry: ${errorMessage(error)}`);
      return 1;
    }
    projectsDirEntries = [];
  }

  const registryName = PROJECT_REGISTRY_PATH.split("/").pop() ?? "index.md";
  const today = utcDay(options.now ?? Date.now());
  let markdown = current;
  let registered = 0;
  let unchanged = 0;
  let skippedDead = 0;
  let skippedLoose = 0;
  let skippedAmbiguous = 0;
  let failed = 0;

  for (const entry of [...projectsDirEntries].sort((a, b) =>
    a.name.localeCompare(b.name)
  )) {
    if (entry.isFile()) {
      // The registry table itself lives beside the project directories.
      if (entry.name === registryName) continue;
      skippedLoose++;
      log(`skip       shared/projects/${entry.name} (loose file)`);
      continue;
    }
    if (!entry.isDirectory()) continue;

    const pagePath = `shared/projects/${entry.name}/index.md`;
    try {
      await access(join(repo.dir, pagePath));
    } catch {
      // A directory without an index.md is not a project page.
      continue;
    }

    const candidates = [...(liveBySlug.get(entry.name) ?? [])].sort();
    if (candidates.length === 0) {
      skippedDead++;
      log(`skip       ${pagePath} (no live project)`);
      continue;
    }
    if (candidates.length > 1) {
      skippedAmbiguous++;
      log(`skip       ${pagePath} (ambiguous: ${candidates.join(", ")})`);
      continue;
    }
    const project = candidates[0]!;
    if (present.has(entry.name)) {
      unchanged++;
      log(`unchanged  ${entry.name} -> ${project} (${pagePath})`);
      continue;
    }

    try {
      const page = await readFile(join(repo.dir, pagePath), "utf8");
      const updated = await pageUpdatedAt(runGit, repo.dir, pagePath, today);
      const row = registryEntry({
        project,
        summary: pageSummary(page),
        updated,
      });
      markdown = upsertRegistryEntry(markdown, row);
      present.add(entry.name);
      registered++;
      log(
        `${apply ? "register  " : "would write"} ${entry.name} -> ${project} (${pagePath})`,
      );
    } catch (error) {
      failed++;
      logError(
        `backfill-project-registry: ${entry.name}: ${errorMessage(error)}`,
      );
    }
  }

  let committed = false;
  if (apply && markdown !== current) {
    try {
      await mkdir(dirname(registryAbs), { recursive: true });
      await writeFile(registryAbs, markdown, "utf8");
      const push = await commit({
        repo,
        message: "indexer: backfill project registry",
        runGit,
      });
      committed = push.committed;
    } catch (error) {
      failed++;
      logError(`backfill-project-registry: ${errorMessage(error)}`);
    }
  }

  log(
    `registered=${registered} unchanged=${unchanged} skipped_dead=${skippedDead} ` +
      `skipped_loose=${skippedLoose} skipped_ambiguous=${skippedAmbiguous} ` +
      `failed=${failed} committed=${committed} dry-run=${!apply}`,
  );
  return failed === 0 && skippedAmbiguous === 0 ? 0 : 1;
}

if (import.meta.main) {
  main().then(
    (code) => process.exit(code),
    (error) => {
      console.error(`backfill-project-registry: ${errorMessage(error)}`);
      process.exit(2);
    },
  );
}
