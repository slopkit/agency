import { tool } from "@opencode-ai/plugin";
import { transcriptOutputTool } from "@slopkit/agency/tools/core/transcript-window.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { TRANSCRIPT_OUTPUT_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: TRANSCRIPT_OUTPUT_DESCRIPTION,
  args: {
    path: tool.schema.string(),
    ref: tool.schema.string(),
  },
  async execute(args) {
    const out = await transcriptOutputTool(operatorContext(), args);
    return jsonResult(out);
  },
});
