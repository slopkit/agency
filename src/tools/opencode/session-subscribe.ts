import { tool } from "@opencode-ai/plugin";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { sessionSubscribeTool } from "@slopkit/agency/tools/core/subscriptions.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description:
    "Subscribe this session to a project's pipeline or merge-request events. One row per session + project + object + target; a repeat is idempotent. `object: all` covers every MR and pipeline on the project and takes no mrIid/ref.",
  args: {
    project: tool.schema.string().describe("Project id or path, e.g. slopkit/agency"),
    object: tool.schema.enum(["mr", "pipeline", "all"]).describe(
      "all = every MR and pipeline on the project (no mrIid/ref)",
    ),
    mrIid: tool.schema.number().optional(),
    ref: tool.schema.string().optional(),
  },
  async execute(args) {
    return jsonResult(await sessionSubscribeTool(operatorContext(), args, noStep));
  },
});
