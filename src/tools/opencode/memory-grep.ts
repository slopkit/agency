import { tool } from "@opencode-ai/plugin";
import { memoryGrepTool } from "@slopkit/agency/memory/core.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { MEMORY_GREP_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: MEMORY_GREP_DESCRIPTION,
  args: {
    scope: tool.schema.enum(["shared", "role", "both"]),
    pattern: tool.schema.string(),
  },
  async execute(args) {
    const out = await memoryGrepTool(operatorContext(), args);
    return jsonResult(out);
  },
});
