import { tool } from "@opencode-ai/plugin";
import { pushBranch } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description:
    "Commit local file changes and push them to this MR's source branch via the GitLab commits API (no raw git credentials). Omit `branch` to resolve the MR source branch automatically. After `mr_open_draft`, pass `branch` (the docs/plan branch) — detached HEAD in document mode is the default branch, not the docs branch. Do not shell out to discover the branch.",
  args: {
    commitMessage: tool.schema.string(),
    paths: tool.schema.array(tool.schema.string()),
    branch: tool.schema
      .string()
      .optional()
      .describe("Target branch; omit to resolve the MR source branch."),
  },
  async execute(args) {
    const out = await pushBranch(operatorContext(), args, noStep);
    return jsonResult(out);
  },
});
