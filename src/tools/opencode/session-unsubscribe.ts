import { tool } from "@opencode-ai/plugin";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { sessionUnsubscribeTool } from "@slopkit/agency/tools/core/subscriptions.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";

export default tool({
  description:
    "Clear this session's subscriptions: one exact project + object + target, or all of them.",
  args: {
    project: tool.schema.string().optional(),
    object: tool.schema.enum(["mr", "pipeline", "all"]).optional(),
    mrIid: tool.schema.number().optional(),
    ref: tool.schema.string().optional(),
    all: tool.schema.boolean().optional().describe("Clear every subscription this session owns"),
  },
  async execute(args) {
    return jsonResult(await sessionUnsubscribeTool(operatorContext(), args, noStep));
  },
});
