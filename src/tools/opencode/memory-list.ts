import { tool } from "@opencode-ai/plugin";
import { memoryListTool } from "@slopkit/agency/memory/core.ts";
import { operatorMemoryCall } from "@slopkit/agency/memory/operator-layer.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { MEMORY_LIST_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: MEMORY_LIST_DESCRIPTION,
  args: {
    scope: tool.schema.enum(["shared", "role"]),
    prefix: tool.schema.string().optional(),
  },
  async execute(args) {
    // On the layer backend, the session's mem service.
    const layered = await operatorMemoryCall("list", args);
    if (layered !== null) return layered;
    const out = await memoryListTool(operatorContext(), args);
    return jsonResult(out);
  },
});
