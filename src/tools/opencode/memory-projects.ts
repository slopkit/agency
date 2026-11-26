import { tool } from "@opencode-ai/plugin";
import { memoryProjectListTool } from "@slopkit/agency/memory/core.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { MEMORY_PROJECTS_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: MEMORY_PROJECTS_DESCRIPTION,
  args: {
    project: tool.schema.string().optional(),
  },
  async execute(args) {
    const out = await memoryProjectListTool(operatorContext(), args);
    return jsonResult(out);
  },
});
