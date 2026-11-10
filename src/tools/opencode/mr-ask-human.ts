import { tool } from "@opencode-ai/plugin";
import { askHuman } from "@slopkit/agency/tools/core/gitlab-actions.ts";
import { noStep } from "@slopkit/agency/tools/step.ts";
import { jsonResult, operatorContext } from "@slopkit/agency/tools/opencode/shared.ts";
import {
  ASK_HUMAN_DESCRIPTION,
  MR_IID_ARG_DESCRIPTION,
} from "@slopkit/agency/tools/metadata.ts";

export default tool({
  description: ASK_HUMAN_DESCRIPTION,
  args: {
    question: tool.schema
      .string()
      .describe("The decision or answer you need, in the human's words."),
    mrIid: tool.schema
      .number()
      .optional()
      .describe(MR_IID_ARG_DESCRIPTION),
  },
  async execute(args) {
    const out = await askHuman(
      operatorContext(),
      {
        question: args.question,
        ...(args.mrIid !== undefined ? { mrIid: args.mrIid } : {}),
      },
      noStep,
    );
    return jsonResult(out);
  },
});
