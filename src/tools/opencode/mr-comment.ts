import { tool } from "@opencode-ai/plugin";
import { comment } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { MR_COMMENT_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: MR_COMMENT_DESCRIPTION,
  args: {
    body: tool.schema.string().describe("Comment body (markdown)."),
    images: tool.schema
      .array(tool.schema.object({
        path: tool.schema.string().describe("Local file path to upload."),
        caption: tool.schema.string().optional().describe(
          "Short caption shown above the file.",
        ),
      }))
      .optional()
      .describe(
        "Local screenshots and recordings to upload and append under the body.",
      ),
  },
  async execute(args) {
    const out = await comment(
      operatorContext(),
      {
        body: args.body,
        ...(args.images !== undefined ? { images: args.images } : {}),
      },
      noStep,
    );
    return jsonResult(out);
  },
});
