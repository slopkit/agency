import { tool } from "@opencode-ai/plugin";
import { memoryListTool } from "@slopkit/agency/memory/core.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description: "List markdown pages under a memory wiki scope.",
  args: {
    scope: tool.schema.enum(["shared", "role"]),
    prefix: tool.schema.string().optional(),
  },
  async execute(args) {
    const out = await memoryListTool(operatorContext(), args);
    return jsonResult(out);
  },
});
