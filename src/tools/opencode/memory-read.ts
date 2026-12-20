import { tool } from "@opencode-ai/plugin";
import { memoryReadTool } from "@slopkit/agency/memory/core.ts";
import { operatorMemoryCall } from "@slopkit/agency/memory/operator-layer.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { MEMORY_READ_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: MEMORY_READ_DESCRIPTION,
  args: {
    scope: tool.schema.enum(["shared", "role"]),
    path: tool.schema.string().optional(),
  },
  async execute(args) {
    // On the layer backend, the session's mem service.
    const layered = await operatorMemoryCall("read", args);
    if (layered !== null) return layered;
    const out = await memoryReadTool(operatorContext(), args);
    return jsonResult(out);
  },
});
