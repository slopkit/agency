import { tool } from "@opencode-ai/plugin";
import { memoryWriteTool } from "@slopkit/agency/memory/core.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { operatorMemoryCall } from "@slopkit/agency/memory/operator-layer.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { MEMORY_WRITE_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: MEMORY_WRITE_DESCRIPTION,
  args: {
    scope: tool.schema.enum(["shared", "role"]),
    path: tool.schema.string(),
    content: tool.schema.string(),
  },
  async execute(args) {
    // On the layer backend, the session's mem service.
    const layered = await operatorMemoryCall("write", args);
    if (layered !== null) return layered;
    const out = await memoryWriteTool(operatorContext(), args, noStep);
    return jsonResult(out);
  },
});
