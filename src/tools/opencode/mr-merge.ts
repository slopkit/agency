import { tool } from "@opencode-ai/plugin";
import { merge } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description:
    "Merge a merge request after tester deploy-approval when the latest pipeline is green, or when there is no pipeline. " +
    "Documenter may also merge kit::docs from status::approved when kit::preview is absent. " +
    "Guardian may also merge its own kit::spec (pass mrIid when the session has no MR context); a spec is documentation-only so its merge is not gated on the project pipeline. " +
    "If the pipeline failed, fix CI, push, and call again. " +
    "If GitLab reports conflicts, merge the target branch into this MR branch, resolve, push, wait for green, then call again. " +
    "Do not use raw glab.",
  args: {
    mrIid: tool.schema
      .number()
      .optional()
      .describe("MR iid; omit to use the session's MR."),
  },
  async execute(args) {
    const out = await merge(
      operatorContext(),
      args.mrIid !== undefined ? { mrIid: args.mrIid } : {},
      noStep,
    );
    return jsonResult(out);
  },
});
