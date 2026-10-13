/**
 * Flue-free memory tool bodies. The Flue wrappers live in
 * `src/memory/tools.ts` and re-export these; the OpenCode adapters call them
 * with `noStep`.
 */
import type { KitRole } from "../roles.ts";
import { isToolAllowed } from "../tools/acl.ts";
import type { StepRunner } from "../tools/step.ts";
import type { ToolContext, ToolName } from "../tools/types.ts";
import { ToolNotAllowedError } from "../tools/types.ts";
import { memoryConfigFromEnv } from "./gitlab-api.ts";
import { ensureMemoryRepo, type MemoryRepo } from "./repo.ts";
import {
  memoryList,
  memoryRead,
  memorySearch,
  memoryWrite,
} from "./store.ts";

type Bound = ToolContext & { role: KitRole };

function assertAllowed(ctx: Bound, tool: ToolName): void {
  if (!isToolAllowed(ctx.role, tool)) {
    throw new ToolNotAllowedError(ctx.role, tool);
  }
}

let cachedRepo: MemoryRepo | null = null;

async function repoFor(ctx: Bound): Promise<MemoryRepo | { error: string }> {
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
export type MemoryWriteOutput = { path: string; error: string };
export type MemorySearchOutput = {
  hits: Array<{ path: string; line: number; text: string }>;
  error: string;
};
export type MemoryListOutput = { paths: string[]; error: string };

export async function memoryReadTool(
  ctx: ToolContext,
  data: { scope: "shared" | "role"; path?: string },
): Promise<MemoryReadOutput> {
  const bound: Bound = { ...ctx, role: ctx.role };
  assertAllowed(bound, "memory.read");
  const repo = await repoFor(bound);
  if ("error" in repo) {
    return { content: "", error: repo.error };
  }
  try {
    const content = await memoryRead(repo, {
      scope: data.scope,
      role: bound.role,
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
  const bound: Bound = { ...ctx, role: ctx.role };
  assertAllowed(bound, "memory.write");
  const cfg = memoryConfigFromEnv();
  if (!cfg) {
    return {
      path: "",
      error: "No GitLab token or memory group configured for memory_write",
    };
  }
  const repo = await repoFor(bound);
  if ("error" in repo) {
    return { path: "", error: repo.error };
  }
  try {
    const out = await step.do("write", () =>
      memoryWrite(repo, {
        scope: data.scope,
        role: bound.role,
        path: data.path,
        content: data.content,
        token: cfg.token,
      }),
    );
    return { path: out.path, error: "" };
  } catch (err) {
    return {
      path: "",
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

export async function memorySearchTool(
  ctx: ToolContext,
  data: { scope: "shared" | "role" | "both"; query: string },
): Promise<MemorySearchOutput> {
  const bound: Bound = { ...ctx, role: ctx.role };
  assertAllowed(bound, "memory.search");
  const repo = await repoFor(bound);
  if ("error" in repo) return { error: repo.error, hits: [] };
  try {
    const hits = await memorySearch(repo, {
      scope: data.scope,
      role: bound.role,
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
  const bound: Bound = { ...ctx, role: ctx.role };
  assertAllowed(bound, "memory.list");
  const repo = await repoFor(bound);
  if ("error" in repo) return { error: repo.error, paths: [] };
  try {
    const paths = await memoryList(repo, {
      scope: data.scope,
      role: bound.role,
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
