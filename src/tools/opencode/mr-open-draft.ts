import { tool } from "@opencode-ai/plugin";
import { openDraft } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description:
    "Create a merge request. Epic/task plans: draft kit::epic / kit::task. Spec: draft kit::spec on a spec/ branch. Docs: kit::docs + status::ready-for-review (undraft), optional kit::preview. Commits files onto a new branch via the GitLab API.",
  args: {
    kind: tool.schema.enum(["epic", "task", "docs", "spec"]),
    slug: tool.schema.string(),
    title: tool.schema.string(),
    planPath: tool.schema
      .string()
      .optional()
      .describe("Repo-relative plan file to commit."),
    paths: tool.schema
      .array(tool.schema.string())
      .optional()
      .describe("Repo-relative paths to commit (docs kind)."),
    sourceBranch: tool.schema.string().optional(),
    description: tool.schema.string().optional(),
    preview: tool.schema.boolean().optional(),
  },
  async execute(args) {
    const out = await openDraft(operatorContext(), args, noStep);
    return jsonResult(out);
  },
});
