import { tool } from "@opencode-ai/plugin";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { sessionSubscribeTool } from "@slopkit/agency/tools/core/subscriptions.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description:
    "Subscribe this session to a project's pipeline or merge-request events. One row per session + project + object + target; a repeat is idempotent.",
  args: {
    project: tool.schema.string().describe("Project id or path, e.g. slopkit/agency"),
    object: tool.schema.enum(["mr", "pipeline", "all"]),
    mrIid: tool.schema.number().optional(),
    ref: tool.schema.string().optional(),
  },
  async execute(args) {
    return jsonResult(await sessionSubscribeTool(operatorContext(), args, noStep));
  },
});
