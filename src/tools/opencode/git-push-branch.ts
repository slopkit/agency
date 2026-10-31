import { tool } from "@opencode-ai/plugin";
import { pushBranch } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import {
  BRANCH_ARG_DESCRIPTION,
  PUSH_BRANCH_DESCRIPTION,
} from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: PUSH_BRANCH_DESCRIPTION,
  args: {
    commitMessage: tool.schema.string(),
    paths: tool.schema.array(tool.schema.string()),
    removals: tool.schema.array(tool.schema.string()).optional(),
    branch: tool.schema
      .string()
      .optional()
      .describe(BRANCH_ARG_DESCRIPTION),
  },
  async execute(args) {
    const out = await pushBranch(operatorContext(), args, noStep);
    return jsonResult(out);
  },
});
