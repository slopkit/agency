import { tool } from "@opencode-ai/plugin";
import { comment } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description:
    "Post a comment on the current merge request so the human can read and reply. On a direct default-branch push (no source MR), this posts a commit comment instead. Use this to ask questions, summarize progress, and talk to the user.",
  args: { body: tool.schema.string().describe("Comment body (markdown).") },
  async execute(args) {
    const out = await comment(operatorContext(), { body: args.body }, noStep);
    return jsonResult(out);
  },
});
