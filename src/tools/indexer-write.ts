/**
 * Flue wrapper for the indexer's checked write. The body lives in
 * `src/tools/core/indexer-write.ts`; this module only adapts it to Flue and
 * picks the tool name of the raw write it replaces (`memory_write` on the
 * built-in backend, `mcp__memory__write` on the memory layer).
 */
import { defineTool } from "@flue/runtime";
import * as v from "valibot";
import {
  memoryLayerFromEnv,
  memoryToolName,
} from "../memory/backend.ts";
import { MEMORY_WRITE_DESCRIPTION, MEMORY_READ_SCOPES } from "./metadata.ts";
import {
  indexerWriteTool,
  type IndexerWriteDeps,
} from "./core/indexer-write.ts";
import type { ToolContext } from "./types.ts";

export const INDEXER_WRITE_DESCRIPTION =
  `${MEMORY_WRITE_DESCRIPTION} On this project's page tree (` +
  "`shared/projects/<slug>/`), runs every `verify:` line in the session clone " +
  "first: an enforced project refuses a failing or unparseable line before the " +
  "write; dry run reports every outcome and still writes.";

export function createIndexerWriteTool(
  ctx: ToolContext,
  options?: { env?: NodeJS.ProcessEnv; deps?: IndexerWriteDeps },
) {
  const env = options?.env ?? process.env;
  const name = memoryLayerFromEnv(env)
    ? memoryToolName("write")
    : "memory_write";
  return defineTool({
    name,
    description: INDEXER_WRITE_DESCRIPTION,
    input: v.object({
      scope: v.picklist(MEMORY_READ_SCOPES),
      path: v.string(),
      content: v.string(),
    }),
    durable: true,
    async run({ data, step }) {
      return {
        output: await indexerWriteTool(
          ctx,
          { scope: data.scope, path: data.path, content: data.content },
          step,
          { env, ...options?.deps },
        ),
      };
    },
  });
}
