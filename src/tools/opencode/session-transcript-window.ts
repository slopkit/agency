import { tool } from "@opencode-ai/plugin";
import { transcriptWindowTool } from "@slopkit/agency/tools/core/transcript-window.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { TRANSCRIPT_WINDOW_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: TRANSCRIPT_WINDOW_DESCRIPTION,
  args: {
    path: tool.schema.string(),
    cursor: tool.schema.string().optional(),
    maxLines: tool.schema.number().optional(),
  },
  async execute(args) {
    const out = await transcriptWindowTool(operatorContext(), args);
    return jsonResult(out);
  },
});
