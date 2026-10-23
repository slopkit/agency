import { tool } from "@opencode-ai/plugin";
import { memorySearchTool } from "@slopkit/agency/memory/core.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { MEMORY_SEARCH_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: MEMORY_SEARCH_DESCRIPTION,
  args: {
    scope: tool.schema.enum(["shared", "role", "both"]),
    query: tool.schema.string(),
  },
  async execute(args) {
    const out = await memorySearchTool(operatorContext(), args);
    return jsonResult(out);
  },
});
