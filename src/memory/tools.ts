/**
 * Flue wrappers for the memory tools. The bodies live in
 * `src/tools/core/memory.ts` (Flue-free, shared with the OpenCode adapters).
 */
import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import {
  memoryListTool,
  memoryProjectListTool,
  memoryReadTool,
  memorySearchTool,
  memoryWriteTool,
} from "./core.ts";
import type { ToolContext } from "../tools/types.ts";
import {
  MEMORY_LIST_DESCRIPTION,
  MEMORY_PROJECTS_DESCRIPTION,
  MEMORY_READ_DESCRIPTION,
  MEMORY_READ_SCOPES,
  MEMORY_SEARCH_DESCRIPTION,
  MEMORY_SEARCH_SCOPES,
  MEMORY_WRITE_DESCRIPTION,
} from "../tools/metadata.ts";

export function createMemoryTools(ctx: ToolContext) {
  const read = defineTool({
    name: "memory_read",
    description: MEMORY_READ_DESCRIPTION,
    input: v.object({
      scope: v.picklist(MEMORY_READ_SCOPES),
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
    description: MEMORY_WRITE_DESCRIPTION,
    input: v.object({
      scope: v.picklist(MEMORY_READ_SCOPES),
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
    description: MEMORY_SEARCH_DESCRIPTION,
    input: v.object({
      scope: v.picklist(MEMORY_SEARCH_SCOPES),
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
    description: MEMORY_LIST_DESCRIPTION,
    input: v.object({
      scope: v.picklist(MEMORY_READ_SCOPES),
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

  const projects = defineTool({
    name: "memory_project_list",
    description: MEMORY_PROJECTS_DESCRIPTION,
    input: v.object({
      project: v.optional(v.string()),
    }),
    async run({ data }) {
      return {
        output: await memoryProjectListTool(
          ctx,
          data.project !== undefined ? { project: data.project } : {},
        ),
      };
    },
  });

  return [read, write, search, list, projects];
}
