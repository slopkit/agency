/**
 * Flue wrappers for the memory tools. The bodies live in
 * `src/tools/core/memory.ts` (Flue-free, shared with the OpenCode adapters).
 */
import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import {
  memoryListTool,
  memoryReadTool,
  memorySearchTool,
  memoryWriteTool,
} from "./core.ts";
import type { ToolContext } from "../tools/types.ts";

export { resetMemoryRepoCache } from "./core.ts";

export function createMemoryTools(ctx: ToolContext) {
  const read = defineTool({
    name: "memory_read",
    description:
      "Read one markdown page from the group memory wiki (shared/ or this role's notes).",
    input: v.object({
      scope: v.picklist(["shared", "role"]),
      path: v.optional(v.string()),
    }),
    async run({ data }) {
      return {
        output: await memoryReadTool(ctx, {
          scope: data.scope,
          ...(data.path !== undefined ? { path: data.path } : {}),
        }),
      };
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
      return {
        output: await memoryWriteTool(
          ctx,
          { scope: data.scope, path: data.path, content: data.content },
          step,
        ),
      };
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
      return {
        output: await memorySearchTool(ctx, {
          scope: data.scope,
          query: data.query,
        }),
      };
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
      return {
        output: await memoryListTool(ctx, {
          scope: data.scope,
          ...(data.prefix !== undefined ? { prefix: data.prefix } : {}),
        }),
      };
    },
  });

  return [read, write, search, list];
}
