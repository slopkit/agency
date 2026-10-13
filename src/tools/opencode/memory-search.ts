import { tool } from "@opencode-ai/plugin";
import { memorySearchTool } from "@slopkit/agency/memory/core.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description:
    "Search markdown pages in the group memory wiki (shared, role, or both). Uses ripgrep when available.",
  args: {
    scope: tool.schema.enum(["shared", "role", "both"]),
    query: tool.schema.string(),
  },
  async execute(args) {
    const out = await memorySearchTool(operatorContext(), args);
    return jsonResult(out);
  },
});
