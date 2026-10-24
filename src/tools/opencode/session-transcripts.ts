import { tool } from "@opencode-ai/plugin";
import { sessionTranscripts } from "@slopkit/agency/tools/core/session-transcripts.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { SESSION_TRANSCRIPTS_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: SESSION_TRANSCRIPTS_DESCRIPTION,
  args: {
    sinceDays: tool.schema.number().optional(),
    role: tool.schema.string().optional(),
    includeExcerpts: tool.schema.boolean().optional(),
    maxSessions: tool.schema.number().optional(),
  },
  async execute(args) {
    const out = await sessionTranscripts(operatorContext(), args);
    return jsonResult(out);
  },
});
