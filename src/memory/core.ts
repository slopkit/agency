/**
 * Flue-free memory tool bodies. The Flue wrappers live in
 * `src/memory/tools.ts` and re-export these; the OpenCode adapters call them
 * with `noStep`.
 */
import { assertAllowed } from "../tools/core/acl.ts";
import type { StepRunner } from "../tools/step.ts";
import type { ToolContext } from "../tools/types.ts";
import { memoryConfigFromEnv } from "./gitlab-api.ts";
import { ensureMemoryRepo, type MemoryRepo } from "./repo.ts";
import {
  memoryList,
  memoryRead,
  memorySearch,
  memoryWrite,
} from "./store.ts";

let cachedRepo: MemoryRepo | null = null;

async function repoFor(ctx: ToolContext): Promise<MemoryRepo | { error: string }> {
  const cfg = memoryConfigFromEnv();
  if (!cfg) {
    return {
      error:
        "No GitLab token or memory group configured (need GITLAB_GROUP_ACCESS_TOKEN or GITLAB_TOKEN, and CI_PROJECT_NAMESPACE or KIT_MEMORY_GROUP)",
    };
  }
  try {
    if (!cachedRepo) {
      cachedRepo = await ensureMemoryRepo({ cfg, role: ctx.role });
    }
    return cachedRepo;
  } catch (err) {
    return {
      error: err instanceof Error ? err.message : String(err),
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
};
export type MemorySearchOutput = {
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
      error: err instanceof Error ? err.message : String(err),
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
    return {
      path: out.path,
      committed: out.committed,
      ...(out.sha !== undefined ? { sha: out.sha } : {}),
      attempts: out.attempts,
      error: "",
    };
  } catch (err) {
    return {
      path: "",
      committed: false,
      attempts: 0,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function memorySearchTool(
  ctx: ToolContext,
  data: { scope: "shared" | "role" | "both"; query: string },
): Promise<MemorySearchOutput> {
  assertAllowed(ctx, "memory.search");
  const repo = await repoFor(ctx);
  if ("error" in repo) return { error: repo.error, hits: [] };
  try {
    const hits = await memorySearch(repo, {
      scope: data.scope,
      role: ctx.role,
      query: data.query,
    });
    return { hits, error: "" };
  } catch (err) {
    return {
      hits: [],
      error: err instanceof Error ? err.message : String(err),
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
      error: err instanceof Error ? err.message : String(err),
    };
  }
}
