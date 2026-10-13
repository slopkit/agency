import { tool } from "@opencode-ai/plugin";
import { memoryReadTool } from "@slopkit/agency/memory/core.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description:
    "Read one markdown page from the group memory wiki (shared/ or this role's notes).",
  args: {
    scope: tool.schema.enum(["shared", "role"]),
    path: tool.schema.string().optional(),
  },
  async execute(args) {
    const out = await memoryReadTool(operatorContext(), args);
    return jsonResult(out);
  },
});
