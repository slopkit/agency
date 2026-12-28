/**
 * Flue-free memory tool bodies. The Flue wrappers live in
 * `src/memory/tools.ts` and re-export these; the OpenCode adapters call them
 * with `noStep`.
 */
import { errorMessage } from "../errors.ts";
import { parseProjectRegistry, type ProjectRegistryEntry } from "../indexer/registry.ts";
import { PROJECT_REGISTRY_PATH } from "../indexer/slug.ts";
import { assertAllowed } from "../tools/core/acl.ts";
import type { StepRunner } from "../tools/step.ts";
import type { ToolContext } from "../tools/types.ts";
import { isMissingFile } from "../util/fs.ts";
import { memoryConfigFromEnv, memoryFileLinks } from "./gitlab-api.ts";
import { ensureMemoryRepo, type MemoryRepo } from "./repo.ts";
import {
  memoryList,
  memoryRead,
  memoryGrep,
  memoryWrite,
} from "./store.ts";

let cachedRepo: MemoryRepo | null = null;

async function repoFor(ctx: ToolContext): Promise<MemoryRepo | { error: string }> {
  const cfg = memoryConfigFromEnv();
  if (!cfg) {
    return {
      error:
        "No forge token or memory group configured (need GITLAB_GROUP_ACCESS_TOKEN or GITLAB_TOKEN, and CI_PROJECT_NAMESPACE or KIT_MEMORY_GROUP)",
    };
  }
  try {
    if (!cachedRepo) {
      cachedRepo = await ensureMemoryRepo({ cfg, role: ctx.role });
    }
    // A GitHub installation token expires after an hour and the session gets
    // a fresh one per turn: push with the current one.
    cachedRepo.token = cfg.token;
    return cachedRepo;
  } catch (err) {
    return {
      error: errorMessage(err),
    };
  }
}

/** Reset cached checkout (tests). */
export function resetMemoryRepoCache(): void {
  cachedRepo = null;
}


export type MemoryReadOutput = { content: string; error: string };
export type MemoryWriteOutput = {
  path: string;
  committed: boolean;
  sha?: string;
  attempts: number;
  error: string;
  /** The file at the commit that wrote it. */
  fileUrl?: string;
  /** The commit that wrote it. */
  commitUrl?: string;
};
export type MemoryGrepOutput = {
  hits: Array<{ path: string; line: number; text: string }>;
  error: string;
};
export type MemoryListOutput = { paths: string[]; error: string };

export async function memoryReadTool(
  ctx: ToolContext,
  data: { scope: "shared" | "role"; path?: string },
): Promise<MemoryReadOutput> {
  assertAllowed(ctx, "memory.read");
  const repo = await repoFor(ctx);
  if ("error" in repo) {
    return { content: "", error: repo.error };
  }
  try {
    const content = await memoryRead(repo, {
      scope: data.scope,
      role: ctx.role,
      ...(data.path !== undefined ? { path: data.path } : {}),
    });
    return { content, error: "" };
  } catch (err) {
    return {
      content: "",
      error: errorMessage(err),
    };
  }
}

export async function memoryWriteTool(
  ctx: ToolContext,
  data: { scope: "shared" | "role"; path: string; content: string },
  step: StepRunner,
): Promise<MemoryWriteOutput> {
  assertAllowed(ctx, "memory.write");
  const repo = await repoFor(ctx);
  if ("error" in repo) {
    return { path: "", committed: false, attempts: 0, error: repo.error };
  }
  try {
    const out = await step.do("write", () =>
      memoryWrite(repo, {
        scope: data.scope,
        role: ctx.role,
        path: data.path,
        content: data.content,
      }),
    );
    const links = out.sha ? memoryFileLinks(repo.project, out.sha, out.path) : null;
    return {
      path: out.path,
      committed: out.committed,
      ...(out.sha !== undefined ? { sha: out.sha } : {}),
      attempts: out.attempts,
      error: "",
      ...links,
    };
  } catch (err) {
    return {
      path: "",
      committed: false,
      attempts: 0,
      error: errorMessage(err),
    };
  }
}

export async function memoryGrepTool(
  ctx: ToolContext,
  data: { scope: "shared" | "role" | "both"; pattern: string },
): Promise<MemoryGrepOutput> {
  assertAllowed(ctx, "memory.grep");
  const repo = await repoFor(ctx);
  if ("error" in repo) return { error: repo.error, hits: [] };
  try {
    const hits = await memoryGrep(repo, {
      scope: data.scope,
      role: ctx.role,
      pattern: data.pattern,
    });
    return { hits, error: "" };
  } catch (err) {
    return {
      hits: [],
      error: errorMessage(err),
    };
  }
}

export async function memoryListTool(
  ctx: ToolContext,
  data: { scope: "shared" | "role"; prefix?: string },
): Promise<MemoryListOutput> {
  assertAllowed(ctx, "memory.list");
  const repo = await repoFor(ctx);
  if ("error" in repo) return { error: repo.error, paths: [] };
  try {
    const paths = await memoryList(repo, {
      scope: data.scope,
      role: ctx.role,
      ...(data.prefix !== undefined ? { prefix: data.prefix } : {}),
    });
    return { paths, error: "" };
  } catch (err) {
    return {
      paths: [],
      error: errorMessage(err),
    };
  }
}

export type MemoryProjectListOutput = {
  projects: ProjectRegistryEntry[];
  error: string;
};

/**
 * Every project's knowledge base, from the registry page.
 *
 * A registry that does not exist yet is an empty list, not an error: the first
 * project's first run creates it, and every role calls this before any project
 * has. A `project` argument accepts the GitLab path or the slug, because a
 * caller reading a page path has the slug and a caller reading a task has the
 * path.
 */
export async function memoryProjectListTool(
  ctx: ToolContext,
  data: { project?: string } = {},
): Promise<MemoryProjectListOutput> {
  assertAllowed(ctx, "memory.projects");
  const repo = await repoFor(ctx);
  if ("error" in repo) return { projects: [], error: repo.error };
  let markdown: string;
  try {
    markdown = await memoryRead(repo, {
      scope: "shared",
      role: ctx.role,
      path: PROJECT_REGISTRY_PATH,
    });
  } catch (err) {
    if (isMissingFile(err)) {
      return { projects: [], error: "" };
    }
    return { projects: [], error: errorMessage(err) };
  }
  const wanted = data.project?.trim().toLowerCase();
  const projects = parseProjectRegistry(markdown).filter((entry) =>
    !wanted ||
    entry.project.toLowerCase() === wanted ||
    entry.slug.toLowerCase() === wanted
  );
  return { projects, error: "" };
}
