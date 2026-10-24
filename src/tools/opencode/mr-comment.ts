import { tool } from "@opencode-ai/plugin";
import { comment } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import { MR_COMMENT_DESCRIPTION } from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: MR_COMMENT_DESCRIPTION,
  args: { body: tool.schema.string().describe("Comment body (markdown).") },
  async execute(args) {
    const out = await comment(operatorContext(), { body: args.body }, noStep);
    return jsonResult(out);
  },
});
