import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import type { KitRole } from "../roles.ts";
import { isToolAllowed } from "../tools/acl.ts";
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

export function createMemoryTools(ctx: ToolContext) {
  const bound: Bound = { ...ctx, role: ctx.role };
  assertAllowed(bound, "memory.read");

  const read = defineTool({
    name: "memory_read",
    description:
      "Read one markdown page from the group memory wiki (shared/ or this role's notes).",
    input: v.object({
      scope: v.picklist(["shared", "role"]),
      path: v.optional(v.string()),
    }),
    async run({ data }) {
      assertAllowed(bound, "memory.read");
      const repo = await repoFor(bound);
      if ("error" in repo) {
        return { output: { content: "", error: repo.error } };
      }
      try {
        const content = await memoryRead(repo, {
          scope: data.scope,
          role: bound.role,
          path: data.path,
        });
        return { output: { content, error: "" } };
      } catch (err) {
        return {
          output: {
            content: "",
            error: err instanceof Error ? err.message : String(err),
          },
        };
      }
    },
  });

  const write = defineTool({
    name: "memory_write",
    description:
      "Create or update a markdown page in the group memory wiki and push it.",
    input: v.object({
      scope: v.picklist(["shared", "role"]),
      path: v.string(),
      content: v.string(),
    }),
    durable: true,
    async run({ data, step }) {
      assertAllowed(bound, "memory.write");
      const cfg = memoryConfigFromEnv();
      if (!cfg) {
        return {
          output: {
            path: "",
            error:
              "No GitLab token or memory group configured for memory_write",
          },
        };
      }
      const repo = await repoFor(bound);
      if ("error" in repo) {
        return { output: { path: "", error: repo.error } };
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
        return { output: { path: out.path, error: "" } };
      } catch (err) {
        return {
          output: {
            path: "",
            error: err instanceof Error ? err.message : String(err),
          },
        };
      }
    },
  });

  const search = defineTool({
    name: "memory_search",
    description:
      "Search markdown pages in the group memory wiki (shared, role, or both). Uses ripgrep when available.",
    input: v.object({
      scope: v.picklist(["shared", "role", "both"]),
      query: v.string(),
    }),
    async run({ data }) {
      assertAllowed(bound, "memory.search");
      const repo = await repoFor(bound);
      if ("error" in repo) return { output: { error: repo.error, hits: [] } };
      try {
        const hits = await memorySearch(repo, {
          scope: data.scope,
          role: bound.role,
          query: data.query,
        });
        return { output: { hits, error: "" } };
      } catch (err) {
        return {
          output: {
            hits: [],
            error: err instanceof Error ? err.message : String(err),
          },
        };
      }
    },
  });

  const list = defineTool({
    name: "memory_list",
    description: "List markdown pages under a memory wiki scope.",
    input: v.object({
      scope: v.picklist(["shared", "role"]),
      prefix: v.optional(v.string()),
    }),
    async run({ data }) {
      assertAllowed(bound, "memory.list");
      const repo = await repoFor(bound);
      if ("error" in repo) return { output: { error: repo.error, paths: [] } };
      try {
        const paths = await memoryList(repo, {
          scope: data.scope,
          role: bound.role,
          prefix: data.prefix,
        });
        return { output: { paths, error: "" } };
      } catch (err) {
        return {
          output: {
            paths: [],
            error: err instanceof Error ? err.message : String(err),
          },
        };
      }
    },
  });

  return [read, write, search, list];
}
